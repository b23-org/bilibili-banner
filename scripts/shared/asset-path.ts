import path from "node:path";
import type { AssetRef } from "../../src/types";

export const ASSET_REF_TYPES = [
  "image",
  "video",
  "json",
  "audio",
  "model",
  "font",
] as const satisfies readonly AssetRef["type"][];

export type AssetRefType = AssetRef["type"];

const BANNER_SRC_PATTERN = /^(\d{4})-(\d{2})-\d{2}/;

/**
 * 生成用于冲突检测与映射的规范化资源路径
 * 不解析 `..`，避免将越界路径伪装成合法路径；非法输入由 getAssetPathViolation 单独拦截
 */
export function canonicalizeAssetSource(src: string): string {
  return src
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== ".")
    .join("/");
}

/**
 * 检查 Manifest 中的资源引用路径是否违反契约规范
 */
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

/**
 * 将清单资源路径映射为本地 `public/assets/` 下的相对路径
 * 例如：`2026-11-29-h00-t0/a.png` -> `2026/11/2026-11-29-h00-t0/a.png`
 *       `logo/2026/a.png`          -> `logo/2026/a.png`
 */
export function toLocalAssetPath(src: string): string {
  const cleanSrc = canonicalizeAssetSource(src);
  const match = cleanSrc.match(BANNER_SRC_PATTERN);
  if (match) {
    const [, year, month] = match;
    return `${year}/${month}/${cleanSrc}`;
  }
  return cleanSrc;
}

/**
 * 将清单资源路径映射为 `public/` 下的相对路径（以 `assets/` 开头）
 */
export function toPublicAssetPath(src: string): string {
  return `assets/${toLocalAssetPath(src)}`;
}

/**
 * 【R2 同步扩展点】将清单资源路径映射为远端对象存储（R2 / CDN）的扁平 Key
 * 与前端生产环境 `resolveAssetUrl` 的 URL 拼接语义严格对齐
 */
export function toRemoteAssetKey(src: string): string {
  return canonicalizeAssetSource(src);
}

/**
 * 根据 Banner ID 解析其在本地 `public/assets/{YYYY}/{MM}/{bannerId}` 的绝对目录路径
 */
export function resolveBannerAssetDir(
  assetsDir: string,
  bannerId: string,
): string {
  const match = bannerId.match(BANNER_SRC_PATTERN);
  if (!match) {
    throw new Error(`无效的 Banner ID 格式，无法推导年月目录: ${bannerId}`);
  }
  const [, year, month] = match;
  return path.resolve(assetsDir, year, month, bannerId);
}
