import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  scanAllPhysicalFiles,
  scanExtensionFiles,
} from "../scripts/check-data/audit";
import {
  findExternalGlbUris,
  inspectGlbExternalUris,
} from "../scripts/check-data/glb";
import { validateManifests } from "../scripts/check-data/schema";
import {
  canonicalizeAssetSource,
  getAssetPathViolation,
  toLocalAssetPath,
} from "../scripts/shared/asset-path";
import { collectStructuredAssetRefs } from "../scripts/shared/manifest";
import { resolveWorkspacePaths } from "../scripts/shared/paths";
import type {
  BannerConfig,
  BannerEntry,
  Official2021Config,
} from "../src/types";

function countFiles(directory: string): number {
  return readdirSync(directory)
    .filter((name) => name !== ".DS_Store")
    .reduce((count, name) => {
      const path = resolve(directory, name);
      return count + (statSync(path).isDirectory() ? countFiles(path) : 1);
    }, 0);
}

function readManifest(year: string): BannerEntry[] {
  return JSON.parse(
    readFileSync(resolve(`src/manifest/${year}.json`), "utf8"),
  ) as BannerEntry[];
}

const hasLocalAssets = existsSync(resolve("public/assets/2022"));

describe("check-data 结构化资产校验", () => {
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

  it("全量 Manifest 通过纯元数据 Schema 与语义契约校验（无本地素材亦可运行）", () => {
    const paths = resolveWorkspacePaths();
    const { context, result } = validateManifests(paths);
    expect(result.issues).toEqual([]);
    expect(context).not.toBeNull();

    const manifest2021 = readManifest("2021");
    const manifest2022 = readManifest("2022");
    const refs2021 = manifest2021.flatMap(({ refs }) => refs);
    const refs2022 = manifest2022.flatMap(({ refs }) => refs);

    const spring = refs2022.find(({ config }) => config.type === "spring_2022");
    const summer = refs2022.find(({ config }) => config.type === "summer_2022");
    const autumn = refs2022.find(({ config }) => config.type === "autumn_2022");
    if (!spring || !summer || !autumn) {
      throw new Error("2022 seasonal refs are incomplete");
    }

    expect(
      Object.keys((spring.config as unknown as { assets: object }).assets),
    ).toHaveLength(64);
    expect(
      Object.keys((summer.config as unknown as { assets: object }).assets),
    ).toHaveLength(21);
    expect(
      Object.keys((autumn.config as unknown as { assets: object }).assets),
    ).toHaveLength(36);

    const officialConfigs = refs2021
      .map(({ config }) => config)
      .filter(
        (config): config is Official2021Config =>
          config.type === "official_2021",
      );
    const snow = officialConfigs.find(({ extensions }) => extensions?.snow);
    const petals = officialConfigs.find(({ extensions }) => extensions?.petals);
    expect(Object.keys(snow?.extensions?.snow?.assets ?? {})).toHaveLength(1);
    expect(Object.keys(petals?.extensions?.petals?.assets ?? {})).toHaveLength(
      2,
    );
  });

  it.skipIf(!hasLocalAssets)("季节与轻量扩展物理资产迁移基线完整", () => {
    const manifest2022 = readManifest("2022");
    const refs2022 = manifest2022.flatMap(({ refs }) => refs);
    const spring = refs2022.find(
      ({ config }) => config.type === "spring_2022",
    )!;
    const summer = refs2022.find(
      ({ config }) => config.type === "summer_2022",
    )!;
    const autumn = refs2022.find(
      ({ config }) => config.type === "autumn_2022",
    )!;

    expect(
      countFiles(resolve("public/assets/2022/03/2022-03-15-h00-t0-game")),
    ).toBe(64);
    expect(countFiles(resolve("public/assets/2022/08/2022-08-06-h00-t0"))).toBe(
      21,
    );
    expect(countFiles(resolve("public/assets/2022/09/2022-09-24-h00-t0"))).toBe(
      36,
    );

    const physicalFiles = scanAllPhysicalFiles();
    for (const ref of [spring, summer, autumn]) {
      const assets = Object.values(
        (
          ref.config as unknown as {
            assets: Record<string, { src: string }>;
          }
        ).assets,
      );
      for (const asset of assets) {
        expect(physicalFiles.has(`assets/${toLocalAssetPath(asset.src)}`)).toBe(
          true,
        );
      }
    }

    expect([...scanExtensionFiles().keys()].sort()).toEqual([
      "assets/extensions/petals/09ebd16b92ed9f96ae052300c4b3cbe450e4a274.png",
      "assets/extensions/petals/7d2825f4034bb8106d1ee1d9adcb04d1343ad404.png",
      "assets/extensions/snow/snowflake.png",
    ]);

    const autumnGlbs = [...physicalFiles]
      .filter(
        ([publicPath]) =>
          publicPath.startsWith("assets/2022/09/2022-09-24-h00-t0/") &&
          publicPath.endsWith(".glb"),
      )
      .map(([, absolutePath]) => absolutePath);
    expect(autumnGlbs).toHaveLength(9);
    for (const glb of autumnGlbs) {
      expect(inspectGlbExternalUris(glb)).toEqual([]);
    }
  });
});
