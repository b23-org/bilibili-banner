import path from "node:path";
import { resolveBannerAssetDir } from "../shared/asset-path";
import { pathExists, writeJsonAtomic } from "../shared/files";
import { mergeRefsIntoEntries, readManifestFile } from "../shared/manifest";
import {
  ArchiveTransaction,
  type TransactionHooks,
} from "../shared/transaction";
import { withWriteLock } from "../shared/write-lock";
import { isEntryAlreadyCaptured, loadKnownAssetIndex } from "./dedup";
import { getRegionDisplayName } from "./regions";
import {
  type BannerRef,
  type GrabConfig,
  PublishError,
  type Reporter,
  type SnapshotBundle,
  type StagedBundle,
  type StagedEntry,
} from "./types";

export interface PublishBatchResult {
  readonly publishedCount: number;
  readonly lateSkippedCount: number;
}

function formatPublishDisplayName(staged: StagedEntry): string {
  const firstTid = staged.entry.tids[0] ?? 0;
  const regionName = getRegionDisplayName(firstTid);
  const isPreview = staged.entry.ref.name.includes("(预览)");
  const tag = isPreview ? `${regionName} (预览)` : regionName;
  return `[${tag}] ${staged.entry.dirName}`;
}

/**
 * 仅针对本次实际发布入库且携带非空 extensions 的快照，将原始快照保存至 `.cache/extensions/{BannerId}.json`
 */
function archivePublishedExtensionSnapshots(
  publishedBundles: readonly SnapshotBundle[],
  config: GrabConfig,
  report: Reporter,
): void {
  const bannerIds: string[] = [];
  const keys = new Set<string>();

  for (const bundle of publishedBundles) {
    const ext = bundle.snapshot.extensions;
    if (!ext || Object.keys(ext).length === 0) continue;

    for (const key of Object.keys(ext)) {
      keys.add(key);
    }
    bannerIds.push(bundle.primaryBannerId);

    const targetFile = path.join(
      config.paths.extensionsCacheDir,
      `${bundle.primaryBannerId}.json`,
    );
    writeJsonAtomic(targetFile, bundle.snapshot);
  }

  if (bannerIds.length > 0) {
    report({
      type: "extensions:detected",
      bannerIds,
      keys: [...keys].sort(),
    });
  }
}

/**
 * 在工作区统一写锁保护下：
 * 1. 自动恢复任何中断遗留事务
 * 2. 基于最新磁盘清单二次复核判重（剔除等待下载期间已被并发进程入库的条目）
 * 3. 单点原子提交切片目录、新增 Logo 与年度清单
 * 4. 归档新入库且含 extensions 字段的原始快照
 */
export function publishStagedBundles(
  date: string,
  stagedBundles: readonly StagedBundle[],
  stagedLogos: ReadonlyMap<string, string>,
  config: GrabConfig,
  force: boolean,
  report: Reporter,
  hooks?: TransactionHooks,
): PublishBatchResult {
  if (stagedBundles.length === 0) {
    return { publishedCount: 0, lateSkippedCount: 0 };
  }

  return withWriteLock(
    config.paths,
    () => {
      const latestKnownFiles = force
        ? new Set<string>()
        : loadKnownAssetIndex(config.paths);

      let lateSkippedCount = 0;
      const entriesToPublish: StagedEntry[] = [];
      const publishedBundles: SnapshotBundle[] = [];

      for (const stagedBundle of stagedBundles) {
        const remainingEntries = force
          ? [...stagedBundle.stagedEntries]
          : stagedBundle.stagedEntries.filter((item) => {
              const captured = isEntryAlreadyCaptured(
                item.entry,
                latestKnownFiles,
              );
              if (captured) lateSkippedCount++;
              return !captured;
            });

        if (remainingEntries.length > 0) {
          entriesToPublish.push(...remainingEntries);
          publishedBundles.push(stagedBundle.bundle);
        }
      }

      if (entriesToPublish.length === 0) {
        return { publishedCount: 0, lateSkippedCount };
      }

      const year = date.slice(0, 4);
      const manifestFileAbs = path.join(
        config.paths.manifestDir,
        `${year}.json`,
      );
      const existingEntries = pathExists(manifestFileAbs)
        ? readManifestFile(manifestFileAbs)
        : [];

      const refsToMerge: BannerRef[] = entriesToPublish.map(
        (item) => item.entry.ref,
      );
      const updatedEntries = mergeRefsIntoEntries(
        existingEntries,
        date,
        refsToMerge,
      );

      const tx = new ArchiveTransaction(config.paths);
      const stagedLogoKeys = new Set<string>();

      try {
        for (const staged of entriesToPublish) {
          const targetBannerDir = resolveBannerAssetDir(
            config.paths.assetsDir,
            staged.entry.dirName,
          );
          tx.stagePathFromExternal(staged.stagedDir, targetBannerDir);

          if (staged.entry.logo) {
            const { year: logoYear, resource } = staged.entry.logo;
            const logoKey = `logo/${logoYear}/${resource.fileName}`;
            if (!stagedLogoKeys.has(logoKey)) {
              const targetLogoAbs = path.join(
                config.paths.logoDir,
                logoYear,
                resource.fileName,
              );
              const stagedLogoAbs = stagedLogos.get(logoKey);
              if (stagedLogoAbs && (force || !pathExists(targetLogoAbs))) {
                tx.stagePathFromExternal(stagedLogoAbs, targetLogoAbs);
                stagedLogoKeys.add(logoKey);
              }
            }
          }
        }

        tx.stageJsonWrite(manifestFileAbs, updatedEntries);
      } catch (error) {
        tx.abortPrepared();
        throw new PublishError(
          manifestFileAbs,
          error instanceof Error ? error.message : String(error),
          { cause: error },
        );
      }

      try {
        for (const staged of entriesToPublish) {
          report({
            type: "publish:start",
            displayName: formatPublishDisplayName(staged),
          });
        }
        tx.commit(hooks);
      } catch (error) {
        throw new PublishError(
          manifestFileAbs,
          error instanceof Error ? error.message : String(error),
          { cause: error },
        );
      }

      for (const staged of entriesToPublish) {
        report({
          type: "publish:done",
          displayName: formatPublishDisplayName(staged),
        });
      }

      archivePublishedExtensionSnapshots(publishedBundles, config, report);

      return {
        publishedCount: entriesToPublish.length,
        lateSkippedCount,
      };
    },
    config.lockTimeoutMs,
  );
}
