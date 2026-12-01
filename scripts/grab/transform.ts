import { getRegionDisplayName } from "./regions";
import { resolveCdnResource } from "./resource";
import type {
  BannerConfig,
  BannerRef,
  BannerSnapshot,
  BannerTag,
  GrabEntry,
  Official2021Config,
  ResolvedResource,
  SimpleImageConfig,
  SnapshotBundle,
} from "./types";

const SHANGHAI_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

/**
 * 固定按东八区（`Asia/Shanghai`）计算采集日期与整点小时，消除宿主机或 CI 容器时区漂移
 */
export function getShanghaiDateAndHour(now = new Date()): {
  date: string;
  hour: string;
} {
  const parts = SHANGHAI_FORMATTER.formatToParts(now);
  const lookup = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";

  const year = lookup("year");
  const month = lookup("month");
  const day = lookup("day");
  const rawHour = lookup("hour");
  const hour = rawHour === "24" ? "00" : rawHour.padStart(2, "0");

  return {
    date: `${year}-${month}-${day}`,
    hour,
  };
}

/**
 * 组装 Banner 目录与唯一标识符名称
 */
export function composeBannerDirName(
  date: string,
  hour: string,
  tid: number,
  suffix?: string,
): string {
  const baseName = `${date}-h${hour}-t${tid}`;
  return suffix ? `${baseName}-${suffix}` : baseName;
}

/**
 * 根据 BannerConfig 推导分类标签
 */
export function inferBannerTags(config: BannerConfig): BannerTag[] {
  switch (config.type) {
    case "simple-image":
      return ["img"];
    case "official_2021": {
      const layers = config.layers ?? [];
      if (layers.length > 1) {
        return ["split-layer"];
      }
      if (layers.length === 1) {
        const resources = layers[0]!.resources ?? [];
        const hasVideo = resources.some(
          (res: { src?: string }) =>
            res.src?.endsWith(".webm") || res.src?.endsWith(".mp4"),
        );
        return hasVideo ? ["video"] : ["img"];
      }
      return ["img"];
    }
    case "spring_2022":
    case "summer_2022":
    case "autumn_2022":
      return ["interactive"];
    default: {
      const exhaustive: never = config;
      throw new Error(
        `Unsupported banner config: ${(exhaustive as { type?: string }).type ?? "unknown"}`,
      );
    }
  }
}

/**
 * 将单个 BannerSnapshot 转换为成对绑定的 SnapshotBundle（预览项 + 动画项共用同一解析资源）
 */
export function convertSnapshotToBundle(
  snapshot: BannerSnapshot,
  date: string,
  hour: string,
): SnapshotBundle {
  const entries: GrabEntry[] = [];
  const year = date.slice(0, 4);
  const hasLayers = snapshot.layers.length > 0;

  const primaryTid = snapshot.tids[0] ?? 0;
  const displayName = snapshot.name || getRegionDisplayName(primaryTid);

  const primaryDirName = composeBannerDirName(date, hour, primaryTid);
  const previewDirName = hasLayers
    ? composeBannerDirName(date, hour, primaryTid, "preview")
    : primaryDirName;

  const resolvedLogo = resolveCdnResource(snapshot.logo);
  const logo = resolvedLogo
    ? {
        resource: resolvedLogo,
        year,
      }
    : undefined;

  // 1. 派生预览单图条目（simple-image）
  const resolvedPreview = resolveCdnResource(snapshot.preview);
  if (resolvedPreview) {
    const simpleConfig: SimpleImageConfig = {
      type: "simple-image",
      layer: {
        src: `${previewDirName}/${resolvedPreview.fileName}`,
      },
    };

    if (logo) {
      simpleConfig.logo = {
        src: `logo/${year}/${logo.resource.fileName}`,
      };
    }
    if (snapshot.link?.trim()) {
      simpleConfig.link = snapshot.link;
    }

    const simpleRef: BannerRef = {
      name: hasLayers ? `${displayName} (预览)` : displayName,
      id: previewDirName,
      tags: inferBannerTags(simpleConfig),
      tid: [...snapshot.tids],
      config: simpleConfig,
    };

    entries.push({
      tids: [...snapshot.tids],
      dirName: previewDirName,
      ref: simpleRef,
      config: simpleConfig,
      resources: [resolvedPreview],
      logo,
    });
  }

  // 2. 派生多图层动画条目（official_2021）
  if (hasLayers) {
    const layerResources: ResolvedResource[] = [];

    const resolvedLayers = snapshot.layers.map((layer) => ({
      ...layer,
      resources: layer.resources?.map((res) => {
        const resolved = resolveCdnResource(res.src);
        if (resolved) {
          layerResources.push(resolved);
          return {
            ...res,
            src: `${primaryDirName}/${resolved.fileName}`,
          };
        }
        return {
          ...res,
          src: "",
        };
      }),
    }));

    const splitLayerConfig: Official2021Config = {
      type: "official_2021",
      layers: resolvedLayers,
    };

    if (logo) {
      splitLayerConfig.logo = {
        src: `logo/${year}/${logo.resource.fileName}`,
      };
    }
    if (snapshot.link?.trim()) {
      splitLayerConfig.link = snapshot.link;
    }

    const splitLayerRef: BannerRef = {
      name: displayName,
      id: primaryDirName,
      tags: inferBannerTags(splitLayerConfig),
      tid: [...snapshot.tids],
      config: splitLayerConfig,
    };

    entries.push({
      tids: [...snapshot.tids],
      dirName: primaryDirName,
      ref: splitLayerRef,
      config: splitLayerConfig,
      resources: layerResources,
      logo,
    });
  }

  return {
    primaryBannerId: primaryDirName,
    snapshot,
    entries,
  };
}

/**
 * 便捷函数：直接将快照转换为待处理条目数组
 */
export function convertSnapshotToGrabEntries(
  snapshot: BannerSnapshot,
  date: string,
  hour: string,
): GrabEntry[] {
  return [...convertSnapshotToBundle(snapshot, date, hour).entries];
}
