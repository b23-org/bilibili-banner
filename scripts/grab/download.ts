import fs from "node:fs";
import path from "node:path";
import { pathExists } from "../shared/files";
import { getRegionDisplayName } from "./regions";
import {
  DownloadError,
  type DownloadItem,
  type GrabConfig,
  type GrabEntry,
  type Reporter,
  type ResolvedResource,
  type SnapshotBundle,
  type StagedBundle,
  type StagedEntry,
} from "./types";

/**
 * 受限并发执行异步任务队列
 */
export async function mapWithConcurrencyLimit<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  limit: number,
): Promise<R[]> {
  if (items.length === 0) return [];

  const actualLimit = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex++;
      results[currentIndex] = await worker(items[currentIndex]!, currentIndex);
    }
  }

  await Promise.all(Array.from({ length: actualLimit }, () => runWorker()));
  return results;
}

/**
 * 根据已解析的资源列表生成下载清单，拦截同名不同源冲突
 */
export function buildDownloadPlan(
  resources: readonly ResolvedResource[],
  stagedDir: string,
): DownloadItem[] {
  const downloadItems: DownloadItem[] = [];
  const seenUrls = new Set<string>();
  const fileToSourceMap = new Map<string, string>();

  for (const res of resources) {
    const { downloadUrl, fileName } = res;
    const existingUrl = fileToSourceMap.get(fileName);
    if (existingUrl && existingUrl !== downloadUrl) {
      throw new DownloadError(
        downloadUrl,
        `检测到资源文件名冲突 [${fileName}]:\n  已记录源: ${existingUrl}\n  冲突源: ${downloadUrl}`,
      );
    }

    fileToSourceMap.set(fileName, downloadUrl);
    if (!seenUrls.has(downloadUrl)) {
      seenUrls.add(downloadUrl);
      downloadItems.push({
        sourceUrl: downloadUrl,
        fileName,
        filePath: path.join(stagedDir, fileName),
      });
    }
  }

  return downloadItems;
}

/**
 * 下载单个远程文件并落盘至指定暂存路径
 */
export async function downloadSingleFile(
  item: DownloadItem,
  config: GrabConfig,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(item.sourceUrl, {
      signal: AbortSignal.timeout(config.downloadTimeoutMs),
      headers: {
        "User-Agent": config.userAgent,
      },
    });
  } catch (err: unknown) {
    throw new DownloadError(
      item.sourceUrl,
      `网络请求失败: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  if (!response.ok) {
    throw new DownloadError(
      item.sourceUrl,
      `HTTP 请求状态码错误: ${response.status} ${response.statusText}`,
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  await fs.promises.writeFile(item.filePath, Buffer.from(arrayBuffer));
}

function formatEntryDisplayName(entry: GrabEntry): string {
  const firstTid = entry.tids[0] ?? 0;
  const regionName = getRegionDisplayName(firstTid);
  const isPreview = entry.ref.name.includes("(预览)");
  return isPreview ? `${regionName} (预览)` : regionName;
}

export interface BatchDownloadResult {
  readonly runStagingDir: string;
  readonly stagedBundles: readonly StagedBundle[];
  readonly stagedLogos: ReadonlyMap<string, string>;
  readonly failedBundleCount: number;
  readonly failedEntryCount: number;
}

/**
 * 在每次运行独立的临时目录中并发下载全部候选 SnapshotBundle 及其关联 Logo
 * 故障隔离策略：单个 SnapshotBundle 下载失败仅跳过该组，不影响其他分区快照继续下载与发布
 */
export async function downloadBundlesToStaging(
  bundles: readonly SnapshotBundle[],
  config: GrabConfig,
  force: boolean,
  report: Reporter,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<BatchDownloadResult> {
  await fs.promises.mkdir(config.paths.stagingRootDir, { recursive: true });
  const runStagingDir = await fs.promises.mkdtemp(
    path.join(config.paths.stagingRootDir, "grab-"),
  );
  const bannersStagingRoot = path.join(runStagingDir, "banners");
  const logosStagingRoot = path.join(runStagingDir, "logos");
  await fs.promises.mkdir(bannersStagingRoot, { recursive: true });
  await fs.promises.mkdir(logosStagingRoot, { recursive: true });

  const logoTasks = new Map<string, Promise<string>>();
  const stagedLogos = new Map<string, string>();

  const ensureLogoStaged = (
    year: string,
    resource: ResolvedResource,
  ): Promise<string> => {
    const logoKey = `logo/${year}/${resource.fileName}`;
    const existingTask = logoTasks.get(logoKey);
    if (existingTask) return existingTask;

    const task = (async () => {
      const stagedLogoPath = path.join(
        logosStagingRoot,
        year,
        resource.fileName,
      );
      await fs.promises.mkdir(path.dirname(stagedLogoPath), {
        recursive: true,
      });

      const liveLogoPath = path.join(
        config.paths.logoDir,
        year,
        resource.fileName,
      );
      if (!force && pathExists(liveLogoPath)) {
        await fs.promises.copyFile(liveLogoPath, stagedLogoPath);
      } else {
        await downloadSingleFile(
          {
            sourceUrl: resource.downloadUrl,
            fileName: resource.fileName,
            filePath: stagedLogoPath,
          },
          config,
          fetchImpl,
        );
      }

      stagedLogos.set(logoKey, stagedLogoPath);
      return stagedLogoPath;
    })();

    logoTasks.set(logoKey, task);
    return task;
  };

  let failedBundleCount = 0;
  let failedEntryCount = 0;

  const outcomes = await mapWithConcurrencyLimit(
    bundles,
    async (bundle): Promise<StagedBundle | null> => {
      const stagedEntries: StagedEntry[] = [];
      try {
        for (const entry of bundle.entries) {
          const displayName = formatEntryDisplayName(entry);
          const stagedDir = path.join(bannersStagingRoot, entry.dirName);
          await fs.promises.mkdir(stagedDir, { recursive: true });

          const plan = buildDownloadPlan(entry.resources, stagedDir);
          report({
            type: "download:start",
            displayName,
            totalFiles: plan.length,
          });

          let completedFiles = 0;
          for (const item of plan) {
            try {
              await downloadSingleFile(item, config, fetchImpl);
              completedFiles++;
              report({
                type: "download:progress",
                displayName,
                doneFiles: completedFiles,
                totalFiles: plan.length,
              });
            } catch (error) {
              const err =
                error instanceof Error ? error : new Error(String(error));
              report({ type: "download:error", displayName, error: err });
              throw err;
            }
          }

          if (entry.logo) {
            try {
              await ensureLogoStaged(entry.logo.year, entry.logo.resource);
            } catch (error) {
              const err =
                error instanceof Error ? error : new Error(String(error));
              report({
                type: "download:error",
                displayName: `[Logo ${entry.logo.year}] ${entry.logo.resource.fileName}`,
                error: err,
              });
              throw err;
            }
          }

          report({ type: "download:done", displayName });
          stagedEntries.push({ entry, stagedDir });
        }

        return { bundle, stagedEntries };
      } catch {
        failedBundleCount++;
        failedEntryCount += bundle.entries.length;
        // 清理该失败捆绑组自身的暂存切片，杜绝半残缺成对条目入库
        for (const entry of bundle.entries) {
          await fs.promises.rm(path.join(bannersStagingRoot, entry.dirName), {
            recursive: true,
            force: true,
          });
        }
        return null;
      }
    },
    config.downloadConcurrency,
  );

  return {
    runStagingDir,
    stagedBundles: outcomes.filter(
      (item): item is StagedBundle => item !== null,
    ),
    stagedLogos,
    failedBundleCount,
    failedEntryCount,
  };
}
