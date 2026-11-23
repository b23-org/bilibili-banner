import {
  type AssetRefType,
  canonicalizeAssetSource,
  collectConfigSources,
  collectStructuredAssetRefs,
  getAssetPathViolation,
  scanAllPhysicalFiles,
} from "../core/assets";
import { inspectGlbExternalUris } from "../core/glb";
import type {
  ManifestContext,
  StepResult,
  ValidationIssue,
} from "../core/types";

const BANNER_SRC_PATTERN = /^(\d{4})-(\d{2})-\d{2}/;

const ALLOWED_EXTENSIONS: Record<AssetRefType, ReadonlySet<string>> = {
  image: new Set(["png", "jpg", "jpeg", "webp", "gif"]),
  video: new Set(["mp4", "webm"]),
  json: new Set(["json"]),
  audio: new Set(["mp3", "ogg", "wav", "m4a"]),
  model: new Set(["glb"]),
  font: new Set(["ttf", "otf", "woff", "woff2"]),
};

interface SourceOwner {
  manifestFile: string;
  refId: string;
  semanticKeys: string[];
}

interface StructuredOwner extends SourceOwner {
  type: AssetRefType;
  rawSrc: string;
  canonicalSrc: string;
  scope: "seasonal" | "extension";
  extensionKey?: string;
}

export function toPhysicalAssetPath(src: string): string {
  const match = src.match(BANNER_SRC_PATTERN);
  if (match) {
    const [, year, month] = match;
    return `${year}/${month}/${src}`;
  }
  if (/^(?:logo|extensions|404)\//.test(src)) {
    return src;
  }
  return src;
}

function getExtension(src: string): string {
  const name = src.slice(src.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function describeOwner(owner: SourceOwner): string {
  const semantic =
    owner.semanticKeys.length > 0 ? ` (${owner.semanticKeys.join(", ")})` : "";
  return `${owner.manifestFile}:${owner.refId}${semantic}`;
}

function validateGlbFiles(
  physicalFiles: Map<string, string>,
  structuredReferences: StructuredOwner[],
  issues: ValidationIssue[],
): void {
  const ownersByPublicPath = new Map<string, StructuredOwner[]>();
  for (const owner of structuredReferences) {
    if (owner.type !== "model") continue;
    const publicPath = `assets/${toPhysicalAssetPath(owner.canonicalSrc)}`;
    const owners = ownersByPublicPath.get(publicPath) ?? [];
    owners.push(owner);
    ownersByPublicPath.set(publicPath, owners);
  }

  const report = (
    kind: "glb-external-uri" | "invalid-glb",
    publicPath: string,
    message: string,
  ): void => {
    const owners = ownersByPublicPath.get(publicPath) ?? [];
    if (owners.length === 0) {
      issues.push({ kind, path: publicPath, message });
      return;
    }
    for (const owner of owners) {
      issues.push({
        kind,
        path: publicPath,
        manifestFile: owner.manifestFile,
        refId: owner.refId,
        message: `${message}; owner: ${describeOwner(owner)}`,
      });
    }
  };

  for (const [publicPath, absolutePath] of physicalFiles) {
    if (!publicPath.toLowerCase().endsWith(".glb")) continue;

    try {
      const externalUris = inspectGlbExternalUris(absolutePath);
      if (externalUris.length > 0) {
        report(
          "glb-external-uri",
          publicPath,
          `GLB 包含外部 URI: ${externalUris.join(", ")}`,
        );
      }
    } catch (error) {
      report(
        "invalid-glb",
        publicPath,
        `无法解析 GLB: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export function checkAssets(context: ManifestContext): StepResult {
  const startedAt = performance.now();
  const issues: ValidationIssue[] = [];
  const references = new Map<string, SourceOwner[]>();
  const structuredReferences: StructuredOwner[] = [];
  const referencedPublicPaths = new Set<string>();

  for (const { manifestFile, ref } of context.refs) {
    const structured = collectStructuredAssetRefs(ref.config);
    const semanticsBySource = new Map<string, string[]>();
    for (const asset of structured) {
      const keys = semanticsBySource.get(asset.rawSrc) ?? [];
      keys.push(asset.semanticKey);
      semanticsBySource.set(asset.rawSrc, keys);
      structuredReferences.push({
        manifestFile,
        refId: ref.id,
        semanticKeys: [asset.semanticKey],
        type: asset.type,
        rawSrc: asset.rawSrc,
        canonicalSrc: asset.canonicalSrc,
        scope: asset.scope,
        extensionKey: asset.extensionKey,
      });
    }

    for (const rawSrc of collectConfigSources(ref.config)) {
      const canonicalSrc = canonicalizeAssetSource(rawSrc);
      const owner: SourceOwner = {
        manifestFile,
        refId: ref.id,
        semanticKeys: semanticsBySource.get(rawSrc) ?? [],
      };
      const owners = references.get(canonicalSrc) ?? [];
      owners.push(owner);
      references.set(canonicalSrc, owners);
      referencedPublicPaths.add(`assets/${toPhysicalAssetPath(canonicalSrc)}`);

      const violation = getAssetPathViolation(rawSrc);
      if (violation) {
        issues.push({
          kind: "invalid-asset-path",
          path: rawSrc,
          manifestFile,
          refId: ref.id,
          message: `${violation}; owner: ${describeOwner(owner)}`,
        });
      }
    }
  }

  const typesBySource = new Map<string, Map<AssetRefType, StructuredOwner[]>>();
  for (const asset of structuredReferences) {
    const extension = getExtension(asset.canonicalSrc);
    if (!ALLOWED_EXTENSIONS[asset.type].has(extension)) {
      issues.push({
        kind: "asset-type-extension-mismatch",
        path: asset.rawSrc,
        manifestFile: asset.manifestFile,
        refId: asset.refId,
        message: `${asset.semanticKeys[0]} 声明为 ${asset.type}，但文件扩展名为 ${extension || "<none>"}`,
      });
    }

    if (
      asset.scope === "seasonal" &&
      !asset.canonicalSrc.startsWith(`${asset.refId}/`)
    ) {
      issues.push({
        kind: "seasonal-asset-owner-mismatch",
        path: asset.rawSrc,
        manifestFile: asset.manifestFile,
        refId: asset.refId,
        message: `${asset.semanticKeys[0]} 必须位于 ${asset.refId}/ 命名空间`,
      });
    }

    if (asset.scope === "extension" && asset.extensionKey) {
      const expectedPrefix = `extensions/${asset.extensionKey}/`;
      if (!asset.canonicalSrc.startsWith(expectedPrefix)) {
        issues.push({
          kind: "extension-asset-owner-mismatch",
          path: asset.rawSrc,
          manifestFile: asset.manifestFile,
          refId: asset.refId,
          message: `${asset.semanticKeys[0]} 必须位于 ${expectedPrefix} 命名空间`,
        });
      }
    }

    const typeOwners = typesBySource.get(asset.canonicalSrc) ?? new Map();
    const owners = typeOwners.get(asset.type) ?? [];
    owners.push(asset);
    typeOwners.set(asset.type, owners);
    typesBySource.set(asset.canonicalSrc, typeOwners);
  }

  for (const [src, typeOwners] of typesBySource) {
    if (typeOwners.size <= 1) continue;
    const owners = [...typeOwners.entries()].flatMap(([type, entries]) =>
      entries.map((entry) => `${type}: ${describeOwner(entry)}`),
    );
    const firstOwner = [...typeOwners.values()][0]?.[0];
    issues.push({
      kind: "asset-type-conflict",
      path: src,
      manifestFile: firstOwner?.manifestFile,
      refId: firstOwner?.refId,
      message: `同一资源路径声明了多种类型: ${owners.join("; ")}`,
    });
  }

  const physicalFiles = scanAllPhysicalFiles();

  for (const [src, owners] of [...references].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const physicalAssetPath = toPhysicalAssetPath(src);
    const publicPath = `assets/${physicalAssetPath}`;

    if (!physicalFiles.has(publicPath)) {
      for (const owner of owners) {
        issues.push({
          kind: "missing-asset",
          path: src,
          manifestFile: owner.manifestFile,
          refId: owner.refId,
          message: `Manifest 引用的资源文件不存在; owner: ${describeOwner(owner)}`,
        });
      }
    }

    const logoMatch = src.match(/^(?:assets\/)?logo\/(\d{4})\//);
    if (logoMatch) {
      const logoYear = logoMatch[1];
      for (const owner of owners) {
        const manifestYear = owner.manifestFile.replace(".json", "");
        if (logoYear !== manifestYear) {
          issues.push({
            kind: "logo-year-mismatch",
            path: src,
            manifestFile: owner.manifestFile,
            refId: owner.refId,
            message: `Banner 所属年份 (${manifestYear}) 与引用的 Logo 年份 (${logoYear}) 不一致`,
          });
        }
      }
    }
  }

  for (const path of [...physicalFiles.keys()].sort()) {
    if (!referencedPublicPaths.has(path)) {
      issues.push({
        kind: "extra-asset",
        path,
        message: "资源文件未被任何 manifest src 引用",
      });
    }
  }

  validateGlbFiles(physicalFiles, structuredReferences, issues);

  return {
    name: "资源文件校验",
    checked: references.size + structuredReferences.length + physicalFiles.size,
    issues,
    durationMs: performance.now() - startedAt,
  };
}
