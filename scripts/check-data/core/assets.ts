import { existsSync, readdirSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import type { AssetRef, BannerConfig } from "../../../src/types";
import { ASSETS_ROOT, PUBLIC_ROOT } from "./paths";

export const ASSET_REF_TYPES = [
  "image",
  "video",
  "json",
  "audio",
  "model",
  "font",
] as const satisfies readonly AssetRef["type"][];

export type AssetRefType = AssetRef["type"];

export interface StructuredAssetReference {
  semanticKey: string;
  type: AssetRefType;
  rawSrc: string;
  canonicalSrc: string;
  scope: "seasonal" | "extension";
  extensionKey?: string;
}

export interface BannerDirectory {
  relativePath: string;
  absolutePath: string;
}

export function collectConfigSources(config: BannerConfig): string[] {
  const sources = new Set<string>();

  function visit(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(visit);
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
 * 生成用于冲突检测的稳定资源键。非法路径仍会由校验器单独报错；这里不解析
 * `..`，避免把越界路径伪装成合法路径。
 */
export function canonicalizeAssetSource(src: string): string {
  return src
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== ".")
    .join("/");
}

export function getAssetPathViolation(src: string): string | null {
  if (src.length === 0) return "资源路径不能为空";
  if (src.trim() !== src) return "资源路径禁止包含首尾空白";
  if (
    Array.from(src).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x1f || code === 0x7f;
    })
  ) {
    return "资源路径禁止包含控制字符";
  }
  if (src.startsWith("/")) return "资源路径禁止使用前导斜杠";
  if (src.includes("\\")) return "资源路径禁止使用反斜杠";
  if (src.includes("?") || src.includes("#")) {
    return "资源路径禁止包含 query 或 hash";
  }
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src)) {
    return "资源路径必须是项目资源根目录下的相对路径";
  }

  const segments = src.split("/");
  if (segments.some((segment) => segment === "..")) {
    return "资源路径禁止包含 .. 路径段";
  }
  if (segments.some((segment) => segment === "." || segment.length === 0)) {
    return "资源路径必须是规范相对路径";
  }
  if (canonicalizeAssetSource(src) !== src) {
    return "资源路径必须使用规范形式";
  }
  return null;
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

export function scanBannerDirectories(): BannerDirectory[] {
  if (!existsSync(ASSETS_ROOT)) return [];

  const directories: BannerDirectory[] = [];

  for (const year of readdirSync(ASSETS_ROOT).sort()) {
    if (!/^\d{4}$/.test(year)) continue;
    const yearPath = resolve(ASSETS_ROOT, year);
    if (!statSync(yearPath).isDirectory()) continue;

    for (const month of readdirSync(yearPath).sort()) {
      if (!/^\d{2}$/.test(month)) continue;
      const monthPath = resolve(yearPath, month);
      if (!statSync(monthPath).isDirectory()) continue;

      for (const bannerId of readdirSync(monthPath).sort()) {
        const absolutePath = resolve(monthPath, bannerId);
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
  directories: BannerDirectory[],
): Map<string, string> {
  const files = new Map<string, string>();

  function walk(directory: string): void {
    for (const name of readdirSync(directory).sort()) {
      const absolutePath = resolve(directory, name);
      const stat = statSync(absolutePath);
      if (stat.isDirectory()) {
        walk(absolutePath);
      } else if (name !== ".DS_Store") {
        const publicPath = relative(PUBLIC_ROOT, absolutePath)
          .split(sep)
          .join("/");
        files.set(publicPath, absolutePath);
      }
    }
  }

  directories.forEach(({ absolutePath }) => {
    walk(absolutePath);
  });
  return files;
}

export const LOGO_ROOT = resolve(ASSETS_ROOT, "logo");
export const EXTENSIONS_ROOT = resolve(ASSETS_ROOT, "extensions");

export function scanLogoFiles(): Map<string, string> {
  const files = new Map<string, string>();
  if (!existsSync(LOGO_ROOT) || !statSync(LOGO_ROOT).isDirectory()) {
    return files;
  }

  for (const year of readdirSync(LOGO_ROOT).sort()) {
    if (!/^\d{4}$/.test(year)) continue;
    const yearPath = resolve(LOGO_ROOT, year);
    if (!statSync(yearPath).isDirectory()) continue;

    for (const name of readdirSync(yearPath).sort()) {
      if (name === ".DS_Store") continue;
      const absolutePath = resolve(yearPath, name);
      const stat = statSync(absolutePath);
      if (stat.isFile()) {
        const publicPath = relative(PUBLIC_ROOT, absolutePath)
          .split(sep)
          .join("/");
        files.set(publicPath, absolutePath);
      }
    }
  }

  return files;
}

export function scanExtensionFiles(): Map<string, string> {
  const files = new Map<string, string>();
  if (
    !existsSync(EXTENSIONS_ROOT) ||
    !statSync(EXTENSIONS_ROOT).isDirectory()
  ) {
    return files;
  }

  function walk(directory: string): void {
    for (const name of readdirSync(directory).sort()) {
      const absolutePath = resolve(directory, name);
      const stat = statSync(absolutePath);
      if (stat.isDirectory()) {
        walk(absolutePath);
      } else if (name !== ".DS_Store") {
        const publicPath = relative(PUBLIC_ROOT, absolutePath)
          .split(sep)
          .join("/");
        files.set(publicPath, absolutePath);
      }
    }
  }

  walk(EXTENSIONS_ROOT);
  return files;
}

export function scanAllPhysicalFiles(): Map<string, string> {
  const bannerFiles = scanBannerFiles(scanBannerDirectories());
  const logoFiles = scanLogoFiles();
  const extensionFiles = scanExtensionFiles();
  return new Map([...bannerFiles, ...logoFiles, ...extensionFiles]);
}
