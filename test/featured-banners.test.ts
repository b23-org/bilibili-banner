import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findEntryByRefId, findRefById } from "../src/data/query";
import {
  ACTIVE_CARD_FLEX,
  computeTargetPopoverCoords,
  getArchiveHref,
  POPOVER_EDGE_MARGIN,
  POPOVER_WIDTH,
  REST_CARD_FLEX,
} from "../src/home/components/SkewedShowcaseStrip";
import {
  computeVisibleFeaturedCount,
  FEATURED_BANNERS,
  FEATURED_ORDER_STORAGE_KEY,
  getSessionFeaturedBanners,
  STRIP_MAX_COLLAPSED_WIDTH,
  shuffleFeaturedBanners,
  WIDESCREEN_BP_MD,
  WIDESCREEN_BP_XL,
} from "../src/home/featuredBanners";

describe("首页精选 BannerRef 配置与宽屏分档逻辑", () => {
  it("精选列表包含 10 款无重复条目，且与真实 Manifest 元数据及静态预览源严格一致", () => {
    expect(FEATURED_BANNERS.length).toBe(10);

    const seenIds = new Set<string>();
    for (const item of FEATURED_BANNERS) {
      expect(seenIds.has(item.id)).toBe(false);
      seenIds.add(item.id);

      expect(item.description.trim().length).toBeGreaterThan(0);
      expect(item.config.type).toBe("simple-image");
      expect(item.config.layer.src).not.toMatch(/\.(mp4|webm)$/i);

      const targetRef = findRefById(item.id);
      expect(targetRef).not.toBeNull();
      expect(item.name).toBe(targetRef?.name);
      expect(item.tags).toEqual(targetRef?.tags);
      expect(item.tid).toEqual(targetRef?.tid);

      const entry = findEntryByRefId(item.id);
      expect(entry).not.toBeNull();
      const previewRef = entry?.refs.find(
        (r) => r.config.type === "simple-image",
      );
      expect(previewRef).toBeDefined();
      if (previewRef && previewRef.config.type === "simple-image") {
        expect(item.config.layer.src).toBe(previewRef.config.layer.src);
      }
    }
  });

  it("根据视口宽度分三档返回 6 / 8 / 10 个展示槽位，且单条最大收起宽度为 240px", () => {
    expect(STRIP_MAX_COLLAPSED_WIDTH).toBe(240);
    expect(computeVisibleFeaturedCount(1280)).toBe(6);
    expect(computeVisibleFeaturedCount(1440)).toBe(6);
    expect(computeVisibleFeaturedCount(WIDESCREEN_BP_MD - 1)).toBe(6);
    expect(computeVisibleFeaturedCount(WIDESCREEN_BP_MD)).toBe(8);
    expect(computeVisibleFeaturedCount(1920)).toBe(8);
    expect(computeVisibleFeaturedCount(WIDESCREEN_BP_XL - 1)).toBe(8);
    expect(computeVisibleFeaturedCount(WIDESCREEN_BP_XL)).toBe(10);
    expect(computeVisibleFeaturedCount(2560)).toBe(10);
    expect(computeVisibleFeaturedCount(3840)).toBe(10);
  });

  it("shuffleFeaturedBanners 返回不修改原数组的新排列，保留全部精选条目且随随机源改变顺序", () => {
    const originalIds = FEATURED_BANNERS.map((item) => item.id);
    const shuffled = shuffleFeaturedBanners(FEATURED_BANNERS, () => 0);

    // 原数组保持不变
    expect(FEATURED_BANNERS.map((item) => item.id)).toEqual(originalIds);
    // 长度与成员集合完全一致
    expect(shuffled.length).toBe(FEATURED_BANNERS.length);
    expect(new Set(shuffled.map((item) => item.id))).toEqual(
      new Set(originalIds),
    );
    // 固定随机值为 0 时，Fisher-Yates 会产生明显的循环位移而非保持原序
    expect(shuffled.map((item) => item.id)).not.toEqual(originalIds);
  });

  it("getSessionFeaturedBanners 在同一会话内复用 sessionStorage 顺序，缓存失效或不可用时安全重新洗牌", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
    };

    // 首次进入会话：生成随机顺序并写入 sessionStorage
    const first = getSessionFeaturedBanners(FEATURED_BANNERS, {
      storage,
      randomFn: () => 0,
    });
    expect(map.has(FEATURED_ORDER_STORAGE_KEY)).toBe(true);

    // 模拟“首页 → 详情页 → 首页”同会话再次进入：即使随机源变化也严格保持同一顺序
    const second = getSessionFeaturedBanners(FEATURED_BANNERS, {
      storage,
      randomFn: () => 0.99,
    });
    expect(second.map((item) => item.id)).toEqual(first.map((item) => item.id));

    // 模拟缓存数据过旧或损坏（缺少条目/包含未知 ID）：自动重新洗牌并覆盖缓存
    map.set(FEATURED_ORDER_STORAGE_KEY, JSON.stringify(["obsolete-id"]));
    const refreshed = getSessionFeaturedBanners(FEATURED_BANNERS, {
      storage,
      randomFn: () => 0.5,
    });
    expect(refreshed.length).toBe(FEATURED_BANNERS.length);
    expect(JSON.parse(map.get(FEATURED_ORDER_STORAGE_KEY) ?? "[]")).toEqual(
      refreshed.map((item) => item.id),
    );

    // 模拟隐私模式存储抛错：不抛异常，安全降级返回随机排列
    const brokenStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const fallback = getSessionFeaturedBanners(FEATURED_BANNERS, {
      storage: brokenStorage,
      randomFn: () => 0,
    });
    expect(fallback.length).toBe(FEATURED_BANNERS.length);
  });

  it("精选卡片跳转详情链接携带 locate=1 以触发一次 Banner 定位", () => {
    expect(getArchiveHref("2021-05-26-h00-t0-n1")).toBe(
      "/archive?id=2021-05-26-h00-t0-n1&locate=1",
    );
    expect(getArchiveHref("2022-03-15-h00-t0-game")).toBe(
      "/archive?id=2022-03-15-h00-t0-game&locate=1",
    );
  });

  it("首屏预合成海报墙静态背景文件存在于 public/home/poster-wall.jpg", () => {
    const posterPath = path.resolve(
      import.meta.dirname,
      "../public/home/poster-wall.jpg",
    );
    expect(fs.existsSync(posterPath)).toBe(true);
    expect(fs.statSync(posterPath).size).toBeGreaterThan(50_000);
  });

  it("预计算展开终态浮层坐标与 Flex 布局终态中心精确吻合，并在首尾边缘正确夹紧", () => {
    const metrics = {
      stripWidth: 1328,
      stripHeight: 110,
      paddingLeft: 18,
      paddingRight: 18,
      gap: 10,
    };
    const count = 6;
    const totalFlex = (count - 1) * REST_CARD_FLEX + ACTIVE_CARD_FLEX;
    const cardsWidth =
      metrics.stripWidth -
      metrics.paddingLeft -
      metrics.paddingRight -
      (count - 1) * metrics.gap;
    const restW = (cardsWidth * REST_CARD_FLEX) / totalFlex;
    const activeW = (cardsWidth * ACTIVE_CARD_FLEX) / totalFlex;
    const topShift = metrics.stripHeight * 0.5 * Math.tan((14 * Math.PI) / 180);

    // 中间卡片 (idx = 3) 不触碰视口边缘，浮层正中心与斜切卡展开终态顶边正中精确对齐
    const mid = computeTargetPopoverCoords(3, count, metrics);
    const expectedMidAnchor =
      metrics.paddingLeft +
      3 * (restW + metrics.gap) +
      activeW * 0.5 +
      topShift;
    expect(mid.left + mid.arrowLeft).toBeCloseTo(expectedMidAnchor, 5);
    expect(mid.arrowLeft).toBeCloseTo(POPOVER_WIDTH * 0.5, 5);

    // 首尾卡片保持在安全边距内，且箭头独立偏移指向真实顶边中心
    const first = computeTargetPopoverCoords(0, count, metrics);
    const last = computeTargetPopoverCoords(5, count, metrics);
    expect(first.left).toBeGreaterThanOrEqual(POPOVER_EDGE_MARGIN);
    expect(last.left).toBeLessThanOrEqual(
      metrics.stripWidth - POPOVER_WIDTH - POPOVER_EDGE_MARGIN,
    );
    expect(first.left).toBeLessThan(mid.left);
    expect(mid.left).toBeLessThan(last.left);
  });
});
