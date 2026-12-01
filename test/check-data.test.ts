import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  auditManifestDirectories,
  auditPhysicalAssets,
} from "../scripts/check-data/audit";
import { findExternalGlbUris } from "../scripts/check-data/glb";
import { validateManifests } from "../scripts/check-data/schema";
import {
  canonicalizeAssetSource,
  getAssetPathViolation,
} from "../scripts/shared/asset-path";
import { collectStructuredAssetRefs } from "../scripts/shared/manifest";
import { resolveWorkspacePaths } from "../scripts/shared/paths";
import type { BannerConfig } from "../src/types";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function createTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-data-"));
  tempRoots.push(root);
  const paths = resolveWorkspacePaths(root);
  fs.mkdirSync(paths.manifestDir, { recursive: true });
  fs.mkdirSync(paths.assetsDir, { recursive: true });
  return paths;
}

describe("check-data 资产契约与双向一致性校验", () => {
  it("规范化资源键但不掩盖非法路径", () => {
    expect(canonicalizeAssetSource("/foo//./bar.png")).toBe("foo/bar.png");
    expect(getAssetPathViolation("banner/image.png")).toBeNull();
    expect(getAssetPathViolation("/banner/image.png")).not.toBeNull();
    expect(getAssetPathViolation("banner/../image.png")).not.toBeNull();
    expect(getAssetPathViolation("banner\\image.png")).not.toBeNull();
    expect(
      getAssetPathViolation("https://example.com/image.png"),
    ).not.toBeNull();
    expect(getAssetPathViolation("banner/image.png?v=1")).not.toBeNull();
    expect(getAssetPathViolation(" banner/image.png")).not.toBeNull();
    expect(getAssetPathViolation("banner/image.png\n")).not.toBeNull();
  });

  it("保留季节与扩展资产的语义 owner", () => {
    const seasonal = {
      type: "summer_2022",
      assets: {
        emptyBackgroundVideo: {
          type: "video",
          src: "2022-08-06-h00-t0/SKE8wd45QU.webm",
        },
      },
    } as unknown as BannerConfig;
    const extension = {
      type: "official_2021",
      layers: [],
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
    } as unknown as BannerConfig;

    expect(collectStructuredAssetRefs(seasonal)).toEqual([
      expect.objectContaining({
        semanticKey: "assets.emptyBackgroundVideo",
        type: "video",
        scope: "seasonal",
      }),
    ]);
    expect(collectStructuredAssetRefs(extension)).toEqual([
      expect.objectContaining({
        semanticKey: "extensions.snow.assets.snowflake",
        type: "image",
        scope: "extension",
        extensionKey: "snow",
      }),
    ]);
  });

  it("识别 GLB 中非内嵌 buffer/image URI", () => {
    expect(
      findExternalGlbUris({
        buffers: [
          { uri: "scene.bin" },
          { uri: "data:application/octet-stream;base64,AA==" },
        ],
        images: [{ uri: "texture.png" }, { uri: "texture.png" }],
      }),
    ).toEqual(["scene.bin", "texture.png"]);
  });

  it("精准拦截元数据语义违规与磁盘双向孤儿不一致", () => {
    const paths = createTempWorkspace();
    const logoName = `${"a".repeat(40)}.png`;

    // 1. 构造含多种路径/年份/扩展违规的清单，验证 validateManifests 能逐一检出
    fs.writeFileSync(
      path.join(paths.manifestDir, "2026.json"),
      JSON.stringify([
        {
          date: "2026-12-01",
          refs: [
            {
              id: "2026-11-30-h00-t0", // 年月与 entry.date 不一致 -> date-path-mismatch
              name: "违规样例",
              tags: ["img"],
              tid: [0],
              config: {
                type: "official_2021",
                layers: [
                  {
                    resources: [
                      { src: "/2026-11-30-h00-t0/leading-slash.png" }, // invalid-asset-path
                    ],
                  },
                ],
                logo: { src: `logo/2025/${logoName}` }, // logo-year-mismatch
                extensions: {
                  snow: {
                    assets: {
                      snowflake: {
                        type: "image",
                        src: "extensions/petals/wrong-ns.mp4", // extension-asset-owner-mismatch + asset-type-extension-mismatch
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

    const invalidCheck = validateManifests(paths);
    const invalidKinds = new Set(
      invalidCheck.result.issues.map((issue) => issue.kind),
    );
    expect(invalidKinds).toEqual(
      new Set([
        "date-path-mismatch",
        "invalid-asset-path",
        "logo-year-mismatch",
        "extension-asset-owner-mismatch",
        "asset-type-extension-mismatch",
      ]),
    );

    // 2. 写入合规清单，并构造“缺切片、多孤儿文件、缺目录、多孤儿目录”验证物理双向审计
    fs.writeFileSync(
      path.join(paths.manifestDir, "2026.json"),
      JSON.stringify([
        {
          date: "2026-12-01",
          refs: [
            {
              id: "2026-12-01-h00-t0",
              name: "正常配置但缺文件",
              tags: ["img"],
              tid: [0],
              config: {
                type: "simple-image",
                layer: { src: "2026-12-01-h00-t0/missing.png" },
                logo: { src: `logo/2026/${logoName}` },
              },
            },
          ],
        },
      ]),
    );

    // 放置已引用的 logo，但故意不创建 2026-12-01-h00-t0 目录，反而多放一个未配置的孤儿目录与孤儿文件
    fs.mkdirSync(path.join(paths.logoDir, "2026"), { recursive: true });
    fs.writeFileSync(path.join(paths.logoDir, "2026", logoName), "logo");
    const orphanDir = path.join(paths.assetsDir, "2026/12/2026-12-01-h99-t999");
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, "orphan.png"), "orphan");

    const validSchema = validateManifests(paths);
    expect(validSchema.result.issues).toEqual([]);
    expect(validSchema.context).not.toBeNull();

    const assetIssues = auditPhysicalAssets(validSchema.context!, paths).issues;
    expect(assetIssues.map((i) => i.kind).sort()).toEqual([
      "extra-asset",
      "missing-asset",
    ]);

    const dirIssues = auditManifestDirectories(
      validSchema.context!,
      paths,
    ).issues;
    expect(dirIssues.map((i) => i.kind).sort()).toEqual([
      "missing-asset-directory",
      "missing-manifest-config",
    ]);
  });
});
