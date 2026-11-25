import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BannerEntry } from "../../src/types";
import { analyzeLogoImage } from "../grab/core/logo-matcher";
import {
  parseDecisions,
  reviewRevision,
  validateCandidates,
  writeJsonAtomic,
} from "./review";
import { loadLogoRules } from "./scan";
import type { ApplySummary, ReviewDecision, YearScanResult } from "./types";

/** 先计算全部变更，再备份、写入和归档；普通 I/O 异常会尝试回滚。 */
export function applyDecisions(
  input: ReviewDecision[],
  years: YearScanResult[],
  expectedRevision: string,
  projectRoot = process.cwd(),
): ApplySummary {
  const decisions = parseDecisions(input).filter(
    (item) => item.action !== "pending",
  );
  if (!decisions.length) throw new Error("请先标记需要处理的 Logo。");
  validateCandidates(decisions, years);
  if (reviewRevision(projectRoot) !== expectedRevision) {
    throw new Error(
      "素材或元数据已变化，本次标记尚未执行。请重启工具重新扫描并核对草稿。",
    );
  }
  const rulesRelative = "scripts/data/logo-rules.json";
  const rules = loadLogoRules(path.join(projectRoot, rulesRelative));
  const preserve = new Set(rules.preserve);
  const variants = new Set(rules.variants);
  const standards = { ...rules.standards };
  for (const item of decisions) {
    if (item.action === "standard")
      standards[item.year] = `logo/${item.year}/${item.fileName}`;
  }

  const replacements = new Map<string, string>();
  const moves: Array<{ from: string; to: string }> = [];
  for (const item of decisions) {
    const src = `logo/${item.year}/${item.fileName}`;
    if (!fs.existsSync(path.join(projectRoot, "public/assets", src))) {
      throw new Error(`素材已不存在：${src}`);
    }
    if (item.action === "replace") {
      const target = standards[item.year];
      if (!target) throw new Error(`请先为 ${item.year} 年选择标杆。`);
      if (target === src) throw new Error("不能将标杆自身标记为待替换。");
      // 文件存在但损坏也不能作为替换目标。
      analyzeLogoImage(
        fs.readFileSync(path.join(projectRoot, "public/assets", target)),
      );
      replacements.set(src, target);
      const to = `.cache/variants-logo/${item.year}/${item.fileName}`;
      if (fs.existsSync(path.join(projectRoot, to)))
        throw new Error(`归档目标已存在：${to}`);
      moves.push({ from: `public/assets/${src}`, to });
      variants.add(item.fileName);
      preserve.delete(item.fileName);
    } else if (item.action === "preserve") {
      preserve.add(item.fileName);
      variants.delete(item.fileName);
    } else {
      analyzeLogoImage(
        fs.readFileSync(path.join(projectRoot, "public/assets", src)),
      );
      preserve.delete(item.fileName);
      variants.delete(item.fileName);
    }
  }

  const writes = new Map<string, unknown>();
  const remaining = new Set<string>();
  let references = 0;
  const manifestDir = path.join(projectRoot, "src/manifest");
  for (const name of fs
    .readdirSync(manifestDir)
    .filter((name) => name.endsWith(".json"))
    .sort()) {
    const entries = JSON.parse(
      fs.readFileSync(path.join(manifestDir, name), "utf8"),
    ) as BannerEntry[];
    let changed = false;
    for (const group of entries) {
      for (const ref of group.refs ?? []) {
        const logo = ref.config?.logo;
        if (!logo?.src) continue;
        const replacement = replacements.get(logo.src);
        if (replacement) {
          logo.src = replacement;
          references++;
          changed = true;
        }
        remaining.add(logo.src);
      }
    }
    if (changed) writes.set(`src/manifest/${name}`, entries);
  }
  for (const src of replacements.keys()) {
    if (remaining.has(src)) throw new Error(`待归档素材仍有引用：${src}`);
  }
  writes.set(rulesRelative, {
    standards,
    preserve: [...preserve].sort(),
    variants: [...variants].sort(),
  });

  const backup = `.cache/logo-backups/${Date.now()}-${randomUUID()}`;
  const backupRoot = path.join(projectRoot, backup);
  const originals = new Map<string, Buffer | null>();
  for (const relative of writes.keys()) {
    const file = path.join(projectRoot, relative);
    const original = fs.existsSync(file) ? fs.readFileSync(file) : null;
    originals.set(relative, original);
    if (original !== null) {
      const dest = path.join(backupRoot, relative);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, original);
    }
  }
  const journal = {
    decisions,
    moves,
    files: [...originals].map(([file, value]) => ({
      file,
      existed: value !== null,
    })),
  };
  writeJsonAtomic(path.join(backupRoot, "operation.json"), {
    ...journal,
    status: "prepared",
  });
  const moved: typeof moves = [];
  const written: string[] = [];
  try {
    // 扫描/备份期间若其他工具改动了输入，不覆盖它们。
    if (reviewRevision(projectRoot) !== expectedRevision)
      throw new Error("准备期间数据发生变化，已停止执行。");
    for (const [relative, value] of writes) {
      writeJsonAtomic(path.join(projectRoot, relative), value);
      written.push(relative);
    }
    for (const move of moves) {
      fs.mkdirSync(path.dirname(path.join(projectRoot, move.to)), {
        recursive: true,
      });
      fs.renameSync(
        path.join(projectRoot, move.from),
        path.join(projectRoot, move.to),
      );
      moved.push(move);
    }
    writeJsonAtomic(path.join(backupRoot, "operation.json"), {
      ...journal,
      status: "complete",
    });
  } catch (error) {
    const failures: string[] = [];
    for (const move of moved.reverse()) {
      try {
        fs.renameSync(
          path.join(projectRoot, move.to),
          path.join(projectRoot, move.from),
        );
      } catch {
        failures.push(move.from);
      }
    }
    for (const relative of written.reverse()) {
      try {
        const original = originals.get(relative)!;
        const file = path.join(projectRoot, relative);
        if (original === null) fs.rmSync(file, { force: true });
        else fs.writeFileSync(file, original);
      } catch {
        failures.push(relative);
      }
    }
    try {
      writeJsonAtomic(path.join(backupRoot, "operation.json"), {
        ...journal,
        status: failures.length ? "rollback-incomplete" : "rolled-back",
        failures,
      });
    } catch {
      // 恢复记录写入失败时，原始 prepared 记录和备份仍保留。
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${message}。${failures.length ? `回滚未完成：${failures.join("、")}` : "本批次修改已回滚"}。恢复记录：${backup}`,
    );
  }
  return {
    references,
    archived: moves.length,
    preserved: decisions.filter((item) => item.action === "preserve").length,
    standards: decisions.filter((item) => item.action === "standard").length,
    backup,
  };
}
