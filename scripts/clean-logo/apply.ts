import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../shared/files";
import { analyzeLogoImage } from "../shared/logo-image";
import {
  loadLogoRules,
  normalizeLogoRulesForWrite,
} from "../shared/logo-rules";
import { readAllManifests } from "../shared/manifest";
import {
  DEFAULT_PROJECT_ROOT,
  resolveWorkspacePaths,
  toProjectRelativePath,
  type WorkspacePaths,
} from "../shared/paths";
import {
  ArchiveTransaction,
  planLogoArchiveDestination,
  type TransactionHooks,
  TransactionRollbackError,
} from "../shared/transaction";
import {
  DEFAULT_WRITE_LOCK_TIMEOUT_MS,
  withWriteLock,
} from "../shared/write-lock";
import { parseDecisions, reviewRevision, validateCandidates } from "./review";
import type { ApplySummary, ReviewDecision, YearScanResult } from "./types";

export interface ApplyDecisionsOptions {
  readonly lockTimeoutMs?: number;
  readonly hooks?: TransactionHooks;
}

/**
 * 在工作区统一写锁保护下复核版本、备份原始文件并原子提交引用替换与变种归档
 */
export function applyDecisions(
  input: ReviewDecision[],
  years: YearScanResult[],
  expectedRevision: string,
  rootOrPaths: string | WorkspacePaths = DEFAULT_PROJECT_ROOT,
  options?: ApplyDecisionsOptions,
): ApplySummary {
  const paths =
    typeof rootOrPaths === "string"
      ? resolveWorkspacePaths(rootOrPaths)
      : rootOrPaths;

  const decisions = parseDecisions(input).filter(
    (item) => item.action !== "pending",
  );
  if (decisions.length === 0) {
    throw new Error("请先标记需要处理的 Logo。");
  }
  validateCandidates(decisions, years);

  return withWriteLock(
    paths,
    () => {
      if (reviewRevision(paths) !== expectedRevision) {
        throw new Error(
          "素材或元数据已变化，本次标记尚未执行。请重启工具重新扫描并核对草稿。",
        );
      }

      const rules = loadLogoRules(paths.logoRulesFile);
      const preserve = new Set(rules.preserve);
      const variants = new Set(rules.variants);
      const standards = { ...rules.standards };

      for (const item of decisions) {
        if (item.action === "standard") {
          standards[item.year] = `logo/${item.year}/${item.fileName}`;
        }
      }

      const replacements = new Map<string, string>();
      const archiveItems: Array<{
        year: string;
        fileName: string;
        sourceAbs: string;
        fromRel: string;
        toRel: string;
        reusedExistingArchive: boolean;
      }> = [];

      for (const item of decisions) {
        const src = `logo/${item.year}/${item.fileName}`;
        const sourceAbs = path.join(paths.assetsDir, src);
        if (!fs.existsSync(sourceAbs)) {
          throw new Error(`素材已不存在：${src}`);
        }

        if (item.action === "replace") {
          const target = standards[item.year];
          if (!target) throw new Error(`请先为 ${item.year} 年选择标杆。`);
          if (target === src) throw new Error("不能将标杆自身标记为待替换。");

          const targetAbs = path.join(paths.assetsDir, target);
          if (!fs.existsSync(targetAbs)) {
            throw new Error(`标杆素材不存在：${target}`);
          }
          // 标杆损坏不可作为替换目标
          analyzeLogoImage(fs.readFileSync(targetAbs));

          replacements.set(src, target);
          const planned = planLogoArchiveDestination(
            paths,
            item.year,
            item.fileName,
            sourceAbs,
          );
          archiveItems.push({
            year: item.year,
            fileName: item.fileName,
            sourceAbs,
            fromRel: toProjectRelativePath(paths, sourceAbs),
            toRel: planned.archiveRel,
            reusedExistingArchive: planned.reusedExistingArchive,
          });
          variants.add(item.fileName);
          preserve.delete(item.fileName);
        } else if (item.action === "preserve") {
          preserve.add(item.fileName);
          variants.delete(item.fileName);
        } else {
          analyzeLogoImage(fs.readFileSync(sourceAbs));
          preserve.delete(item.fileName);
          variants.delete(item.fileName);
        }
      }

      const writes = new Map<string, unknown>();
      const remaining = new Set<string>();
      let references = 0;

      for (const { filePath, entries } of readAllManifests(paths.manifestDir)) {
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
        if (changed) {
          writes.set(filePath, entries);
        }
      }

      for (const src of replacements.keys()) {
        if (remaining.has(src)) {
          throw new Error(`待归档素材仍有引用：${src}`);
        }
      }

      writes.set(
        paths.logoRulesFile,
        normalizeLogoRulesForWrite({
          standards,
          preserve: [...preserve],
          variants: [...variants],
        }),
      );

      // 保留批次历史备份目录（供人工追溯与 UI 提示展示）
      const backupRoot = path.join(
        paths.logoBackupsDir,
        `${Date.now()}-${randomUUID()}`,
      );
      const backupRel = toProjectRelativePath(paths, backupRoot);

      const trackedFiles: Array<{ file: string; existed: boolean }> = [];
      for (const targetAbs of writes.keys()) {
        const relative = toProjectRelativePath(paths, targetAbs);
        const existed = fs.existsSync(targetAbs);
        trackedFiles.push({ file: relative, existed });
        if (existed) {
          const dest = path.join(backupRoot, relative);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, fs.readFileSync(targetAbs));
        }
      }

      const operationFileAbs = path.join(backupRoot, "operation.json");
      writeJsonAtomic(operationFileAbs, {
        decisions,
        moves: archiveItems.map((m) => ({
          from: m.fromRel,
          to: m.toRel,
          reusedExistingArchive: m.reusedExistingArchive,
        })),
        files: trackedFiles,
        status: "prepared",
      });

      const tx = new ArchiveTransaction(paths);
      tx.setExternalOperationFile(operationFileAbs);

      try {
        for (const [targetAbs, value] of writes) {
          tx.stageJsonWrite(targetAbs, value);
        }
        for (const item of archiveItems) {
          tx.stageLogoArchive(item.year, item.fileName, item.sourceAbs);
        }
      } catch (error) {
        tx.abortPrepared();
        throw error;
      }

      try {
        tx.commit(options?.hooks);
      } catch (error) {
        if (error instanceof TransactionRollbackError) {
          const message =
            error.causeError instanceof Error
              ? error.causeError.message
              : String(error.causeError);
          const failures = error.rollbackFailures;
          throw new Error(
            `${message}。${failures.length > 0 ? `回滚未完成：${failures.join("、")}` : "本批次修改已回滚"}。恢复记录：${backupRel}`,
            { cause: error },
          );
        }
        throw error;
      }

      return {
        references,
        archived: archiveItems.length,
        preserved: decisions.filter((item) => item.action === "preserve")
          .length,
        standards: decisions.filter((item) => item.action === "standard")
          .length,
        backup: backupRel,
      };
    },
    options?.lockTimeoutMs ?? DEFAULT_WRITE_LOCK_TIMEOUT_MS,
  );
}
