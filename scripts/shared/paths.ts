import path, { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SHARED_DIR = dirname(fileURLToPath(import.meta.url));

/** 默认工作区根目录（始终基于模块文件位置解析，不受进程 cwd 影响） */
export const DEFAULT_PROJECT_ROOT = path.resolve(SHARED_DIR, "../..");

export interface WorkspacePaths {
  readonly root: string;
  readonly publicDir: string;
  readonly assetsDir: string;
  readonly logoDir: string;
  readonly extensionsAssetDir: string;
  readonly manifestDir: string;
  readonly logoRulesFile: string;
  readonly cacheDir: string;
  readonly txRootDir: string;
  readonly writeLockFile: string;
  readonly stagingRootDir: string;
  readonly variantsLogoDir: string;
  readonly logoBackupsDir: string;
  readonly extensionsCacheDir: string;
  readonly cleanLogoLockFile: string;
}

export interface WorkspacePathOverrides {
  readonly root?: string;
  readonly publicDir?: string;
  readonly assetsDir?: string;
  readonly manifestDir?: string;
  readonly logoRulesFile?: string;
  readonly cacheDir?: string;
  readonly stagingRootDir?: string;
  readonly extensionsCacheDir?: string;
}

/**
 * 解析工作区全部标准目录与文件路径
 * 支持在测试中传入 root 或细粒度目录覆盖，实现完全隔离
 */
export function resolveWorkspacePaths(
  overrides?: string | WorkspacePathOverrides,
): WorkspacePaths {
  const opts =
    typeof overrides === "string" ? { root: overrides } : (overrides ?? {});

  const root = path.resolve(opts.root ?? DEFAULT_PROJECT_ROOT);
  const publicDir = path.resolve(opts.publicDir ?? path.join(root, "public"));
  const assetsDir = path.resolve(
    opts.assetsDir ?? path.join(publicDir, "assets"),
  );
  const cacheDir = path.resolve(opts.cacheDir ?? path.join(root, ".cache"));

  return {
    root,
    publicDir,
    assetsDir,
    logoDir: path.join(assetsDir, "logo"),
    extensionsAssetDir: path.join(assetsDir, "extensions"),
    manifestDir: path.resolve(
      opts.manifestDir ?? path.join(root, "src/manifest"),
    ),
    logoRulesFile: path.resolve(
      opts.logoRulesFile ?? path.join(root, "scripts/data/logo-rules.json"),
    ),
    cacheDir,
    txRootDir: path.join(cacheDir, "tx"),
    writeLockFile: path.join(cacheDir, "write-lock.sqlite"),
    stagingRootDir: path.resolve(
      opts.stagingRootDir ?? path.join(cacheDir, "staging"),
    ),
    variantsLogoDir: path.join(cacheDir, "variants-logo"),
    logoBackupsDir: path.join(cacheDir, "logo-backups"),
    extensionsCacheDir: path.resolve(
      opts.extensionsCacheDir ?? path.join(cacheDir, "extensions"),
    ),
    cleanLogoLockFile: path.join(cacheDir, "clean-logo.lock"),
  };
}

/**
 * 将绝对路径转换为以 POSIX 斜杠分隔的工作区相对路径
 */
export function toProjectRelativePath(
  paths: Pick<WorkspacePaths, "root">,
  targetPath: string,
): string {
  return path.relative(paths.root, targetPath).split(path.sep).join("/");
}
