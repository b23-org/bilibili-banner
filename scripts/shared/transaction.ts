import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertSameFilesystem,
  formatJsonWithBiome,
  pathExists,
  writeJsonAtomic,
} from "./files";
import type { WorkspacePaths } from "./paths";
import { toProjectRelativePath } from "./paths";

export interface PlaceOperation {
  readonly kind: "place";
  readonly id: string;
  readonly stagedRel: string;
  readonly targetRel: string;
  readonly backupRel: string;
  readonly hadOriginal: boolean;
}

export interface ArchiveLogoOperation {
  readonly kind: "archive-logo";
  readonly id: string;
  readonly sourceRel: string;
  readonly archiveRel: string;
  readonly backupRel: string;
  readonly reusedExistingArchive: boolean;
}

export type TransactionOperation = PlaceOperation | ArchiveLogoOperation;

export interface TransactionJournal {
  readonly txId: string;
  readonly createdAt: string;
  readonly operations: readonly TransactionOperation[];
  readonly externalOperationFileRel?: string;
}

export interface TransactionHooks {
  readonly onBeforeApplyOperation?: (
    op: TransactionOperation,
    index: number,
  ) => void;
  readonly onBeforeCommit?: () => void;
  readonly onAfterCommitBeforeCleanup?: () => void;
}

export class TransactionRollbackError extends Error {
  constructor(
    readonly causeError: unknown,
    readonly rollbackFailures: readonly string[],
  ) {
    const baseMessage =
      causeError instanceof Error ? causeError.message : String(causeError);
    super(baseMessage, { cause: causeError });
    this.name = "TransactionRollbackError";
  }
}

function journalFilePath(txDir: string): string {
  return path.join(txDir, "journal.json");
}

function committedMarkerPath(txDir: string): string {
  return path.join(txDir, "COMMITTED");
}

function writeCommittedMarker(txDir: string): void {
  const marker = committedMarkerPath(txDir);
  const temp = `${marker}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${new Date().toISOString()}\n`, "utf8");
  fs.renameSync(temp, marker);
}

function applySingleOperation(
  paths: WorkspacePaths,
  txDir: string,
  op: TransactionOperation,
): void {
  if (op.kind === "place") {
    const stagedAbs = path.join(txDir, op.stagedRel);
    const targetAbs = path.join(paths.root, op.targetRel);
    const backupAbs = path.join(txDir, op.backupRel);

    fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
    if (op.hadOriginal && pathExists(targetAbs)) {
      fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
      fs.renameSync(targetAbs, backupAbs);
    }
    fs.renameSync(stagedAbs, targetAbs);
    return;
  }

  const sourceAbs = path.join(paths.root, op.sourceRel);
  const archiveAbs = path.join(paths.root, op.archiveRel);
  const backupAbs = path.join(txDir, op.backupRel);

  if (op.reusedExistingArchive) {
    fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
    fs.renameSync(sourceAbs, backupAbs);
  } else {
    fs.mkdirSync(path.dirname(archiveAbs), { recursive: true });
    fs.renameSync(sourceAbs, archiveAbs);
  }
}

function rollbackSingleOperation(
  paths: WorkspacePaths,
  txDir: string,
  op: TransactionOperation,
): void {
  if (op.kind === "place") {
    const targetAbs = path.join(paths.root, op.targetRel);
    const backupAbs = path.join(txDir, op.backupRel);

    if (op.hadOriginal) {
      // backup 不存在说明尚未触碰原 target，或前次恢复已归位
      if (!pathExists(backupAbs)) return;
      fs.rmSync(targetAbs, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      fs.renameSync(backupAbs, targetAbs);
      return;
    }

    if (pathExists(targetAbs)) {
      fs.rmSync(targetAbs, { recursive: true, force: true });
    }
    return;
  }

  const sourceAbs = path.join(paths.root, op.sourceRel);
  if (pathExists(sourceAbs)) return;

  if (op.reusedExistingArchive) {
    const backupAbs = path.join(txDir, op.backupRel);
    if (!pathExists(backupAbs)) return;
    fs.mkdirSync(path.dirname(sourceAbs), { recursive: true });
    fs.renameSync(backupAbs, sourceAbs);
  } else {
    const archiveAbs = path.join(paths.root, op.archiveRel);
    if (!pathExists(archiveAbs)) return;
    fs.mkdirSync(path.dirname(sourceAbs), { recursive: true });
    fs.renameSync(archiveAbs, sourceAbs);
  }
}

function rollbackJournal(
  paths: WorkspacePaths,
  txDir: string,
  journal: TransactionJournal,
): string[] {
  const failures: string[] = [];
  for (const op of [...journal.operations].reverse()) {
    try {
      rollbackSingleOperation(paths, txDir, op);
    } catch {
      failures.push(op.kind === "place" ? op.targetRel : op.sourceRel);
    }
  }

  if (journal.externalOperationFileRel) {
    const opFileAbs = path.join(paths.root, journal.externalOperationFileRel);
    if (pathExists(opFileAbs)) {
      try {
        const existing = JSON.parse(
          fs.readFileSync(opFileAbs, "utf8"),
        ) as Record<string, unknown>;
        writeJsonAtomic(opFileAbs, {
          ...existing,
          status: failures.length > 0 ? "rollback-incomplete" : "rolled-back",
          failures,
        });
      } catch {
        // 保留原有 operation.json
      }
    }
  }

  if (failures.length === 0) {
    fs.rmSync(txDir, { recursive: true, force: true });
  }
  return failures;
}

/**
 * 恢复 `.cache/tx/` 下所有未完成的事务（必须在持有工作区写锁时调用）
 * - 无 `journal.json`：准备阶段中断，尚未触碰正式目录，直接清理事务目录
 * - 有 `journal.json` 且无 `COMMITTED`：提交点前中断，按逆序完整回滚原件与新增项
 * - 有 `COMMITTED`：已越过提交点，正式文件均已就位，直接清理残留备份目录
 */
export function recoverPendingTransactions(paths: WorkspacePaths): void {
  if (!pathExists(paths.txRootDir)) return;

  const entries = fs.readdirSync(paths.txRootDir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const txDir = path.join(paths.txRootDir, entry.name);
    if (!entry.isDirectory()) {
      fs.rmSync(txDir, { force: true });
      continue;
    }

    if (pathExists(committedMarkerPath(txDir))) {
      fs.rmSync(txDir, { recursive: true, force: true });
      continue;
    }

    const jPath = journalFilePath(txDir);
    if (!pathExists(jPath)) {
      fs.rmSync(txDir, { recursive: true, force: true });
      continue;
    }

    const journal = JSON.parse(
      fs.readFileSync(jPath, "utf8"),
    ) as TransactionJournal;
    const failures = rollbackJournal(paths, txDir, journal);
    if (failures.length > 0) {
      throw new Error(
        `恢复未完成事务 (${journal.txId}) 失败，以下路径未能回滚: ${failures.join(", ")}`,
      );
    }
  }
}

/**
 * 计算变种 Logo 的归档计划（支持同名同内容去重复用、同名不同内容追加内容哈希后缀）
 */
export function planLogoArchiveDestination(
  paths: WorkspacePaths,
  year: string,
  fileName: string,
  sourceAbsPath: string,
): { archiveRel: string; reusedExistingArchive: boolean } {
  const defaultArchiveAbs = path.join(paths.variantsLogoDir, year, fileName);
  const defaultArchiveRel = toProjectRelativePath(paths, defaultArchiveAbs);

  if (!pathExists(defaultArchiveAbs)) {
    return { archiveRel: defaultArchiveRel, reusedExistingArchive: false };
  }

  const sourceBytes = fs.readFileSync(sourceAbsPath);
  const existingBytes = fs.readFileSync(defaultArchiveAbs);
  if (sourceBytes.equals(existingBytes)) {
    return { archiveRel: defaultArchiveRel, reusedExistingArchive: true };
  }

  const sha8 = createHash("sha256")
    .update(sourceBytes)
    .digest("hex")
    .slice(0, 8);
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  const hashedFileName = `${stem}.${sha8}${ext}`;
  const hashedArchiveAbs = path.join(
    paths.variantsLogoDir,
    year,
    hashedFileName,
  );
  const hashedArchiveRel = toProjectRelativePath(paths, hashedArchiveAbs);

  if (pathExists(hashedArchiveAbs)) {
    const hashedExisting = fs.readFileSync(hashedArchiveAbs);
    if (sourceBytes.equals(hashedExisting)) {
      return { archiveRel: hashedArchiveRel, reusedExistingArchive: true };
    }
  }

  return { archiveRel: hashedArchiveRel, reusedExistingArchive: false };
}

/**
 * 工作区文件与元数据原子事务构建器（调用方须在 `withWriteLock` 内使用）
 */
export class ArchiveTransaction {
  readonly txId: string;
  readonly txDir: string;
  private readonly stagedRoot: string;
  private readonly operations: TransactionOperation[] = [];
  private opSeq = 0;
  private externalOperationFileRel?: string;

  constructor(private readonly paths: WorkspacePaths) {
    this.txId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    this.txDir = path.join(paths.txRootDir, this.txId);
    this.stagedRoot = path.join(this.txDir, "staged");

    assertSameFilesystem([
      paths.txRootDir,
      paths.assetsDir,
      paths.manifestDir,
      paths.variantsLogoDir,
      path.dirname(paths.logoRulesFile),
    ]);
    fs.mkdirSync(this.stagedRoot, { recursive: true });
  }

  setExternalOperationFile(absOrRelPath: string): void {
    const abs = path.isAbsolute(absOrRelPath)
      ? absOrRelPath
      : path.join(this.paths.root, absOrRelPath);
    this.externalOperationFileRel = toProjectRelativePath(this.paths, abs);
  }

  /**
   * 将暂存目录或文件移入事务内部暂存区，并登记为待替换目标
   */
  stagePathFromExternal(externalStagedAbs: string, targetAbs: string): void {
    const id = String(++this.opSeq).padStart(4, "0");
    const stagedRel = path.posix.join("staged", id);
    const internalStagedAbs = path.join(this.txDir, stagedRel);
    fs.mkdirSync(path.dirname(internalStagedAbs), { recursive: true });
    fs.renameSync(externalStagedAbs, internalStagedAbs);

    const targetRel = toProjectRelativePath(this.paths, targetAbs);
    this.operations.push({
      kind: "place",
      id,
      stagedRel,
      targetRel,
      backupRel: path.posix.join("backup", id),
      hadOriginal: pathExists(targetAbs),
    });
  }

  /**
   * 仅针对目标单个 JSON 内容执行 Biome 格式化并写入事务暂存区
   */
  stageJsonWrite(targetAbs: string, value: unknown): void {
    const id = String(++this.opSeq).padStart(4, "0");
    const stagedRel = path.posix.join("staged", `${id}.json`);
    const internalStagedAbs = path.join(this.txDir, stagedRel);
    const targetRel = toProjectRelativePath(this.paths, targetAbs);

    fs.mkdirSync(path.dirname(internalStagedAbs), { recursive: true });
    fs.writeFileSync(
      internalStagedAbs,
      formatJsonWithBiome(value, targetRel),
      "utf8",
    );

    this.operations.push({
      kind: "place",
      id,
      stagedRel,
      targetRel,
      backupRel: path.posix.join("backup", `${id}.json`),
      hadOriginal: pathExists(targetAbs),
    });
  }

  /**
   * 登记变种 Logo 归档操作（自动处理同名同内容复用与同名异内容哈希分流）
   */
  stageLogoArchive(year: string, fileName: string, sourceAbs: string): void {
    const id = String(++this.opSeq).padStart(4, "0");
    const { archiveRel, reusedExistingArchive } = planLogoArchiveDestination(
      this.paths,
      year,
      fileName,
      sourceAbs,
    );
    const sourceRel = toProjectRelativePath(this.paths, sourceAbs);
    this.operations.push({
      kind: "archive-logo",
      id,
      sourceRel,
      archiveRel,
      backupRel: path.posix.join("backup", `${id}-${fileName}`),
      reusedExistingArchive,
    });
  }

  /**
   * 丢弃尚未进入执行阶段的事务暂存区
   */
  abortPrepared(): void {
    fs.rmSync(this.txDir, { recursive: true, force: true });
  }

  /**
   * 提交并执行全部已登记操作；提交点前任一步失败均自动回滚并抛出 TransactionRollbackError
   */
  commit(hooks?: TransactionHooks): void {
    if (this.operations.length === 0) {
      this.abortPrepared();
      return;
    }

    const journal: TransactionJournal = {
      txId: this.txId,
      createdAt: new Date().toISOString(),
      operations: this.operations,
      ...(this.externalOperationFileRel
        ? { externalOperationFileRel: this.externalOperationFileRel }
        : {}),
    };

    writeJsonAtomic(journalFilePath(this.txDir), journal);

    try {
      for (let i = 0; i < this.operations.length; i++) {
        const op = this.operations[i]!;
        hooks?.onBeforeApplyOperation?.(op, i);
        applySingleOperation(this.paths, this.txDir, op);
      }
      hooks?.onBeforeCommit?.();
      writeCommittedMarker(this.txDir);
    } catch (error) {
      const failures = rollbackJournal(this.paths, this.txDir, journal);
      throw new TransactionRollbackError(error, failures);
    }

    if (this.externalOperationFileRel) {
      const opFileAbs = path.join(
        this.paths.root,
        this.externalOperationFileRel,
      );
      if (pathExists(opFileAbs)) {
        const existing = JSON.parse(
          fs.readFileSync(opFileAbs, "utf8"),
        ) as Record<string, unknown>;
        writeJsonAtomic(opFileAbs, {
          ...existing,
          status: "complete",
        });
      }
    }

    hooks?.onAfterCommitBeforeCleanup?.();
    fs.rmSync(this.txDir, { recursive: true, force: true });
  }
}
