import fs from "node:fs";
import { resolveWorkspacePaths } from "../shared/paths";
import {
  DEFAULT_WRITE_LOCK_TIMEOUT_MS,
  withWriteLock,
} from "../shared/write-lock";
import {
  filterNewBundle,
  loadKnownAssetIndex,
  mergeIdenticalSnapshots,
} from "./dedup";
import { downloadBundlesToStaging } from "./download";
import { fetchAllSnapshots } from "./fetch";
import { publishStagedBundles } from "./publish";
import { createTerminalReporter } from "./reporter";
import { convertSnapshotToBundle, getShanghaiDateAndHour } from "./transform";
import type {
  GrabConfig,
  GrabConfigOverrides,
  GrabOptions,
  GrabResult,
} from "./types";

export const DEFAULT_GRAB_SETTINGS = {
  FETCH_TIMEOUT_MS: 5000,
  DOWNLOAD_TIMEOUT_MS: 10000,
  DOWNLOAD_CONCURRENCY: 5,
  USER_AGENT:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
} as const;

export function buildGrabConfig(overrides?: GrabConfigOverrides): GrabConfig {
  const paths = overrides?.paths ?? resolveWorkspacePaths(overrides);
  return {
    paths,
    fetchTimeoutMs:
      overrides?.fetchTimeoutMs ?? DEFAULT_GRAB_SETTINGS.FETCH_TIMEOUT_MS,
    downloadTimeoutMs:
      overrides?.downloadTimeoutMs ?? DEFAULT_GRAB_SETTINGS.DOWNLOAD_TIMEOUT_MS,
    downloadConcurrency:
      overrides?.downloadConcurrency ??
      DEFAULT_GRAB_SETTINGS.DOWNLOAD_CONCURRENCY,
    lockTimeoutMs: overrides?.lockTimeoutMs ?? DEFAULT_WRITE_LOCK_TIMEOUT_MS,
    userAgent: overrides?.userAgent ?? DEFAULT_GRAB_SETTINGS.USER_AGENT,
  };
}

function createEmptyGrabResult(skipped = 0): GrabResult {
  return {
    fetchedCount: 0,
    newCount: 0,
    downloadedCount: 0,
    publishedCount: 0,
    skippedCount: skipped,
    failedCount: 0,
  };
}

/**
 * 执行完整的 Banner 自动化抓取与事务入库流水线
 */
export async function executeGrabPipeline(
  options: GrabOptions,
): Promise<GrabResult> {
  const config = buildGrabConfig(options.config);
  const report = options.report ?? createTerminalReporter();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const { date, hour } = getShanghaiDateAndHour(options.now);

  // 1. 构建索引前先短暂持写锁自动恢复上次可能中断的事务，确保去重基线干净一致
  withWriteLock(config.paths, () => {}, config.lockTimeoutMs);
  const assetIndex = options.force
    ? new Set<string>()
    : loadKnownAssetIndex(config.paths);

  // 2. 串行请求所有目标分区的 Banner 快照
  const rawSnapshots = await fetchAllSnapshots(
    options.tids,
    config,
    report,
    fetchImpl,
  );
  if (rawSnapshots.length === 0) {
    const emptyResult = createEmptyGrabResult();
    report({ type: "pipeline:summary", result: emptyResult });
    return emptyResult;
  }

  // 3. 跨分区同款 Banner 合并 tids
  const uniqueSnapshots = mergeIdenticalSnapshots(rawSnapshots);

  // 4. 派生同源捆绑条目组（preview + official_2021）
  const allBundles = uniqueSnapshots.map((snapshot) =>
    convertSnapshotToBundle(snapshot, date, hour),
  );
  const totalDerivedEntries = allBundles.reduce(
    (sum, bundle) => sum + bundle.entries.length,
    0,
  );

  // 5. 锁外预筛尚未捕获的新条目
  const bundlesToDownload = allBundles
    .map((bundle) => filterNewBundle(bundle, assetIndex, options.force))
    .filter((bundle): bundle is NonNullable<typeof bundle> => bundle !== null);

  const candidateEntryCount = bundlesToDownload.reduce(
    (sum, bundle) => sum + bundle.entries.length,
    0,
  );
  const initialSkippedCount = totalDerivedEntries - candidateEntryCount;

  if (bundlesToDownload.length === 0) {
    const skippedResult: GrabResult = {
      fetchedCount: uniqueSnapshots.length,
      newCount: 0,
      downloadedCount: 0,
      publishedCount: 0,
      skippedCount: initialSkippedCount,
      failedCount: 0,
    };
    report({ type: "pipeline:summary", result: skippedResult });
    return skippedResult;
  }

  // 6. 独立临时目录并发下载资源与关联 Logo（按快照捆绑单元隔离失败）
  const downloadBatch = await downloadBundlesToStaging(
    bundlesToDownload,
    config,
    options.force,
    report,
    fetchImpl,
  );

  try {
    const downloadedEntryCount = downloadBatch.stagedBundles.reduce(
      (sum, item) => sum + item.stagedEntries.length,
      0,
    );

    let publishedCount = 0;
    let lateSkippedCount = 0;

    if (downloadBatch.stagedBundles.length > 0) {
      report({ type: "pipeline:stage-separator" });
      // 7. 持写锁复核判重并原子提交切片、Logo 与年度清单，同时留存含 extensions 的新快照
      const published = publishStagedBundles(
        date,
        downloadBatch.stagedBundles,
        downloadBatch.stagedLogos,
        config,
        options.force,
        report,
        options.transactionHooks,
      );
      publishedCount = published.publishedCount;
      lateSkippedCount = published.lateSkippedCount;
    }

    const finalResult: GrabResult = {
      fetchedCount: uniqueSnapshots.length,
      newCount: candidateEntryCount - lateSkippedCount,
      downloadedCount: downloadedEntryCount,
      publishedCount,
      skippedCount: initialSkippedCount + lateSkippedCount,
      failedCount: downloadBatch.failedEntryCount,
    };

    report({ type: "pipeline:summary", result: finalResult });
    return finalResult;
  } finally {
    await fs.promises.rm(downloadBatch.runStagingDir, {
      recursive: true,
      force: true,
    });
  }
}
