import { transformRawBannerDataToSnapshot } from "./parse";
import { findRegionById, REGIONS, type RegionInfo } from "./regions";
import {
  type BannerSnapshot,
  FetchError,
  type GrabConfig,
  type RawBannerData,
  type Reporter,
} from "./types";

interface RegionApiResponse {
  code: number;
  message: string;
  data?: RawBannerData;
}

/**
 * 抓取指定分区的 Banner 数据（主站首页 region.id === 0 使用 category=0）
 * 返回 null 表示该分区当前未配置 Banner
 */
export async function fetchRegionSnapshot(
  region: RegionInfo,
  config: GrabConfig,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<BannerSnapshot | null> {
  const apiUrl =
    region.id === 0
      ? "https://api.bilibili.com/x/web-show/page/header/v2?category=0"
      : `https://api.bilibili.com/x/web-show/page/header/v2?category=1&region_id=${region.id}`;

  try {
    const response = await fetchImpl(apiUrl, {
      signal: AbortSignal.timeout(config.fetchTimeoutMs),
      headers: {
        "User-Agent": config.userAgent,
        Accept: "application/json, text/plain, */*",
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }

    const payload = (await response.json()) as RegionApiResponse;

    if (payload.code !== 0 || !payload.data) {
      throw new Error(
        `接口业务码异常: code=${payload.code}, msg=${payload.message}`,
      );
    }

    const rawData = payload.data;
    if (
      !rawData.pic &&
      (!rawData.split_layer || rawData.split_layer === "{}")
    ) {
      return null;
    }

    return transformRawBannerDataToSnapshot(rawData, region.id);
  } catch (error: unknown) {
    throw new FetchError(
      region.name,
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
}

/**
 * 串行请求所有目标分区的 Banner 快照（主站失败立即抛错中止，子分区失败记录并跳过）
 */
export async function fetchAllSnapshots(
  tids: readonly number[],
  config: GrabConfig,
  report: Reporter,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<BannerSnapshot[]> {
  const regionsToFetch: RegionInfo[] =
    tids.length === 0
      ? [...REGIONS]
      : tids
          .map((tid) => findRegionById(tid))
          .filter((region): region is RegionInfo => region !== undefined);

  const collectedSnapshots: BannerSnapshot[] = [];

  for (const region of regionsToFetch) {
    report({ type: "fetch:start", regionName: region.name });

    try {
      const snapshot = await fetchRegionSnapshot(region, config, fetchImpl);
      if (snapshot) {
        collectedSnapshots.push(snapshot);
        report({ type: "fetch:done", regionName: region.name });
      } else {
        report({
          type: "fetch:skip",
          regionName: region.name,
          reason: "该分区暂无配置",
        });
      }
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err));
      report({ type: "fetch:error", regionName: region.name, error });
      if (region.id === 0) {
        throw error;
      }
    }
  }

  return collectedSnapshots;
}
