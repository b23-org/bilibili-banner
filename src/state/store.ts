import { computed, signal } from "@preact/signals";
import { findEntryByRefId, findRefById, queryEntries } from "../data/query";
import type { BannerEntry, BannerRef, BannerTag } from "../types";

// ── 基础 Signals ──
const activeBannerId = signal<string>("");
const year = signal<string | null>(null);
const tag = signal<BannerTag | null>(null);
const order = signal<"asc" | "desc">("desc");

// ── 交互反馈 Signals ──
const highlightedBannerId = signal<string | null>(null);
const pendingLocateBannerId = signal<string | null>(null);
const toastMessage = signal<string | null>(null);

// ── 会话级失败黑名单 Signals ──
const failedRefIds = signal<ReadonlySet<string>>(new Set());

let highlightTimer: ReturnType<typeof setTimeout> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

// ── 计算属性 Computed ──
const activeRef = computed<BannerRef | null>(() =>
  findRefById(activeBannerId.value),
);

const activeEntry = computed<BannerEntry | null>(() =>
  findEntryByRefId(activeBannerId.value),
);

const filtered = computed<BannerEntry[]>(() =>
  queryEntries(year.value, tag.value, order.value),
);

/**
 * 全局统一状态对象字面量
 */
export const store = {
  // ── Banner 选中 ──

  /** 当前舞台展示的 BannerRef.id */
  activeBannerId,

  /** 派生：当前 BannerRef 对象 */
  activeRef,

  /** 派生：当前 BannerRef 所属的 BannerEntry */
  activeEntry,

  /** 操作：选中 Banner */
  select(id: string) {
    activeBannerId.value = id;
  },

  // ── 筛选 ──

  /** 年份筛选（null = 全部年份） */
  year,

  /** Tag 筛选（null = 全部） */
  tag,

  /** 排序方向 */
  order,

  /** 派生：筛选 + 排序后的完整 Entry 列表 */
  filtered,

  /** 操作：设置年份筛选 */
  setYear(y: string | null) {
    year.value = y;
  },

  /** 操作：设置 Tag 筛选 */
  setTag(t: BannerTag | null) {
    tag.value = t;
  },

  /** 操作：切换升降序 */
  toggleOrder() {
    order.value = order.value === "desc" ? "asc" : "desc";
  },

  /** 操作：重置筛选（保持 order 不变） */
  resetFilters() {
    year.value = null;
    tag.value = null;
  },

  // ── 交互反馈 ──

  /** 当前获得定位光晕脉冲的 BannerRef.id */
  highlightedBannerId,

  /** 进入详情页后待执行的一次性定位目标 BannerRef.id */
  pendingLocateBannerId,

  /** 全局轻量提示文本 */
  toastMessage,

  /** 请求在列表挂载后执行一次 Banner 定位 */
  requestLocate(id: string) {
    pendingLocateBannerId.value = id;
  },

  /** 消费并清空待执行的一次性 Banner 定位目标 */
  consumePendingLocate(): string | null {
    const targetId = pendingLocateBannerId.value;
    pendingLocateBannerId.value = null;
    return targetId;
  },

  /** 触发卡片高亮脉冲（持续 2 秒后复位） */
  triggerHighlight(id: string) {
    if (highlightTimer !== null) {
      clearTimeout(highlightTimer);
    }
    highlightedBannerId.value = id;
    highlightTimer = setTimeout(() => {
      highlightedBannerId.value = null;
      highlightTimer = null;
    }, 2000);
  },

  /** 显示轻提示（默认持续 2.5 秒后复位） */
  showToast(msg: string, durationMs = 2500) {
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
    }
    toastMessage.value = msg;
    toastTimer = setTimeout(() => {
      toastMessage.value = null;
      toastTimer = null;
    }, durationMs);
  },

  // ── 会话级失败缓存 ──

  /** 当前会话中加载失败的 BannerRef.id 集合 */
  failedRefIds,

  /** 判断指定 BannerRef.id 是否已被标记为失败 */
  isRefFailed(id: string): boolean {
    return failedRefIds.value.has(id);
  },

  /** 将指定 BannerRef.id 标记为失败（生成新 Set 触发响应式更新） */
  markRefFailed(id: string) {
    if (!id || failedRefIds.value.has(id)) return;
    const next = new Set(failedRefIds.value);
    next.add(id);
    failedRefIds.value = next;
  },
};
