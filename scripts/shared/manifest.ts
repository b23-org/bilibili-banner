import fs from "node:fs";
import path from "node:path";
import type { BannerConfig, BannerEntry, BannerRef } from "../../src/types";
import {
  ASSET_REF_TYPES,
  type AssetRefType,
  canonicalizeAssetSource,
  toLocalAssetPath,
  toRemoteAssetKey,
} from "./asset-path";

export interface BannerPathInfo {
  readonly hour: number;
  readonly tid: number;
  readonly isPreview: boolean;
}

export interface ManifestFileRecord {
  readonly file: string;
  readonly year: string;
  readonly filePath: string;
  readonly entries: BannerEntry[];
}

export interface StructuredAssetReference {
  readonly semanticKey: string;
  readonly type: AssetRefType;
  readonly rawSrc: string;
  readonly canonicalSrc: string;
  readonly scope: "seasonal" | "extension";
  readonly extensionKey?: string;
}

export interface AssetReferenceOwner {
  readonly manifestFile: string;
  readonly entryDate: string;
  readonly refId: string;
  readonly semanticKeys: readonly string[];
}

export interface CollectedAssetRef {
  readonly canonicalSrc: string;
  readonly localAssetPath: string;
  readonly remoteKey: string;
  readonly owners: readonly AssetReferenceOwner[];
}

/**
 * 从 ref.id 中解析小时、主分区及是否为预览的元数据
 */
export function extractBannerPathInfo(id: string): BannerPathInfo {
  const match = id.match(/-h(\d+)-t(\d+)(?:-(preview))?/);
  if (!match) {
    return { hour: 0, tid: 0, isPreview: false };
  }
  return {
    hour: Number.parseInt(match[1]!, 10),
    tid: Number.parseInt(match[2]!, 10),
    isPreview: Boolean(match[3]),
  };
}

/**
 * 对同一 BannerEntry 下的 refs 数组严格排序：
 * 1. 预览版本（`-preview`）强制排在索引 0
 * 2. 主分区 tid 升序
 * 3. 抓取小时 hour 升序
 */
export function sortBannerRefs(refs: readonly BannerRef[]): BannerRef[] {
  return [...refs].sort((a, b) => {
    const aInfo = extractBannerPathInfo(a.id);
    const bInfo = extractBannerPathInfo(b.id);

    if (aInfo.isPreview !== bInfo.isPreview) {
      return aInfo.isPreview ? -1 : 1;
    }
    if (aInfo.tid !== bInfo.tid) return aInfo.tid - bInfo.tid;
    if (aInfo.hour !== bInfo.hour) return aInfo.hour - bInfo.hour;
    return 0;
  });
}

/**
 * 对年度清单中的所有 BannerEntry 排序：先按日期升序，再按首个 ref 的 tid 与 hour 升序
 */
export function compareBannerEntries(a: BannerEntry, b: BannerEntry): number {
  if (a.date !== b.date) {
    return a.date.localeCompare(b.date);
  }
  const aRef = a.refs?.[0];
  const bRef = b.refs?.[0];
  if (!aRef || !bRef) return 0;

  const aInfo = extractBannerPathInfo(aRef.id);
  const bInfo = extractBannerPathInfo(bRef.id);
  if (aInfo.tid !== bInfo.tid) return aInfo.tid - bInfo.tid;
  if (aInfo.hour !== bInfo.hour) return aInfo.hour - bInfo.hour;
  return aRef.id.localeCompare(bRef.id);
}

/**
 * 纯函数：将新发布的 refs 合并至既有年度条目列表并完成规范排序
 */
export function mergeRefsIntoEntries(
  existingEntries: readonly BannerEntry[],
  date: string,
  newRefs: readonly BannerRef[],
): BannerEntry[] {
  const entries: BannerEntry[] = existingEntries.map((item) => ({
    ...item,
    refs: [...(item.refs || [])],
  }));

  for (const ref of newRefs) {
    const isPreview = ref.id.endsWith("-preview");
    const pairedId = isPreview
      ? ref.id.slice(0, -"-preview".length)
      : `${ref.id}-preview`;

    const targetIndex = entries.findIndex(
      (entry) =>
        entry.date === date &&
        (entry.refs || []).some((r) => r.id === ref.id || r.id === pairedId),
    );

    if (targetIndex !== -1) {
      const targetEntry = entries[targetIndex]!;
      const refs = targetEntry.refs || [];
      const existingRefIndex = refs.findIndex((r) => r.id === ref.id);

      if (existingRefIndex !== -1) {
        refs[existingRefIndex] = ref;
      } else {
        refs.push(ref);
      }
      targetEntry.refs = sortBannerRefs(refs);
    } else {
      entries.push({
        date,
        refs: sortBannerRefs([ref]),
      });
    }
  }

  entries.sort(compareBannerEntries);
  return entries;
}

/**
 * 列出指定清单目录下按文件名升序排列的 `.json` 文件名
 */
export function listManifestFiles(manifestDir: string): string[] {
  if (!fs.existsSync(manifestDir)) return [];
  return fs
    .readdirSync(manifestDir)
    .filter((file) => file.endsWith(".json"))
    .sort();
}

/**
 * 严格读取并解析单个年度清单文件；JSON 损坏或顶层非数组一律抛出致命错误
 */
export function readManifestFile(filePath: string): BannerEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new Error(
      `读取或解析 Manifest 失败 (${filePath}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  if (!Array.isArray(parsed)) {
    throw new Error(`Manifest 顶层结构必须是数组: ${filePath}`);
  }

  return parsed as BannerEntry[];
}

/**
 * 严格读取工作区下的全部年度清单；任何单个清单损坏均立即抛错中止
 */
export function readAllManifests(manifestDir: string): ManifestFileRecord[] {
  return listManifestFiles(manifestDir).map((file) => {
    const filePath = path.join(manifestDir, file);
    return {
      file,
      year: file.replace(/\.json$/, ""),
      filePath,
      entries: readManifestFile(filePath),
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isAssetRefType(value: unknown): value is AssetRefType {
  return (
    typeof value === "string" &&
    (ASSET_REF_TYPES as readonly string[]).includes(value)
  );
}

/**
 * 递归提取单个 BannerConfig 中所有 `src` 字段原始字符串
 */
export function collectConfigSources(config: BannerConfig): string[] {
  const sources = new Set<string>();

  function visit(value: unknown): void {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== "object") return;

    for (const [key, child] of Object.entries(value)) {
      if (key === "src" && typeof child === "string") {
        sources.add(child);
      } else {
        visit(child);
      }
    }
  }

  visit(config);
  return [...sources].sort();
}

function collectAssetRecord(
  value: unknown,
  prefix: string,
  scope: StructuredAssetReference["scope"],
  extensionKey?: string,
): StructuredAssetReference[] {
  if (!isRecord(value)) return [];

  const references: StructuredAssetReference[] = [];
  for (const [semanticKey, descriptor] of Object.entries(value)) {
    if (!isRecord(descriptor)) continue;
    if (
      !isAssetRefType(descriptor.type) ||
      typeof descriptor.src !== "string"
    ) {
      continue;
    }
    references.push({
      semanticKey: `${prefix}.${semanticKey}`,
      type: descriptor.type,
      rawSrc: descriptor.src,
      canonicalSrc: canonicalizeAssetSource(descriptor.src),
      scope,
      extensionKey,
    });
  }
  return references;
}

/**
 * 提取季节性渲染器与扩展插件中的结构化 AssetRef 声明
 */
export function collectStructuredAssetRefs(
  config: BannerConfig,
): StructuredAssetReference[] {
  const value = config as unknown as Record<string, unknown>;
  const references: StructuredAssetReference[] = [];

  if (
    value.type === "spring_2022" ||
    value.type === "summer_2022" ||
    value.type === "autumn_2022"
  ) {
    references.push(...collectAssetRecord(value.assets, "assets", "seasonal"));
  }

  if (isRecord(value.extensions)) {
    for (const [extensionKey, extensionConfig] of Object.entries(
      value.extensions,
    )) {
      if (!isRecord(extensionConfig)) continue;
      references.push(
        ...collectAssetRecord(
          extensionConfig.assets,
          `extensions.${extensionKey}.assets`,
          "extension",
          extensionKey,
        ),
      );
    }
  }

  return references;
}

/**
 * 【R2 同步扩展点】遍历全量年度清单，汇总所有被引用的规范化资源路径、本地路径与远端对象 Key
 */
export function collectAllAssetRefs(manifestDir: string): CollectedAssetRef[] {
  const manifests = readAllManifests(manifestDir);
  const ownersByCanonical = new Map<string, AssetReferenceOwner[]>();

  for (const { file, entries } of manifests) {
    for (const entry of entries) {
      for (const ref of entry.refs ?? []) {
        if (!ref.config) continue;

        const structured = collectStructuredAssetRefs(ref.config);
        const semanticsByRaw = new Map<string, string[]>();
        for (const item of structured) {
          const list = semanticsByRaw.get(item.rawSrc) ?? [];
          list.push(item.semanticKey);
          semanticsByRaw.set(item.rawSrc, list);
        }

        for (const rawSrc of collectConfigSources(ref.config)) {
          const canonicalSrc = canonicalizeAssetSource(rawSrc);
          const owners = ownersByCanonical.get(canonicalSrc) ?? [];
          owners.push({
            manifestFile: file,
            entryDate: entry.date,
            refId: ref.id,
            semanticKeys: semanticsByRaw.get(rawSrc) ?? [],
          });
          ownersByCanonical.set(canonicalSrc, owners);
        }
      }
    }
  }

  return [...ownersByCanonical.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([canonicalSrc, owners]) => ({
      canonicalSrc,
      localAssetPath: toLocalAssetPath(canonicalSrc),
      remoteKey: toRemoteAssetKey(canonicalSrc),
      owners,
    }));
}
