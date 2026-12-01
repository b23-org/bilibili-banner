import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeGrabPipeline } from "../scripts/grab/pipeline";
import { createSilentReporter } from "../scripts/grab/reporter";
import { getShanghaiDateAndHour } from "../scripts/grab/transform";
import type {
  BannerEntry,
  BannerRef,
  GrabEvent,
  RawBannerData,
} from "../scripts/grab/types";
import { formatJsonWithBiome } from "../scripts/shared/files";
import {
  compareBannerEntries,
  extractBannerPathInfo,
  mergeRefsIntoEntries,
  readAllManifests,
  sortBannerRefs,
  sortManifestEntries,
} from "../scripts/shared/manifest";
import { resolveWorkspacePaths } from "../scripts/shared/paths";

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grab-pipeline-"));
  tempRoots.push(root);
  fs.mkdirSync(path.join(root, "src/manifest"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts/data"), { recursive: true });
  fs.mkdirSync(path.join(root, "public/assets"), { recursive: true });
  return root;
}

function createMockFetch(
  regionResponses: Record<number, RawBannerData | null>,
  binaryPayloads: Record<string, Buffer | number>,
): { fetchImpl: typeof globalThis.fetch; requestedUrls: string[] } {
  const requestedUrls: string[] = [];

  const fetchImpl: typeof globalThis.fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);

    if (url.includes("api.bilibili.com/x/web-show/page/header/v2")) {
      const parsed = new URL(url);
      const tid =
        parsed.searchParams.get("category") === "0"
          ? 0
          : Number(parsed.searchParams.get("region_id"));
      const data = regionResponses[tid];
      return new Response(
        JSON.stringify({
          code: 0,
          message: "0",
          data: data ?? {},
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    const payload = binaryPayloads[url];
    if (typeof payload === "number") {
      return new Response("error", { status: payload });
    }
    if (payload) {
      return new Response(new Uint8Array(payload), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  return { fetchImpl, requestedUrls };
}

describe("grab 采集流水线核心契约", () => {
  it("固定使用 Asia/Shanghai 时区计算日期与小时", () => {
    // UTC 2026-11-30 16:30:00 -> 上海时间 2026-12-01 00:30:00
    const instant = new Date("2026-11-30T16:30:00.000Z");
    expect(getShanghaiDateAndHour(instant)).toEqual({
      date: "2026-12-01",
      hour: "00",
    });
  });

  it("带 @560w_240h.webp 后缀的预览图、图层与 Logo 统一剥离后缀并对齐清单与落盘文件名", async () => {
    const root = createTempWorkspace();
    const previewHash = `${"1".repeat(40)}.png`;
    const layer1Hash = `${"2".repeat(40)}.png`;
    const layer2Hash = `${"3".repeat(40)}.webm`;
    const logoHash = `${"4".repeat(40)}.png`;

    const { fetchImpl, requestedUrls } = createMockFetch(
      {
        0: {
          name: "冬季庆典",
          url: "https://www.bilibili.com",
          pic: `https://i0.hdslb.com/bfs/archive/${previewHash}@560w_240h.webp`,
          litpic: `//i0.hdslb.com/bfs/archive/${logoHash}@220w_100h.webp`,
          split_layer: JSON.stringify({
            layers: [
              {
                id: 1,
                name: "bg",
                resources: [
                  {
                    id: 1,
                    src: `https://i0.hdslb.com/bfs/archive/${layer1Hash}@1920w_360h.webp`,
                  },
                ],
              },
              {
                id: 2,
                name: "fg",
                resources: [
                  {
                    id: 2,
                    src: `https://i0.hdslb.com/bfs/archive/${layer2Hash}@800w.webp`,
                  },
                ],
              },
            ],
          }),
        },
      },
      {
        [`https://i0.hdslb.com/bfs/archive/${previewHash}`]:
          Buffer.from("preview-bytes"),
        [`https://i0.hdslb.com/bfs/archive/${layer1Hash}`]:
          Buffer.from("layer1-bytes"),
        [`https://i0.hdslb.com/bfs/archive/${layer2Hash}`]:
          Buffer.from("layer2-bytes"),
        [`https://i0.hdslb.com/bfs/archive/${logoHash}`]:
          Buffer.from("logo-bytes"),
      },
    );

    const result = await executeGrabPipeline({
      tids: [0],
      force: false,
      now: new Date("2026-11-30T16:10:00.000Z"), // 2026-12-01 h00
      config: { root },
      report: createSilentReporter(),
      fetchImpl,
    });

    expect(result.publishedCount).toBe(2);
    expect(result.failedCount).toBe(0);
    expect(requestedUrls.some((u) => u.includes("@"))).toBe(false);

    const rawManifestText = fs.readFileSync(
      path.join(root, "src/manifest/2026.json"),
      "utf8",
    );
    const manifest = JSON.parse(rawManifestText);
    // 验证落盘文本已直接符合 Biome 单行短数组格式，无需事后再跑 lint
    expect(rawManifestText).toContain('"tags": ["img"]');
    expect(rawManifestText).toContain('"tid": [0]');
    expect(rawManifestText).toBe(
      formatJsonWithBiome(manifest, "src/manifest/2026.json"),
    );
    expect(manifest).toHaveLength(1);
    const refs = manifest[0].refs;
    expect(refs[0].id).toBe("2026-12-01-h00-t0-preview");
    expect(refs[0].config.layer.src).toBe(
      `2026-12-01-h00-t0-preview/${previewHash}`,
    );
    expect(refs[0].config.logo.src).toBe(`logo/2026/${logoHash}`);

    expect(refs[1].id).toBe("2026-12-01-h00-t0");
    expect(refs[1].config.layers[0].resources[0].src).toBe(
      `2026-12-01-h00-t0/${layer1Hash}`,
    );
    expect(refs[1].config.layers[1].resources[0].src).toBe(
      `2026-12-01-h00-t0/${layer2Hash}`,
    );

    expect(
      fs.existsSync(
        path.join(
          root,
          `public/assets/2026/12/2026-12-01-h00-t0-preview/${previewHash}`,
        ),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          root,
          `public/assets/2026/12/2026-12-01-h00-t0/${layer1Hash}`,
        ),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(root, `public/assets/logo/2026/${logoHash}`)),
    ).toBe(true);
  });

  it("保留原始 Logo 直存职责：旧条目命中 variants 整组跳过，新切片配已知变种 Logo 正常入库", async () => {
    const root = createTempWorkspace();
    const standardLogo = `${"a".repeat(40)}.png`;
    const variantLogo = `${"b".repeat(40)}.png`;
    const oldSlice = `${"c".repeat(40)}.png`;
    const newSlice = `${"d".repeat(40)}.png`;

    fs.writeFileSync(
      path.join(root, "scripts/data/logo-rules.json"),
      JSON.stringify({
        standards: { "2026": `logo/2026/${standardLogo}` },
        preserve: [],
        variants: [variantLogo],
      }),
    );
    fs.writeFileSync(
      path.join(root, "src/manifest/2026.json"),
      JSON.stringify([
        {
          date: "2026-11-30",
          refs: [
            {
              id: "2026-11-30-h00-t0",
              name: "历史条目（已被 clean-logo 替换为标杆）",
              tags: ["img"],
              tid: [0],
              config: {
                type: "simple-image",
                layer: { src: `2026-11-30-h00-t0/${oldSlice}` },
                logo: { src: `logo/2026/${standardLogo}` },
              },
            },
          ],
        },
      ]),
    );

    const { fetchImpl } = createMockFetch(
      {
        // 主站仍是已清理过的旧 Banner（下发原始 variantLogo） -> 应整组跳过且不重新下载 variantLogo
        0: {
          name: "历史条目",
          pic: `https://i0.hdslb.com/bfs/archive/${oldSlice}`,
          litpic: `https://i0.hdslb.com/bfs/archive/${variantLogo}`,
        },
        // 游戏分区是全新 Banner 但复用了 variantLogo -> 应正常下载新切片与原始 variantLogo 入库
        1008: {
          name: "新游戏活动",
          pic: `https://i0.hdslb.com/bfs/archive/${newSlice}`,
          litpic: `https://i0.hdslb.com/bfs/archive/${variantLogo}`,
        },
      },
      {
        [`https://i0.hdslb.com/bfs/archive/${newSlice}`]:
          Buffer.from("new-slice"),
        [`https://i0.hdslb.com/bfs/archive/${variantLogo}`]:
          Buffer.from("variant-logo"),
      },
    );

    const result = await executeGrabPipeline({
      tids: [0, 1008],
      force: false,
      now: new Date("2026-12-01T04:00:00.000Z"), // 2026-12-01 h12
      config: { root },
      report: createSilentReporter(),
      fetchImpl,
    });

    expect(result.skippedCount).toBe(1);
    expect(result.publishedCount).toBe(1);

    const rawManifestText = fs.readFileSync(
      path.join(root, "src/manifest/2026.json"),
      "utf8",
    );
    const manifest = JSON.parse(rawManifestText);
    // 验证落盘文本已直接符合 Biome 单行短数组格式，无需事后再跑 lint
    expect(rawManifestText).toContain('"tags": ["img"]');
    expect(rawManifestText).toContain('"tid": [0]');
    expect(rawManifestText).toBe(
      formatJsonWithBiome(manifest, "src/manifest/2026.json"),
    );
    expect(manifest).toHaveLength(2);
    expect(manifest[1].refs[0].id).toBe("2026-12-01-h12-t1008");
    // grab 不做 Logo 替换，保留原始 variantLogo 引用交由 clean-logo 后续处理
    expect(manifest[1].refs[0].config.logo.src).toBe(
      `logo/2026/${variantLogo}`,
    );
    expect(
      fs.existsSync(path.join(root, `public/assets/logo/2026/${variantLogo}`)),
    ).toBe(true);
  });

  it("单个快照捆绑组下载失败时回滚其成对预览与孤儿 Logo，不影响其他分区发布，且仅归档新入库 extensions 快照", async () => {
    const root = createTempWorkspace();
    const brokenPreview = `${"1".repeat(40)}.png`;
    const brokenLayer = `${"2".repeat(40)}.png`;
    const orphanLogo = `${"3".repeat(40)}.png`;
    const okPreview = `${"4".repeat(40)}.png`;
    const okLayer = `${"5".repeat(40)}.png`;
    const okLogo = `${"6".repeat(40)}.png`;

    const events: GrabEvent[] = [];
    const { fetchImpl } = createMockFetch(
      {
        // 分区 1005：preview 与 logo 下载成功，但动画图层 404 -> 整组隔离跳过，不留半残 preview 与孤儿 logo
        1005: {
          name: "损坏动画分区",
          pic: `https://i0.hdslb.com/bfs/archive/${brokenPreview}`,
          litpic: `https://i0.hdslb.com/bfs/archive/${orphanLogo}`,
          split_layer: JSON.stringify({
            layers: [
              {
                id: 1,
                resources: [
                  {
                    id: 1,
                    src: `https://i0.hdslb.com/bfs/archive/${brokenLayer}`,
                  },
                ],
              },
            ],
            extensions: { brokenExt: { particle: 10 } },
          }),
        },
        // 分区 1008：含新 extensions 且全部资源正常 -> 成功入库并生成 .cache/extensions/{BannerId}.json
        1008: {
          name: "正常扩展分区",
          pic: `https://i0.hdslb.com/bfs/archive/${okPreview}`,
          litpic: `https://i0.hdslb.com/bfs/archive/${okLogo}`,
          split_layer: JSON.stringify({
            layers: [
              {
                id: 1,
                resources: [
                  { id: 1, src: `https://i0.hdslb.com/bfs/archive/${okLayer}` },
                ],
              },
            ],
            extensions: { fireworks: { count: 20 } },
          }),
        },
      },
      {
        [`https://i0.hdslb.com/bfs/archive/${brokenPreview}`]:
          Buffer.from("ok"),
        [`https://i0.hdslb.com/bfs/archive/${brokenLayer}`]: 404,
        [`https://i0.hdslb.com/bfs/archive/${orphanLogo}`]:
          Buffer.from("orphan-logo"),
        [`https://i0.hdslb.com/bfs/archive/${okPreview}`]:
          Buffer.from("ok-preview"),
        [`https://i0.hdslb.com/bfs/archive/${okLayer}`]:
          Buffer.from("ok-layer"),
        [`https://i0.hdslb.com/bfs/archive/${okLogo}`]: Buffer.from("ok-logo"),
      },
    );

    const firstRun = await executeGrabPipeline({
      tids: [1005, 1008],
      force: false,
      now: new Date("2026-12-01T08:00:00.000Z"), // 2026-12-01 h16
      config: { root },
      report: (event) => events.push(event),
      fetchImpl,
    });

    expect(firstRun.publishedCount).toBe(2);
    expect(firstRun.failedCount).toBe(2);

    // 失败捆绑组的 preview 与 orphanLogo 均未污染正式资产目录
    expect(
      fs.existsSync(
        path.join(root, "public/assets/2026/12/2026-12-01-h16-t1005-preview"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(root, `public/assets/logo/2026/${orphanLogo}`)),
    ).toBe(false);

    // 成功捆绑组的 extensions 原始快照按 BannerId 精确保存，失败捆绑组不保存
    const extDir = path.join(root, ".cache/extensions");
    expect(fs.readdirSync(extDir)).toEqual(["2026-12-01-h16-t1008.json"]);
    const savedSnapshot = JSON.parse(
      fs.readFileSync(path.join(extDir, "2026-12-01-h16-t1008.json"), "utf8"),
    );
    expect(savedSnapshot.extensions).toEqual({ fireworks: { count: 20 } });
    expect(
      events.some(
        (e) =>
          e.type === "extensions:detected" &&
          e.bannerIds.includes("2026-12-01-h16-t1008"),
      ),
    ).toBe(true);

    // 下一整点再次运行仅抓 1008（已入库跳过），不会重复生成 h17 的 extensions 快照
    const secondRun = await executeGrabPipeline({
      tids: [1008],
      force: false,
      now: new Date("2026-12-01T09:00:00.000Z"), // h17
      config: { root },
      report: createSilentReporter(),
      fetchImpl,
    });
    expect(secondRun.skippedCount).toBe(2);
    expect(fs.readdirSync(extDir)).toEqual(["2026-12-01-h16-t1008.json"]);
  });

  it("Manifest 排序：条目间严格按 refs[0].id 的 日期→小时→tid→id 排序（不使用 entry.date 回退），条目内 -preview 置顶且按 小时→tid→id 排序", () => {
    const makeRef = (id: string): BannerRef => ({
      name: id,
      id,
      tags: ["img"],
      tid: [0],
      config: {
        type: "simple-image",
        layer: { src: `${id}/a.png` },
      },
    });
    const makeEntry = (entryDate: string, ids: string[]): BannerEntry => ({
      date: entryDate,
      refs: ids.map(makeRef),
    });

    // 1. 验证条目间仅以 refs[0].id 中的日期为准，不使用 entry.date 回退
    const entryLaterDateInField = makeEntry("2026-12-05", [
      "2026-12-01-h12-t1003",
    ]);
    const entryEarlierDateInField = makeEntry("2026-12-01", [
      "2026-12-02-h00-t0",
    ]);
    expect(
      compareBannerEntries(entryLaterDateInField, entryEarlierDateInField),
    ).toBeLessThan(0);

    // 2. 无效 id 必须直接报错，不得回退到 entry.date
    expect(() => extractBannerPathInfo("invalid-banner-id")).toThrow(
      "无效的 Banner ID 格式",
    );

    // 3. 条目间按 日期 → hour → tid(数值) → id 字典序升序
    const unsortedEntries = [
      makeEntry("2026-12-01", ["2026-12-01-h12-t1010"]),
      makeEntry("2026-12-01", ["2026-12-01-h01-t129"]),
      makeEntry("2026-12-01", ["2026-12-01-h01-t13-n2"]),
      makeEntry("2026-12-01", ["2026-12-01-h01-t13-n1"]),
      makeEntry("2026-12-01", ["2026-12-01-h01-t5"]),
      makeEntry("2026-12-01", ["2026-12-01-h00-t1005"]),
      makeEntry("2026-11-30", ["2026-11-30-h23-t0"]),
    ];
    const sortedIds = sortManifestEntries(unsortedEntries).map(
      (e) => e.refs[0]!.id,
    );
    expect(sortedIds).toEqual([
      "2026-11-30-h23-t0",
      "2026-12-01-h00-t1005",
      "2026-12-01-h01-t5",
      "2026-12-01-h01-t13-n1",
      "2026-12-01-h01-t13-n2",
      "2026-12-01-h01-t129",
      "2026-12-01-h12-t1010",
    ]);

    // 4. refs 内部：-preview 固定位于 refs[0]，其余按 hour → tid(数值) → id 字典序升序
    const innerSorted = sortBannerRefs([
      makeRef("2026-12-01-h12-t1"),
      makeRef("2026-12-01-h01-t129"),
      makeRef("2026-12-01-h01-t5-b"),
      makeRef("2026-12-01-h01-t5-a"),
      makeRef("2026-12-01-h23-t1008-preview"),
    ]).map((r) => r.id);
    expect(innerSorted).toEqual([
      "2026-12-01-h23-t1008-preview",
      "2026-12-01-h01-t5-a",
      "2026-12-01-h01-t5-b",
      "2026-12-01-h01-t129",
      "2026-12-01-h12-t1",
    ]);

    // 5. mergeRefsIntoEntries 增量合并后符合相同顺序
    const merged = mergeRefsIntoEntries(
      [makeEntry("2026-12-01", ["2026-12-01-h12-t1003"])],
      "2026-12-01",
      [
        makeRef("2026-12-01-h00-t1005"),
        makeRef("2026-12-01-h12-t1003-preview"),
      ],
    );
    expect(merged.map((e) => e.refs.map((r) => r.id))).toEqual([
      ["2026-12-01-h00-t1005"],
      ["2026-12-01-h12-t1003-preview", "2026-12-01-h12-t1003"],
    ]);

    // 6. 验证仓库中全部历史 Manifest 均已严格符合排序规范
    const manifests = readAllManifests(resolveWorkspacePaths().manifestDir);
    for (const { entries } of manifests) {
      const normalized = sortManifestEntries(entries);
      expect(entries.map((e) => e.refs.map((r) => r.id))).toEqual(
        normalized.map((e) => e.refs.map((r) => r.id)),
      );
    }
  });
});
