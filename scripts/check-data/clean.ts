import { existsSync } from "node:fs";
import path from "node:path";
import { removeDirectoryIfEmpty, visibleDirEntries } from "../shared/files";
import { toProjectRelativePath, type WorkspacePaths } from "../shared/paths";
import { withWriteLock } from "../shared/write-lock";
import type { CleanResult, ValidationIssue } from "./types";

interface DirectoryCandidate {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly depth: number;
}

/**
 * 自底向上扫描目录树，收集移除全部空子目录后仍为空的候选目录
 */
function collectEmptyDirectories(
  paths: WorkspacePaths,
  directory: string,
  depth: number,
  results: DirectoryCandidate[],
): boolean {
  const children = visibleDirEntries(directory);
  let empty = true;

  for (const child of children) {
    if (!child.isDirectory()) {
      empty = false;
      continue;
    }

    const childPath = path.resolve(directory, child.name);
    const childIsEmpty = collectEmptyDirectories(
      paths,
      childPath,
      depth + 1,
      results,
    );
    if (!childIsEmpty) {
      empty = false;
    }
  }

  if (empty) {
    results.push({
      absolutePath: directory,
      relativePath: toProjectRelativePath(paths, directory),
      depth,
    });
  }

  return empty;
}

function findEmptyDirectories(paths: WorkspacePaths): DirectoryCandidate[] {
  if (!existsSync(paths.assetsDir)) return [];

  const results: DirectoryCandidate[] = [];
  for (const child of visibleDirEntries(paths.assetsDir)) {
    if (!child.isDirectory()) continue;
    collectEmptyDirectories(
      paths,
      path.resolve(paths.assetsDir, child.name),
      1,
      results,
    );
  }

  return results.sort(
    (left, right) =>
      right.depth - left.depth ||
      left.relativePath.localeCompare(right.relativePath),
  );
}

/**
 * 扫描并（在 apply=true 时持工作区写锁）安全删除空资源目录
 * 删除阶段仅调用非递归 `removeDirectoryIfEmpty`，绝不会误删并发或残留的有效文件
 */
export function processEmptyDirectories(
  paths: WorkspacePaths,
  apply: boolean,
): CleanResult {
  const startedAt = performance.now();

  if (!apply) {
    const candidates = findEmptyDirectories(paths);
    return {
      apply: false,
      foundDirectories: candidates.map(({ relativePath }) => relativePath),
      removedDirectories: [],
      errors: [],
      durationMs: performance.now() - startedAt,
    };
  }

  return withWriteLock(paths, () => {
    const candidates = findEmptyDirectories(paths);
    const removedDirectories: string[] = [];
    const errors: ValidationIssue[] = [];

    for (const candidate of candidates) {
      try {
        if (removeDirectoryIfEmpty(candidate.absolutePath)) {
          removedDirectories.push(candidate.relativePath);
        }
      } catch (error) {
        errors.push({
          kind: "clean-directory-failed",
          path: candidate.relativePath,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return {
      apply: true,
      foundDirectories: candidates.map(({ relativePath }) => relativePath),
      removedDirectories,
      errors,
      durationMs: performance.now() - startedAt,
    };
  });
}
