import path from "node:path";
import type { ResolvedResource } from "./types";

/**
 * 剥离 B 站 CDN 图像处理参数后缀（如 `@560w_240h.webp`），获取原图链接
 */
export function stripCdnSuffix(url: string): string {
  if (!url) return url;
  return url.trim().split("@")[0]!;
}

/**
 * 从 URL 中提取不含 query、hash 与 CDN 后缀的纯文件名
 */
export function extractCleanFileName(url: string): string {
  const withoutSuffix = stripCdnSuffix(url);
  if (!withoutSuffix) return "";

  const normalized = withoutSuffix.startsWith("//")
    ? `https:${withoutSuffix}`
    : withoutSuffix;

  try {
    const parsed = new URL(normalized);
    return path.posix.basename(parsed.pathname);
  } catch {
    const clean = withoutSuffix.split("?")[0]!.split("#")[0]!;
    return path.posix.basename(clean);
  }
}

/**
 * 统一解析远程 CDN 资源，一次性产出下载原图 URL 与本地文件名
 * 供清单转换、判重与下载器共同使用，彻底消除后缀命名分叉
 */
export function resolveCdnResource(
  rawUrl: string | undefined,
): ResolvedResource | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;

  const withoutSuffix = stripCdnSuffix(trimmed);
  if (!withoutSuffix) return null;

  const downloadUrl = withoutSuffix.startsWith("//")
    ? `https:${withoutSuffix}`
    : withoutSuffix;
  const fileName = extractCleanFileName(downloadUrl);
  if (!fileName) return null;

  return {
    rawUrl: trimmed,
    downloadUrl,
    fileName,
  };
}
