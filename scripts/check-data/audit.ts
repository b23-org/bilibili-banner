import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  canonicalizeAssetSource,
  toLocalAssetPath,
  toPublicAssetPath,
} from "../shared/asset-path";
import {
  collectConfigSources,
  collectStructuredAssetRefs,
} from "../shared/manifest";
import { resolveWorkspacePaths, type WorkspacePaths } from "../shared/paths";
import { inspectGlbExternalUris } from "./glb";
import type { ManifestContext, StepResult, ValidationIssue } from "./types";

const ID_PATTERN = /^(\d{4})-(\d{2})-\d{2}/;

export interface BannerDirectory {
  readonly relativePath: string;
  readonly absolutePath: string;
}

interface SourceOwner {
  readonly manifestFile: string;
  readonly refId: string;
  readonly semanticKeys: readonly string[];
}

function describeOwner(owner: SourceOwner): string {
  const semantic =
    owner.semanticKeys.length > 0 ? ` (${owner.semanticKeys.join(", ")})` : "";
  return `${owner.manifestFile}:${owner.refId}${semantic}`;
}

export function scanBannerDirectories(
  paths: WorkspacePaths = resolveWorkspacePaths(),
): BannerDirectory[] {
  if (!existsSync(paths.assetsDir)) return [];

  const directories: BannerDirectory[] = [];
  for (const year of readdirSync(paths.assetsDir).sort()) {
    if (!/^\d{4}$/.test(year)) continue;
    const yearPath = path.resolve(paths.assetsDir, year);
    if (!statSync(yearPath).isDirectory()) continue;

    for (const month of readdirSync(yearPath).sort()) {
      if (!/^\d{2}$/.test(month)) continue;
      const monthPath = path.resolve(yearPath, month);
      if (!statSync(monthPath).isDirectory()) continue;

      for (const bannerId of readdirSync(monthPath).sort()) {
        const absolutePath = path.resolve(monthPath, bannerId);
        if (!statSync(absolutePath).isDirectory()) continue;
        directories.push({
          relativePath: `${year}/${month}/${bannerId}`,
          absolutePath,
        });
      }
    }
  }

  return directories;
}

export function scanBannerFiles(
  directories: readonly BannerDirectory[],
  paths: WorkspacePaths = resolveWorkspacePaths(),
): Map<string, string> {
  const files = new Map<string, string>();

  function walk(directory: string): void {
    for (const name of readdirSync(directory).sort()) {
      const absolutePath = path.resolve(directory, name);
      const stat = statSync(absolutePath);
      if (stat.isDirectory()) {
        walk(absolutePath);
      } else if (name !== ".DS_Store") {
        const publicPath = path
          .relative(paths.publicDir, absolutePath)
          .split(path.sep)
          .join("/");
        files.set(publicPath, absolutePath);
      }
    }
  }

  for (const { absolutePath } of directories) {
    walk(absolutePath);
  }
  return files;
}

export function scanLogoFiles(
  paths: WorkspacePaths = resolveWorkspacePaths(),
): Map<string, string> {
  const files = new Map<string, string>();
  if (!existsSync(paths.logoDir) || !statSync(paths.logoDir).isDirectory()) {
    return files;
  }

  for (const year of readdirSync(paths.logoDir).sort()) {
    if (!/^\d{4}$/.test(year)) continue;
    const yearPath = path.resolve(paths.logoDir, year);
    if (!statSync(yearPath).isDirectory()) continue;

    for (const name of readdirSync(yearPath).sort()) {
      if (name === ".DS_Store") continue;
      const absolutePath = path.resolve(yearPath, name);
      if (statSync(absolutePath).isFile()) {
        const publicPath = path
          .relative(paths.publicDir, absolutePath)
          .split(path.sep)
          .join("/");
        files.set(publicPath, absolutePath);
      }
    }
  }

  return files;
}

export function scanExtensionFiles(
  paths: WorkspacePaths = resolveWorkspacePaths(),
): Map<string, string> {
  const files = new Map<string, string>();
  if (
    !existsSync(paths.extensionsAssetDir) ||
    !statSync(paths.extensionsAssetDir).isDirectory()
  ) {
    return files;
  }

  function walk(directory: string): void {
    for (const name of readdirSync(directory).sort()) {
      const absolutePath = path.resolve(directory, name);
      const stat = statSync(absolutePath);
      if (stat.isDirectory()) {
        walk(absolutePath);
      } else if (name !== ".DS_Store") {
        const publicPath = path
          .relative(paths.publicDir, absolutePath)
          .split(path.sep)
          .join("/");
        files.set(publicPath, absolutePath);
      }
    }
  }

  walk(paths.extensionsAssetDir);
  return files;
}

export function scanAllPhysicalFiles(
  paths: WorkspacePaths = resolveWorkspacePaths(),
): Map<string, string> {
  const bannerFiles = scanBannerFiles(scanBannerDirectories(paths), paths);
  const logoFiles = scanLogoFiles(paths);
  const extensionFiles = scanExtensionFiles(paths);
  return new Map([...bannerFiles, ...logoFiles, ...extensionFiles]);
}

/**
 * 校验本地磁盘资源文件与清单引用双向一致，并检查 GLB 无外部 URI
 */
export function auditPhysicalAssets(
  context: ManifestContext,
  paths: WorkspacePaths,
): StepResult {
  const startedAt = performance.now();
  const issues: ValidationIssue[] = [];
  const references = new Map<string, SourceOwner[]>();
  const modelOwnersByPublicPath = new Map<string, SourceOwner[]>();
  const referencedPublicPaths = new Set<string>();

  for (const { manifestFile, ref } of context.refs) {
    const structured = collectStructuredAssetRefs(ref.config);
    const semanticsBySource = new Map<string, string[]>();
    for (const asset of structured) {
      const keys = semanticsBySource.get(asset.rawSrc) ?? [];
      keys.push(asset.semanticKey);
      semanticsBySource.set(asset.rawSrc, keys);

      if (asset.type === "model") {
        const publicPath = toPublicAssetPath(asset.canonicalSrc);
        const owners = modelOwnersByPublicPath.get(publicPath) ?? [];
        owners.push({
          manifestFile,
          refId: ref.id,
          semanticKeys: [asset.semanticKey],
        });
        modelOwnersByPublicPath.set(publicPath, owners);
      }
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
      referencedPublicPaths.add(`assets/${toLocalAssetPath(canonicalSrc)}`);
    }
  }

  const physicalFiles = scanAllPhysicalFiles(paths);

  for (const [src, owners] of [...references].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const publicPath = toPublicAssetPath(src);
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
  }

  for (const publicPath of [...physicalFiles.keys()].sort()) {
    if (!referencedPublicPaths.has(publicPath)) {
      issues.push({
        kind: "extra-asset",
        path: publicPath,
        message: "资源文件未被任何 manifest src 引用",
      });
    }
  }

  for (const [publicPath, absolutePath] of physicalFiles) {
    if (!publicPath.toLowerCase().endsWith(".glb")) continue;

    const reportGlbIssue = (
      kind: "glb-external-uri" | "invalid-glb",
      message: string,
    ) => {
      const owners = modelOwnersByPublicPath.get(publicPath) ?? [];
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

    try {
      const externalUris = inspectGlbExternalUris(absolutePath);
      if (externalUris.length > 0) {
        reportGlbIssue(
          "glb-external-uri",
          `GLB 包含外部 URI: ${externalUris.join(", ")}`,
        );
      }
    } catch (error) {
      reportGlbIssue(
        "invalid-glb",
        `无法解析 GLB: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    name: "资源文件校验",
    checked: references.size + physicalFiles.size,
    issues,
    durationMs: performance.now() - startedAt,
  };
}

/**
 * 校验 Manifest 中的 Banner ID 与 `public/assets/{YYYY}/{MM}/{bannerId}` 物理目录双向对齐
 */
export function auditManifestDirectories(
  context: ManifestContext,
  paths: WorkspacePaths,
): StepResult {
  const startedAt = performance.now();
  const issues: ValidationIssue[] = [];
  const configured = new Map<string, { manifestFile: string; refId: string }>();

  for (const { manifestFile, ref } of context.refs) {
    const idMatch = ref.id.match(ID_PATTERN);
    if (!idMatch) continue;

    const [, year, month] = idMatch;
    configured.set(`${year}/${month}/${ref.id}`, {
      manifestFile,
      refId: ref.id,
    });
  }

  const physical = new Set(
    scanBannerDirectories(paths).map(({ relativePath }) => relativePath),
  );

  for (const [relDir, owner] of [...configured].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (!physical.has(relDir)) {
      issues.push({
        kind: "missing-asset-directory",
        path: `public/assets/${relDir}`,
        manifestFile: owner.manifestFile,
        refId: owner.refId,
        message: "Manifest 配置对应的资源目录不存在",
      });
    }
  }

  for (const relDir of [...physical].sort()) {
    if (!configured.has(relDir)) {
      issues.push({
        kind: "missing-manifest-config",
        path: `public/assets/${relDir}`,
        message: "资源目录没有对应的 manifest 配置",
      });
    }
  }

  return {
    name: "Manifest 目录映射校验",
    checked: configured.size + physical.size,
    issues,
    durationMs: performance.now() - startedAt,
  };
}
