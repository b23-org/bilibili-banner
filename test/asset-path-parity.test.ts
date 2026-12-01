import { afterEach, describe, expect, it, vi } from "vitest";
import {
  toLocalAssetPath,
  toPublicAssetPath,
  toRemoteAssetKey,
} from "../scripts/shared/asset-path";
import { collectAllAssetRefs } from "../scripts/shared/manifest";
import { resolveWorkspacePaths } from "../scripts/shared/paths";
import { resolveAssetUrl } from "../src/core/preload";

describe("scripts/shared/asset-path 与前端 resolveAssetUrl 契约一致性", () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    vi.unstubAllEnvs();
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      globalThis.window = originalWindow;
    }
  });

  const samples = [
    "2026-11-29-h00-t0/abc123.png",
    "2022-09-24-h00-t0/model.glb",
    "logo/2026/cc7076d2639f877181621311ded1d425d29a89bd.png",
    "extensions/snow/snowflake.png",
    "404/error.png",
  ];

  it("本地开发模式 URL 与 toPublicAssetPath 严格对齐", () => {
    globalThis.window = {} as Window & typeof globalThis;
    vi.stubEnv("DEV", true);

    for (const src of samples) {
      expect(resolveAssetUrl(src)).toBe(`/${toPublicAssetPath(src)}`);
    }
  });

  it("生产环境 CDN URL 与 toRemoteAssetKey 严格对齐", () => {
    globalThis.window = {} as Window & typeof globalThis;
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_ASSET_BASE_URL", "https://cdn.example.com/banners");

    for (const src of samples) {
      expect(resolveAssetUrl(src)).toBe(
        `https://cdn.example.com/banners/${toRemoteAssetKey(src)}`,
      );
    }
  });

  it("R2 同步扩展点 collectAllAssetRefs 能完整投影全量清单资源及映射路径", () => {
    const paths = resolveWorkspacePaths();
    const allRefs = collectAllAssetRefs(paths.manifestDir);

    expect(allRefs.length).toBeGreaterThan(2000);
    const sampleBannerRef = allRefs.find((item) =>
      /^\d{4}-\d{2}-\d{2}/.test(item.canonicalSrc),
    );
    expect(sampleBannerRef).toBeDefined();
    expect(sampleBannerRef!.localAssetPath).toBe(
      toLocalAssetPath(sampleBannerRef!.canonicalSrc),
    );
    expect(sampleBannerRef!.remoteKey).toBe(sampleBannerRef!.canonicalSrc);
    expect(sampleBannerRef!.owners.length).toBeGreaterThan(0);
  });
});
