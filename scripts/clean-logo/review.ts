import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ReviewDecision, YearScanResult } from "./types";

export function parseDecisions(value: unknown): ReviewDecision[] {
  if (!Array.isArray(value) || value.length > 10000) {
    throw new Error("标记必须是数组，且不能超过 10000 项。");
  }
  const seen = new Set<string>();
  const standards = new Set<string>();
  const fileActions = new Map<string, boolean>();
  return value.map((item: unknown) => {
    if (!item || typeof item !== "object")
      throw new Error("无效的 Logo 标记。");
    const { year, fileName, action, source } = item as Record<string, unknown>;
    if (
      typeof year !== "string" ||
      !/^\d{4}$/.test(year) ||
      typeof fileName !== "string" ||
      !/^[a-f0-9]{40}\.png$/.test(fileName) ||
      (action !== "pending" &&
        action !== "standard" &&
        action !== "preserve" &&
        action !== "replace")
    ) {
      throw new Error("标记包含无效年份、文件名或操作。");
    }
    const replacing = action === "replace";
    if (
      action !== "pending" &&
      fileActions.has(fileName) &&
      fileActions.get(fileName) !== replacing
    ) {
      throw new Error("同一图片在不同年份不能同时标记为替换和保留/标杆。");
    }
    if (action !== "pending") fileActions.set(fileName, replacing);
    const key = `${year}/${fileName}`;
    if (seen.has(key)) throw new Error(`同一个 Logo 不能有多个标记：${key}`);
    seen.add(key);
    if (action === "standard") {
      if (standards.has(year)) throw new Error(`${year} 年只能选择一个标杆。`);
      standards.add(year);
    }
    return {
      year,
      fileName,
      action,
      ...(source === "rule" && action === "replace"
        ? { source: "rule" as const }
        : {}),
    };
  });
}

export function validateCandidates(
  decisions: ReviewDecision[],
  years: YearScanResult[],
): void {
  const allowed = new Set(
    years.flatMap((year) =>
      year.candidates.map((item) => `${year.year}/${item.fileName}`),
    ),
  );
  for (const item of decisions) {
    if (!allowed.has(`${item.year}/${item.fileName}`)) {
      throw new Error(
        `该 Logo 不在本次候选中：${item.year}/${item.fileName}，请重新扫描。`,
      );
    }
  }
}

/** 内容指纹覆盖规则、全部 Manifest 与 Logo，拒绝应用过期审查结果。 */
export function reviewRevision(root: string): string {
  const hash = createHash("sha256");
  const visit = (relative: string, identity = relative): void => {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute)) {
      hash.update(JSON.stringify([identity, null]));
      return;
    }
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink())
      throw new Error(`审查目录不支持符号链接：${relative}`);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort())
        visit(path.join(relative, name));
    } else {
      const content = fs.readFileSync(absolute);
      hash.update(JSON.stringify([identity, content.length]));
      hash.update(content);
    }
  };
  // 仅读取新位置，沿用旧逻辑标识，避免目录迁移使未变化的人工草稿失效。
  visit("scripts/data/logo-rules.json", "scripts/grab/data/logo-rules.json");
  visit("src/manifest");
  visit("public/assets/logo");
  return hash.digest("hex");
}

export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
    fs.renameSync(temporary, file);
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      /* 保留原始写入错误。 */
    }
    throw error;
  }
}

/** 仅为没有人工决定的已知变种预选；显式 pending 也属于人工决定。 */
export function seedKnownVariantDecisions(
  existing: ReviewDecision[],
  years: YearScanResult[],
): ReviewDecision[] {
  const result = [...existing];
  const decided = new Set(
    existing.map((item) => `${item.year}/${item.fileName}`),
  );
  for (const year of years) {
    if (!year.standardSrc || !year.standardDetails) continue;
    for (const item of year.candidates) {
      if (item.knownVariant && !decided.has(`${year.year}/${item.fileName}`)) {
        // preserve/variants 是跨年份文件名规则，已有人工保留决定优先。
        if (
          existing.some(
            (decision) =>
              decision.fileName === item.fileName &&
              (decision.action === "preserve" ||
                decision.action === "standard"),
          )
        )
          continue;
        result.push({
          year: year.year,
          fileName: item.fileName,
          action: "replace",
          source: "rule",
        });
      }
    }
  }
  return result;
}
