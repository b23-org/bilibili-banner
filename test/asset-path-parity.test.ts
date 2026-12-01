import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  toLocalAssetPath,
  toPublicAssetPath,
  toRemoteAssetKey,
} from "../scripts/shared/asset-path";
import { collectAllAssetRefs } from "../scripts/shared/manifest";
import { resolveAssetUrl } from "../src/core/preload";

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("scripts/shared/asset-path 与前端 resolveAssetUrl 契约一致性", () => {
  const samples = [
    "2026-11-29-h00-t0/abc123.png",
    "2022-09-24-h00-t0/model.glb",
    "logo/2026/cc7076d2639f877181621311ded1d425d29a89bd.png",
    "extensions/snow/snowflake.png",
    "404/error.png",
  ];

  it("本地开发模式 URL 与 toPublicAssetPath 严格对齐", () => {
    vi.stubGlobal("window", {});
    vi.stubEnv("DEV", true);

    for (const src of samples) {
      expect(resolveAssetUrl(src)).toBe(`/${toPublicAssetPath(src)}`);
    }
  });

  it("生产环境 CDN URL 与 toRemoteAssetKey 严格对齐", () => {
    vi.stubGlobal("window", {});
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_ASSET_BASE_URL", "https://cdn.example.com/banners");

    for (const src of samples) {
      expect(resolveAssetUrl(src)).toBe(
        `https://cdn.example.com/banners/${toRemoteAssetKey(src)}`,
      );
    }
  });

  it("R2 同步扩展点 collectAllAssetRefs 准确汇总引用归属与本地/远端路径", () => {
    const manifestDir = fs.mkdtempSync(path.join(os.tmpdir(), "asset-refs-"));
    tempDirs.push(manifestDir);

    fs.writeFileSync(
      path.join(manifestDir, "2026.json"),
      JSON.stringify([
        {
          date: "2026-11-29",
          refs: [
            {
              id: "2026-11-29-h00-t0",
              name: "庆典",
              tags: ["img"],
              tid: [0],
              config: {
                type: "official_2021",
                layers: [{ resources: [{ src: "2026-11-29-h00-t0/bg.png" }] }],
                logo: { src: "logo/2026/std.png" },
                extensions: {
                  snow: {
                    assets: {
                      snowflake: {
                        type: "image",
                        src: "extensions/snow/snowflake.png",
                      },
                    },
                  },
                },
              },
            },
          ],
        },
      ]),
    );

    const collected = collectAllAssetRefs(manifestDir);
    expect(collected).toEqual([
      {
        canonicalSrc: "2026-11-29-h00-t0/bg.png",
        localAssetPath: toLocalAssetPath("2026-11-29-h00-t0/bg.png"),
        remoteKey: "2026-11-29-h00-t0/bg.png",
        owners: [
          {
            manifestFile: "2026.json",
            entryDate: "2026-11-29",
            refId: "2026-11-29-h00-t0",
            semanticKeys: [],
          },
        ],
      },
      {
        canonicalSrc: "extensions/snow/snowflake.png",
        localAssetPath: "extensions/snow/snowflake.png",
        remoteKey: "extensions/snow/snowflake.png",
        owners: [
          {
            manifestFile: "2026.json",
            entryDate: "2026-11-29",
            refId: "2026-11-29-h00-t0",
            semanticKeys: ["extensions.snow.assets.snowflake"],
          },
        ],
      },
      {
        canonicalSrc: "logo/2026/std.png",
        localAssetPath: "logo/2026/std.png",
        remoteKey: "logo/2026/std.png",
        owners: [
          {
            manifestFile: "2026.json",
            entryDate: "2026-11-29",
            refId: "2026-11-29-h00-t0",
            semanticKeys: [],
          },
        ],
      },
    ]);
  });
});
