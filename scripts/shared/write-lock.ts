import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { WorkspacePaths } from "./paths";
import { recoverPendingTransactions } from "./transaction";

export const DEFAULT_WRITE_LOCK_TIMEOUT_MS = 30_000;

export class WriteLockTimeoutError extends Error {
  constructor(lockFile: string, timeoutMs: number, options?: ErrorOptions) {
    super(
      `等待档案写锁超时 (${timeoutMs}ms): 另一写入任务仍占用 ${lockFile}，请稍后重试。`,
      options,
    );
    this.name = "WriteLockTimeoutError";
  }
}

/**
 * 获取工作区级互斥写锁，并在临界区入口固定恢复所有未决事务
 * 适用于 `grab` 发布、`clean-logo` 批量应用、`check-data --clean` 及未来 R2 同步任务
 *
 * 注意：`work` 应为同步本地磁盘操作；网络下载、图像分析与人工审查必须在锁外执行。
 * 进程异常退出时操作系统内核会自动释放 SQLite 文件锁，不会遗留死锁文件。
 */
export function withWriteLock<T>(
  paths: WorkspacePaths,
  work: () => T,
  timeoutMs = DEFAULT_WRITE_LOCK_TIMEOUT_MS,
): T {
  fs.mkdirSync(path.dirname(paths.writeLockFile), { recursive: true });
  const db = new DatabaseSync(paths.writeLockFile);
  let acquired = false;
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(timeoutMs))}`);
    try {
      db.exec("BEGIN IMMEDIATE");
      acquired = true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/locked|busy/i.test(msg)) {
        throw new WriteLockTimeoutError(paths.writeLockFile, timeoutMs, {
          cause: error,
        });
      }
      throw error;
    }

    recoverPendingTransactions(paths);
    return work();
  } finally {
    if (acquired) {
      try {
        db.exec("COMMIT");
      } catch {
        // close() 会自动释放底层事务锁
      }
    }
    db.close();
  }
}
