import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allEntries } from "../src/data/manifest";
import { getLatestBannerId } from "../src/data/query";
import { store } from "../src/state/store";
import { initUrlSync } from "../src/state/urlSync";

function setupMockWindow(initialUrl: string) {
  let currentUrl = new URL(initialUrl);
  const replaceState = vi.fn(
    (_data: unknown, _unused: string, nextUrl?: string | URL | null) => {
      if (nextUrl) {
        currentUrl = new URL(nextUrl.toString(), currentUrl);
      }
    },
  );

  vi.stubGlobal("window", {
    get location() {
      return {
        get href() {
          return currentUrl.href;
        },
        get search() {
          return currentUrl.search;
        },
      };
    },
    history: {
      replaceState,
    },
  });

  return {
    replaceState,
    getSearch: () => currentUrl.search,
    getSearchParams: () => currentUrl.searchParams,
  };
}

describe("urlSync 参数校验回退与 Toast 提示", () => {
  let disposeSync: (() => void) | null = null;
  const latestId = getLatestBannerId();
  const sample2019Id =
    allEntries.find((entry) => entry.date.startsWith("2019-"))?.refs[0]?.id ??
    latestId;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    store.toastMessage.value = null;
    store.year.value = null;
    store.tag.value = null;
    store.order.value = "desc";
    store.activeBannerId.value = "";
  });

  afterEach(() => {
    disposeSync?.();
    disposeSync = null;
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("无参数或全部参数合法时不弹出 Toast，正常同步状态与 URL", () => {
    const win = setupMockWindow("https://banner.example.com/");
    disposeSync = initUrlSync();

    expect(store.activeBannerId.value).toBe(latestId);
    expect(store.year.value).toBeNull();
    expect(store.tag.value).toBeNull();
    expect(store.order.value).toBe("desc");
    expect(store.toastMessage.value).toBeNull();
    expect(win.getSearch()).toBe(`?id=${encodeURIComponent(latestId)}`);

    disposeSync();
    const winValid = setupMockWindow(
      `https://banner.example.com/?id=${sample2019Id}&year=2019&tag=split-layer&order=asc`,
    );
    disposeSync = initUrlSync();

    expect(store.activeBannerId.value).toBe(sample2019Id);
    expect(store.year.value).toBe("2019");
    expect(store.tag.value).toBe("split-layer");
    expect(store.order.value).toBe("asc");
    expect(store.toastMessage.value).toBeNull();
    expect(winValid.getSearchParams().get("id")).toBe(sample2019Id);
    expect(winValid.getSearchParams().get("year")).toBe("2019");
    expect(winValid.getSearchParams().get("tag")).toBe("split-layer");
    expect(winValid.getSearchParams().get("order")).toBe("asc");
  });

  it("无效 id（无合法年份前缀）回退至仅含最新 id 的默认状态并弹出提示，超时自动消失", () => {
    const win = setupMockWindow(
      "https://banner.example.com/?id=non-existent-banner",
    );
    disposeSync = initUrlSync();

    expect(store.activeBannerId.value).toBe(latestId);
    expect(store.year.value).toBeNull();
    expect(store.tag.value).toBeNull();
    expect(store.order.value).toBe("desc");
    expect(store.toastMessage.value).toBe(
      "未找到该 Banner，已为你展示最新一期",
    );
    expect(win.getSearch()).toBe(`?id=${encodeURIComponent(latestId)}`);

    vi.advanceTimersByTime(3500);
    expect(store.toastMessage.value).toBeNull();
  });

  it("只有无效 id 参数且前 4 位匹配合法年份时，仅在 Toast 提示年份，URL 依然只保留默认最新 id", () => {
    const win = setupMockWindow("https://banner.example.com/?id=2019-99-99");
    disposeSync = initUrlSync();

    expect(store.activeBannerId.value).toBe(latestId);
    expect(store.year.value).toBeNull();
    expect(store.tag.value).toBeNull();
    expect(store.order.value).toBe("desc");
    expect(store.toastMessage.value).toBe(
      "未找到该 2019 年 Banner，已为你展示最新一期",
    );
    expect(win.getSearch()).toBe(`?id=${encodeURIComponent(latestId)}`);
  });

  it("无效 id 同时携带其他合法筛选参数时，同样统一重置回仅含最新 id 的默认状态", () => {
    const win = setupMockWindow(
      "https://banner.example.com/?id=2019-99-99&year=2022&tag=video&order=asc",
    );
    disposeSync = initUrlSync();

    expect(store.activeBannerId.value).toBe(latestId);
    expect(store.year.value).toBeNull();
    expect(store.tag.value).toBeNull();
    expect(store.order.value).toBe("desc");
    expect(store.toastMessage.value).toBe(
      "未找到该 2019 年 Banner，已为你展示最新一期",
    );
    expect(win.getSearch()).toBe(`?id=${encodeURIComponent(latestId)}`);
  });

  it("筛选参数错误（即便 id 合法）也统一回退至仅含默认最新 id 的状态并给出轻提示", () => {
    const winSingle = setupMockWindow(
      `https://banner.example.com/?id=${sample2019Id}&year=1999`,
    );
    disposeSync = initUrlSync();

    expect(store.activeBannerId.value).toBe(latestId);
    expect(store.year.value).toBeNull();
    expect(store.toastMessage.value).toBe("无效的年份参数，已回退至默认状态");
    expect(winSingle.getSearch()).toBe(`?id=${encodeURIComponent(latestId)}`);

    disposeSync();
    store.toastMessage.value = null;

    const winMulti = setupMockWindow(
      "https://banner.example.com/?tag=invalid-tag&order=random",
    );
    disposeSync = initUrlSync();

    expect(store.activeBannerId.value).toBe(latestId);
    expect(store.tag.value).toBeNull();
    expect(store.order.value).toBe("desc");
    expect(store.toastMessage.value).toBe("部分筛选参数无效，已回退至默认状态");
    expect(winMulti.getSearch()).toBe(`?id=${encodeURIComponent(latestId)}`);
  });

  it("无效 id 与无效筛选参数同时出现时合并为单条 Toast，并回退至仅含最新 id 的默认状态", () => {
    const win = setupMockWindow(
      "https://banner.example.com/?id=2019-typo&year=1998&tag=bad",
    );
    disposeSync = initUrlSync();

    expect(store.activeBannerId.value).toBe(latestId);
    expect(store.year.value).toBeNull();
    expect(store.tag.value).toBeNull();
    expect(store.order.value).toBe("desc");
    expect(store.toastMessage.value).toBe(
      "未找到该 2019 年 Banner，已回退至默认最新一期",
    );
    expect(win.getSearch()).toBe(`?id=${encodeURIComponent(latestId)}`);
  });
});
