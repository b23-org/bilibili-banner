import { batch, effect } from "@preact/signals";
import {
  getLatestBannerId,
  isValidId,
  isValidTag,
  isValidYear,
} from "../data/query";
import type { BannerTag } from "../types";
import { store } from "./store";

type FilterLabel = "年份" | "类型" | "排序";

const URL_FALLBACK_TOAST_DURATION_MS = 3500;

let disposeUrlEffect: (() => void) | null = null;

/**
 * 从无效 Banner ID 的前 4 位尝试提取合法年份（仅用于 Toast 提示文案，不写入筛选状态）
 */
function inferValidYearFromId(id: string): string | null {
  const candidateYear = id.trim().slice(0, 4);
  return candidateYear.length === 4 && isValidYear(candidateYear)
    ? candidateYear
    : null;
}

/**
 * 汇总 URL 参数校验回退结果，生成单条精炼的 Toast 提示文案
 */
export function buildFallbackToastMessage(options: {
  hasInvalidId: boolean;
  inferredYear: string | null;
  invalidFilters: readonly FilterLabel[];
}): string | null {
  const { hasInvalidId, inferredYear, invalidFilters } = options;
  const hasInvalidFilters = invalidFilters.length > 0;

  if (!hasInvalidId && !hasInvalidFilters) {
    return null;
  }

  if (hasInvalidId) {
    if (inferredYear) {
      return hasInvalidFilters
        ? `未找到该 ${inferredYear} 年 Banner，已回退至默认最新一期`
        : `未找到该 ${inferredYear} 年 Banner，已为你展示最新一期`;
    }
    return hasInvalidFilters
      ? "未找到该 Banner，已回退至默认最新一期"
      : "未找到该 Banner，已为你展示最新一期";
  }

  if (invalidFilters.length === 1) {
    return `无效的${invalidFilters[0]}参数，已回退至默认状态`;
  }
  return "部分筛选参数无效，已回退至默认状态";
}

/**
 * 初始化 URL 同步：
 * 1. 一次性读取 URL 参数并写入 Signals；若任一参数错误，统一回退至默认的仅含最新 id 状态并弹出 Toast
 * 2. 建立 Signals -> URL 的响应式同步（通过 replaceState，零历史堆栈增量）
 */
export function initUrlSync(): () => void {
  disposeUrlEffect?.();
  disposeUrlEffect = null;

  const params = new URLSearchParams(window.location.search);

  const hasIdParam = params.has("id");
  const hasYearParam = params.has("year");
  const hasTagParam = params.has("tag");
  const hasOrderParam = params.has("order");
  const shouldLocateOnInit = params.get("locate") === "1";

  const id = params.get("id");
  const year = params.get("year");
  const tag = params.get("tag");
  const order = params.get("order");

  const invalidFilters: FilterLabel[] = [];

  let nextYear: string | null = null;
  if (hasYearParam) {
    if (year && isValidYear(year)) {
      nextYear = year;
    } else {
      invalidFilters.push("年份");
      console.warn(`[urlSync] 无效年份: ${year}，已回退默认状态`);
    }
  }

  let nextTag: BannerTag | null = null;
  if (hasTagParam) {
    if (tag && isValidTag(tag)) {
      nextTag = tag;
    } else {
      invalidFilters.push("类型");
      console.warn(`[urlSync] 无效 Tag: ${tag}，已回退默认状态`);
    }
  }

  let nextOrder: "asc" | "desc" = "desc";
  if (hasOrderParam) {
    if (order === "asc" || order === "desc") {
      nextOrder = order;
    } else {
      invalidFilters.push("排序");
      console.warn(`[urlSync] 无效排序: ${order}，已回退默认状态`);
    }
  }

  let nextActiveId = getLatestBannerId();
  let hasInvalidId = false;
  let inferredYear: string | null = null;

  if (hasIdParam) {
    if (id && isValidId(id)) {
      nextActiveId = id;
    } else {
      hasInvalidId = true;
      inferredYear = id ? inferValidYearFromId(id) : null;
      console.warn(`[urlSync] 无效 Banner ID: ${id}，回退至默认最新一期`);
    }
  }

  // 只要存在任何参数错误，统一回退至默认的仅含最新 id 参数状态
  const hasAnyInvalidParam = hasInvalidId || invalidFilters.length > 0;
  if (hasAnyInvalidParam) {
    nextActiveId = getLatestBannerId();
    nextYear = null;
    nextTag = null;
    nextOrder = "desc";
  }

  const nextPendingLocateId =
    shouldLocateOnInit && hasIdParam && !hasAnyInvalidParam
      ? nextActiveId
      : null;

  batch(() => {
    store.year.value = nextYear;
    store.tag.value = nextTag;
    store.order.value = nextOrder;
    store.activeBannerId.value = nextActiveId;
    store.pendingLocateBannerId.value = nextPendingLocateId;
  });

  const fallbackToast = buildFallbackToastMessage({
    hasInvalidId,
    inferredYear,
    invalidFilters,
  });
  if (fallbackToast) {
    store.showToast(fallbackToast, URL_FALLBACK_TOAST_DURATION_MS);
  }

  // 响应式：Signals → URL（自动追踪，任何关联 signal 变化时自动更新）
  const dispose = effect(() => {
    const url = new URL(window.location.href);
    url.search = "";

    // id 始终存在
    url.searchParams.set("id", store.activeBannerId.value);

    // 非默认值才写入，默认值省略
    if (store.year.value) {
      url.searchParams.set("year", store.year.value);
    }
    if (store.tag.value) {
      url.searchParams.set("tag", store.tag.value);
    }
    if (store.order.value === "asc") {
      url.searchParams.set("order", "asc");
    }

    window.history.replaceState({}, "", url);
  });

  disposeUrlEffect = dispose;
  return () => {
    dispose();
    if (disposeUrlEffect === dispose) {
      disposeUrlEffect = null;
    }
  };
}
