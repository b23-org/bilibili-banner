import path from "node:path";
import { loadLogoRules } from "../shared/logo-rules";
import { collectConfigSources, readAllManifests } from "../shared/manifest";
import { resolveWorkspacePaths, type WorkspacePaths } from "../shared/paths";
import { resolveCdnResource } from "./resource";
import type {
  BannerSnapshot,
  GrabConfig,
  GrabEntry,
  SnapshotBundle,
} from "./types";

/**
 * 提取快照中所有涉及的纯文件名列表（统一剥离 CDN 后缀）
 */
export function extractSnapshotFileNames(snapshot: BannerSnapshot): string[] {
  const fileNames: string[] = [];

  const addIfPresent = (rawUrl?: string) => {
    const resolved = resolveCdnResource(rawUrl);
    if (resolved) {
      fileNames.push(resolved.fileName);
    }
  };

  addIfPresent(snapshot.preview);
  addIfPresent(snapshot.logo);

  for (const layer of snapshot.layers) {
    for (const res of layer.resources ?? []) {
      addIfPresent(res.src);
    }
  }

  return fileNames;
}

/**
 * 计算快照资源集合指纹（文件名去重升序后拼接）
 */
export function computeSnapshotFingerprint(snapshot: BannerSnapshot): string {
  const names = extractSnapshotFileNames(snapshot);
  if (names.length === 0) return "";
  return Array.from(new Set(names)).sort().join("|");
}

/**
 * 合并同轮抓取中跨分区的同款 Banner 快照（合并并升序排列 tids）
 */
export function mergeIdenticalSnapshots(
  snapshots: readonly BannerSnapshot[],
): BannerSnapshot[] {
  const fingerprintToIndex = new Map<string, number>();
  const mergedSnapshots: BannerSnapshot[] = [];

  for (const snapshot of snapshots) {
    const fingerprint = computeSnapshotFingerprint(snapshot);
    if (!fingerprint) continue;

    const existingIndex = fingerprintToIndex.get(fingerprint);
    if (existingIndex === undefined) {
      fingerprintToIndex.set(fingerprint, mergedSnapshots.length);
      mergedSnapshots.push({
        ...snapshot,
        tids: [...snapshot.tids].sort((a, b) => a - b),
      });
    } else {
      const existing = mergedSnapshots[existingIndex]!;
      const mergedTids = Array.from(
        new Set([...existing.tids, ...snapshot.tids]),
      ).sort((a, b) => a - b);

      mergedSnapshots[existingIndex] = {
        ...existing,
        tids: mergedTids,
      };
    }
  }

  return mergedSnapshots;
}

/**
 * 判断单个条目是否已被本地归档库捕获
 * 规则：条目全部切图与原始 Logo 文件名均命中已知集合才视为已捕获；任一文件未见过即作为新条目入库
 */
export function isEntryAlreadyCaptured(
  entry: GrabEntry,
  existingFileNames: ReadonlySet<string>,
): boolean {
  if (entry.resources.length === 0) {
    return false;
  }

  const fileNames = entry.resources.map((r) => r.fileName);
  if (entry.logo?.resource.fileName) {
    fileNames.push(entry.logo.resource.fileName);
  }

  return fileNames.every(
    (name) => Boolean(name) && existingFileNames.has(name),
  );
}

/**
 * 过滤单个 SnapshotBundle 中尚未入库的新条目；若全部已入库则返回 null
 */
export function filterNewBundle(
  bundle: SnapshotBundle,
  existingFileNames: ReadonlySet<string>,
  force = false,
): SnapshotBundle | null {
  if (force) {
    return bundle.entries.length > 0 ? bundle : null;
  }

  const remaining = bundle.entries.filter(
    (entry) => !isEntryAlreadyCaptured(entry, existingFileNames),
  );
  if (remaining.length === 0) return null;

  return {
    ...bundle,
    entries: remaining,
  };
}

/**
 * 严格遍历全量年度清单与 `logo-rules.json.variants` 构建纯内存已知切图文件名集合
 * 任一清单或规则文件损坏均立即抛出致命错误，杜绝带着残缺索引误判重
 */
export function loadKnownAssetIndex(
  pathsOrConfig: WorkspacePaths | GrabConfig = resolveWorkspacePaths(),
): Set<string> {
  const paths = "paths" in pathsOrConfig ? pathsOrConfig.paths : pathsOrConfig;
  const knownFileNames = new Set<string>();

  for (const { entries } of readAllManifests(paths.manifestDir)) {
    for (const entry of entries) {
      for (const ref of entry.refs ?? []) {
        if (!ref.config) continue;
        for (const src of collectConfigSources(ref.config)) {
          const name = path.posix.basename(src);
          if (name) knownFileNames.add(name);
        }
      }
    }
  }

  const rules = loadLogoRules(paths.logoRulesFile);
  for (const variant of rules.variants) {
    const name = path.posix.basename(variant);
    if (name) knownFileNames.add(name);
  }

  return knownFileNames;
}
