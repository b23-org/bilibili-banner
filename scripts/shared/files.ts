import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DEFAULT_PROJECT_ROOT } from "./paths";

interface BiomeCommand {
  readonly command: string;
  readonly prefixArgs: readonly string[];
}

let cachedBiomeCommand: BiomeCommand | null = null;

function isLinuxMusl(): boolean {
  if (process.platform !== "linux") return false;
  const report = process.report?.getReport() as
    | { header?: { glibcVersionRuntime?: string } }
    | undefined;
  return !report?.header?.glibcVersionRuntime;
}

function resolveBiomeCommand(): BiomeCommand {
  if (cachedBiomeCommand) return cachedBiomeCommand;

  const platformMap: Record<string, Record<string, string>> = {
    win32: {
      x64: "@biomejs/cli-win32-x64/biome.exe",
      arm64: "@biomejs/cli-win32-arm64/biome.exe",
    },
    darwin: {
      x64: "@biomejs/cli-darwin-x64/biome",
      arm64: "@biomejs/cli-darwin-arm64/biome",
    },
    linux: {
      x64: "@biomejs/cli-linux-x64/biome",
      arm64: "@biomejs/cli-linux-arm64/biome",
    },
    "linux-musl": {
      x64: "@biomejs/cli-linux-x64-musl/biome",
      arm64: "@biomejs/cli-linux-arm64-musl/biome",
    },
  };

  const biomePkgJson = path.join(
    DEFAULT_PROJECT_ROOT,
    "node_modules/@biomejs/biome/package.json",
  );

  try {
    const realPkg = fs.realpathSync(biomePkgJson);
    const biomeRequire = createRequire(realPkg);
    const platformKey =
      process.platform === "linux" && isLinuxMusl()
        ? "linux-musl"
        : process.platform;
    const pkgSpecifier = platformMap[platformKey]?.[process.arch];
    if (pkgSpecifier) {
      cachedBiomeCommand = {
        command: biomeRequire.resolve(pkgSpecifier),
        prefixArgs: [],
      };
      return cachedBiomeCommand;
    }
  } catch {
    // 回退至通用 Node 包装入口
  }

  cachedBiomeCommand = {
    command: process.execPath,
    prefixArgs: [
      path.join(DEFAULT_PROJECT_ROOT, "node_modules/@biomejs/biome/bin/biome"),
    ],
  };
  return cachedBiomeCommand;
}

/**
 * 将对象序列化并通过项目本地 Biome（读取仓库 `biome.json`）格式化为完全符合 lint 规范的 JSON 文本
 */
export function formatJsonWithBiome(
  value: unknown,
  logicalFilePath = "src/manifest/manifest.json",
): string {
  const raw = `${JSON.stringify(value, null, 2)}\n`;
  const normalizedPath = logicalFilePath.replace(/\\/g, "/");
  const stdinPath =
    normalizedPath.endsWith(".json") &&
    !normalizedPath.startsWith(".cache/") &&
    !normalizedPath.startsWith("..")
      ? normalizedPath
      : "src/manifest/manifest.json";

  const { command, prefixArgs } = resolveBiomeCommand();
  const configPath = path.join(DEFAULT_PROJECT_ROOT, "biome.json");
  const result = spawnSync(
    command,
    [
      ...prefixArgs,
      "format",
      `--config-path=${configPath}`,
      `--stdin-file-path=${stdinPath}`,
    ],
    {
      cwd: DEFAULT_PROJECT_ROOT,
      input: raw,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  if (result.error) {
    throw new Error(`调用 Biome 格式化 JSON 失败: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (result.status !== 0 || !result.stdout) {
    throw new Error(
      `Biome 格式化 JSON 返回异常 (code=${result.status}): ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

/**
 * 检查路径在文件系统上是否存在（包括断裂符号链接）
 */
export function pathExists(targetPath: string): boolean {
  return fs.lstatSync(targetPath, { throwIfNoEntry: false }) !== undefined;
}

/**
 * 将数据序列化为格式化 JSON 并通过同目录临时文件原子替换写入目标路径
 */
export function writeJsonAtomic(filePath: string, value: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // 保留原始写入错误
    }
    throw error;
  }
}

/**
 * 确保所有参与原子移动的目录已创建，且位于同一文件系统挂载点（相同 st_dev）
 */
export function assertSameFilesystem(directories: readonly string[]): void {
  if (directories.length <= 1) return;
  let expectedDev: number | undefined;

  for (const dir of directories) {
    fs.mkdirSync(dir, { recursive: true });
    const dev = fs.statSync(dir).dev;
    if (expectedDev === undefined) {
      expectedDev = dev;
    } else if (dev !== expectedDev) {
      throw new Error(
        "原子事务要求缓存目录、素材目录与元数据清单位于同一文件系统",
      );
    }
  }
}

/**
 * 读取目录子项并过滤掉 macOS `.DS_Store` 系统文件
 */
export function visibleDirEntries(dirPath: string): fs.Dirent[] {
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter(({ name }) => name !== ".DS_Store");
}

/**
 * 安全删除空目录（绝不执行递归删除 `rmSync(recursive)`）
 * - 若目录已不存在，返回 false
 * - 若存在除 `.DS_Store` 以外的任何子项，直接跳过并返回 false
 * - 若仅残留 `.DS_Store` 文件，先单独删除该文件，再调用非递归 `fs.rmdirSync`
 * - 若并发写入导致 `rmdirSync` 报 `ENOTEMPTY` / `EEXIST`，安全跳过并返回 false
 */
export function removeDirectoryIfEmpty(dirPath: string): boolean {
  if (!pathExists(dirPath)) return false;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return false;
    throw error;
  }

  const meaningful = entries.filter(({ name }) => name !== ".DS_Store");
  if (meaningful.length > 0) {
    return false;
  }

  for (const entry of entries) {
    if (entry.name === ".DS_Store" && !entry.isDirectory()) {
      try {
        fs.unlinkSync(path.join(dirPath, ".DS_Store"));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") throw error;
      }
    }
  }

  try {
    fs.rmdirSync(dirPath);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST") {
      return false;
    }
    throw error;
  }
}
