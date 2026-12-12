import type { BannerRef, SimpleImageConfig } from "../types";

/**
 * 首页精选 Banner 数据结构
 * - 直接继承标准 BannerRef<SimpleImageConfig>，复用 id / name / tags / tid / config
 * - id、name、tags、tid 对齐目标动态或互动主体，保证点击直达详情页对应体验且 TagBadge 颜色一致
 * - config 采用 SimpleImageConfig 指向所属条目的完整静态合成预览图，无需挂载动态渲染器
 */
export interface FeaturedBannerRef extends BannerRef<SimpleImageConfig> {
  /** 鼠标悬停时悬浮窗展示的简短导览简介 */
  description: string;
  /** 默认收起态的横向视觉焦点（CSS object-position X 百分比，默认 "50%"） */
  restFocalX?: string;
  /** 悬停展开态的横向视觉焦点（默认回退至 restFocalX） */
  activeFocalX?: string;
}

/** 单个斜切条带在默认收起态下的最大宽度（px） */
export const STRIP_MAX_COLLAPSED_WIDTH = 240;

/** 宽屏数量扩展断点（px） */
export const WIDESCREEN_BP_MD = 1680;
export const WIDESCREEN_BP_XL = 2240;

/**
 * 根据当前视口宽度计算底部精选条带展示数量：
 * - < 1680px：最少展示 6 个
 * - 1680px ~ 2239px：展示 8 个
 * - >= 2240px：展示全部 10 个
 */
export function computeVisibleFeaturedCount(viewportWidth: number): 6 | 8 | 10 {
  if (viewportWidth >= WIDESCREEN_BP_XL) {
    return 10;
  }
  if (viewportWidth >= WIDESCREEN_BP_MD) {
    return 8;
  }
  return 6;
}

/** 当前会话精选顺序在 sessionStorage 中的存储键 */
export const FEATURED_ORDER_STORAGE_KEY = "bilibili-banner:featured-order:v1";

/**
 * 使用 Fisher-Yates 洗牌算法返回新的随机顺序数组（不修改原数组）
 */
export function shuffleFeaturedBanners<T>(
  items: readonly T[],
  randomFn: () => number = Math.random,
): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(randomFn() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * 获取当前浏览器会话的精选展示顺序：
 * - 优先从 sessionStorage 恢复本次会话已生成的随机顺序（首页 → 详情页 → 首页往返不变）
 * - 若尚无缓存，或缓存已过期/与当前精选 ID 集合不一致，则重新洗牌并写回 sessionStorage
 * - 在禁用存储或非浏览器环境中安全降级为内存随机排序
 */
export function getSessionFeaturedBanners(
  items: readonly FeaturedBannerRef[] = FEATURED_BANNERS,
  options?: {
    storage?: Pick<Storage, "getItem" | "setItem"> | null;
    randomFn?: () => number;
  },
): FeaturedBannerRef[] {
  let storage: Pick<Storage, "getItem" | "setItem"> | null = null;
  if (options && "storage" in options) {
    storage = options.storage ?? null;
  } else if (typeof window !== "undefined") {
    try {
      storage = window.sessionStorage;
    } catch {
      storage = null;
    }
  }

  const itemMap = new Map(items.map((item) => [item.id, item]));

  if (storage) {
    try {
      const raw = storage.getItem(FEATURED_ORDER_STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length === items.length) {
          const restored: FeaturedBannerRef[] = [];
          const seen = new Set<string>();
          for (const id of parsed) {
            if (typeof id !== "string" || seen.has(id)) {
              break;
            }
            const matched = itemMap.get(id);
            if (!matched) {
              break;
            }
            seen.add(id);
            restored.push(matched);
          }
          if (restored.length === items.length) {
            return restored;
          }
        }
      }
    } catch {
      // 忽略存储读取或解析异常，降级重新生成
    }
  }

  const shuffled = shuffleFeaturedBanners(items, options?.randomFn);

  if (storage) {
    try {
      storage.setItem(
        FEATURED_ORDER_STORAGE_KEY,
        JSON.stringify(shuffled.map((item) => item.id)),
      );
    } catch {
      // 忽略存储写入异常（如隐私模式配额限制）
    }
  }

  return shuffled;
}

/**
 * 跨时代精选代表作列表（每次会话首次进入首页时通过 getSessionFeaturedBanners 生成随机顺序并缓存于 sessionStorage）
 */
export const FEATURED_BANNERS: readonly FeaturedBannerRef[] = [
  {
    id: "2015-06-27-h00-t0",
    name: "BILIBILI 六周年 ( ゜- ゜)つロ 干杯~",
    tags: ["img"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2015/bilibili6th_logo.png",
        width: "220px",
        height: "110px",
      },
      layer: {
        src: "2015-06-27-h00-t0/bili6th_3xixi.jpg",
      },
    },
    description:
      "经典弹幕与缤纷彩带漫天飞舞，2233 娘携当季新番群像举杯同庆六周年。",
    restFocalX: "55%",
  },
  {
    id: "2019-12-09-h00-t0",
    name: "2019最后的夜",
    tags: ["img"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2019/5e7a1ff9cda16186375a93479e63dc1260913d73.png",
      },
      layer: {
        src: "2019-12-09-h00-t0/3a4351705f2b4f02fc65959e807ffda543f37d6f.png",
      },
    },
    description:
      "暮红与星夜交织的霓虹舞台，定格 B 站首届跨年晚会启幕前的岁末序章。",
    restFocalX: "72%",
    activeFocalX: "58%",
  },
  {
    id: "2020-09-22-h00-t0",
    name: "仲秋流金",
    tags: ["split-layer"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2020/622017dd4b0140432962d3ce0c6db99d77d2e937.png",
      },
      layer: {
        src: "2020-09-22-h00-t0-preview/0b7eef054547750e6bfeff6f36c83e83d2a058fb.png",
      },
    },
    description:
      "主站首幅动态 Banner，枫林探头的 22 娘与落叶间品茗的 33 娘相映成趣。",
    restFocalX: "25%",
    activeFocalX: "43%",
  },
  {
    id: "2021-04-12-h00-t0",
    name: "河畔春游",
    tags: ["split-layer"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2021/c1e19150b5d1e413958d45e0e62f012e3ee200af.png",
      },
      layer: {
        src: "2021-04-12-h00-t0-preview/ab61ab76a225646e3bcb162b0f8fb2aa47f1f66c.png",
      },
    },
    description: "春日野餐长卷，纷飞樱花与树下野餐的 2233 娘随视线灵动呼应。",
    restFocalX: "67%",
  },
  {
    id: "2021-05-26-h00-t0-n1",
    name: "夏日物语 - 倚窗闲话",
    tags: ["video"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2021/10641bbc5189591221c00958f3458f33798c7caa.png",
      },
      layer: {
        src: "2021-05-26-h00-t0-preview/d7a4aeac90cbbefffc8ce5b9290b8c06bb05b900.png",
      },
    },
    description: "治愈系循环动态视频横幅，捕捉蝉鸣午后窗边的光影流动与微风。",
    restFocalX: "52%",
  },
  {
    id: "2021-08-07-h00-t0",
    name: "黄绿合战",
    tags: ["video"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2021/22025d7540c1d2b034f062f705b529006e0d4377.png",
      },
      layer: {
        src: "2021-08-07-h00-t0-preview/c1531ff1a5a86be20d6c98d4d761077beb1beb9a.png",
      },
    },
    description:
      "荧黄与电绿点亮夏夜舞台，光束跃动间，重温第七届黄绿合战的热血对决。",
    restFocalX: "50%",
    activeFocalX: "49%",
  },
  {
    id: "2022-03-15-h00-t0-game",
    name: "风叶穿行 (游戏)",
    tags: ["interactive"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2022/ca375eb31fa90b8e23b88ed3433c2f60de1c2e6e.png",
      },
      layer: {
        src: "2022-03-15-h00-t0-preview/ba85138129ecbd9d8b59f7fc19f1d47bf0c8b5c8.png",
      },
    },
    description: "重温风叶穿行经典小游戏，乘风收集四叶草穿越山林。",
    restFocalX: "55%",
  },
  {
    id: "2022-08-06-h00-t0",
    name: "长夏忘忧",
    tags: ["interactive"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2022/5b8cfd2c03e653106b1c9c37ba2025e39afc0ad1.png",
      },
      layer: {
        src: "2022-08-06-h00-t0-preview/956de2627e2cc1a9da53ea1d8762cea33e8ea6e5.png",
      },
    },
    description:
      "窗外夏雨绵绵，房间里 2233 吹着风扇看书玩游戏，点开即可体验她们的悠闲日常",
    restFocalX: "47%",
  },
  {
    id: "2023-09-26-h00-t0",
    name: "叶舟游江",
    tags: ["split-layer"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2023/c8fd97a40bf79f03e7b76cbc87236f612caef7b2.png",
      },
      layer: {
        src: "2023-09-26-h00-t0-preview/5b611886348bdcd697d3eb220ec7dacd462c8429.png",
      },
    },
    description:
      "黛蓝江面浮起一叶轻舟，金桂流萤随风飘落，在层叠山水间漫游静谧秋夜。",
    restFocalX: "44%",
    activeFocalX: "48%",
  },
  {
    id: "2026-01-09-h00-t0",
    name: "雪林候车",
    tags: ["split-layer"],
    tid: [0],
    config: {
      type: "simple-image",
      logo: {
        src: "logo/2026/cc7076d2639f877181621311ded1d425d29a89bd.png",
      },
      layer: {
        src: "2026-01-09-h00-t0-preview/a8dcb9d05c22e7e5cfb1bbd0d97092f4edd357ef.png",
      },
    },
    description:
      "粉橙暮光穿过覆雪森林，轻雪落向木质站台，伴白鹿与撑伞身影静候冬日归途。",
    restFocalX: "55%",
    activeFocalX: "48%",
  },
];
