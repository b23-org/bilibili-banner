import {
  AssetMap,
  InvalidResourcePathError,
  normalizeResourcePath,
} from "./asset-map";

export { InvalidResourcePathError, normalizeResourcePath };

export type ResourceEntry =
  | { type: "image"; src: string }
  | { type: "video"; src: string }
  | { type: "json"; src: string }
  | { type: "arrayBuffer"; src: string };

export type ResourceResult =
  | { type: "image"; element: HTMLImageElement }
  | { type: "video"; element: HTMLVideoElement }
  | { type: "json"; data: unknown }
  | { type: "arrayBuffer"; data: ArrayBuffer };

export class ResourceTypeConflictError extends Error {
  constructor(
    public readonly src: string,
    public readonly firstType: ResourceEntry["type"],
    public readonly conflictingType: ResourceEntry["type"],
  ) {
    super(
      `Resource [${src}] is declared as both ${firstType} and ${conflictingType}`,
    );
    this.name = "ResourceTypeConflictError";
  }
}

/** 通用 URL 解析仍允许非 Manifest 调用者传入完整 URL。 */
export function resolveAssetUrl(src: string): string {
  if (
    /^(https?:|\/\/|blob:|data:)/i.test(src) ||
    typeof window === "undefined"
  ) {
    return src;
  }
  const cleanSrc = src.replace(/^\/+/, "");
  if (import.meta.env?.DEV) {
    const bannerMatch = cleanSrc.match(/^(\d{4})-(\d{2})-\d{2}/);
    if (bannerMatch) {
      return `/assets/${bannerMatch[1]}/${bannerMatch[2]}/${cleanSrc}`;
    }
    return `/assets/${cleanSrc}`;
  }
  const baseUrl = import.meta.env?.VITE_ASSET_BASE_URL || "/";
  const cleanBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return `${cleanBase}${cleanSrc}`;
}

function loadImage(
  entry: Extract<ResourceEntry, { type: "image" }>,
  signal: AbortSignal,
  registerCleanup: (fn: () => void) => () => void,
): Promise<Extract<ResourceResult, { type: "image" }>> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;
    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      img.removeAttribute("src");
    };
    const unregister = registerCleanup(cleanup);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      unregister();
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    img.onload = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      img.onload = null;
      img.onerror = null;
      resolve({ type: "image", element: img });
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      cleanup();
      unregister();
      reject(new Error(`Failed to load image: ${entry.src}`));
    };
    img.src = resolveAssetUrl(entry.src);
  });
}

function loadVideo(
  entry: Extract<ResourceEntry, { type: "video" }>,
  signal: AbortSignal,
  registerCleanup: (fn: () => void) => () => void,
): Promise<Extract<ResourceResult, { type: "video" }>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let blobUrl = "";
    const video = document.createElement("video");
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.playsInline = true;
    video.style.objectFit = "cover";
    video.style.position = "fixed";
    video.style.width = "1px";
    video.style.height = "1px";
    video.style.opacity = "0";
    video.style.pointerEvents = "none";

    const cleanup = () => {
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("error", onError);
      video.remove();
      video.pause();
      video.removeAttribute("src");
      video.load();
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        blobUrl = "";
      }
    };
    const unregister = registerCleanup(cleanup);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      unregister();
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    function onLoadedMetadata() {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("error", onError);
      video.remove();
      // 这些样式只服务于 metadata probe。成功移交给 Renderer 前必须清除，
      // 否则 AssetMap 原节点及 clone 都会继承不可见/脱离布局的状态。
      video.style.removeProperty("position");
      video.style.removeProperty("width");
      video.style.removeProperty("height");
      video.style.removeProperty("opacity");
      video.style.removeProperty("pointer-events");
      resolve({ type: "video", element: video });
    }

    function onError() {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      cleanup();
      unregister();
      reject(new Error(`Failed to load video: ${entry.src}`));
    }

    video.addEventListener("loadedmetadata", onLoadedMetadata, { once: true });
    video.addEventListener("error", onError, { once: true });
    fetch(resolveAssetUrl(entry.src), {
      signal,
      credentials: "omit",
    })
      .then((response) => {
        if (!response.ok) {
          throw new Error(
            `Failed to load video ${entry.src}: ${response.status}`,
          );
        }
        return response.blob();
      })
      .then((blob) => {
        if (settled) return;
        blobUrl = URL.createObjectURL(blob);
        video.src = blobUrl;
        document.body.appendChild(video);
      })
      .catch(() => {
        if (!settled) onError();
      });
  });
}

async function loadJson(
  entry: Extract<ResourceEntry, { type: "json" }>,
  signal: AbortSignal,
): Promise<Extract<ResourceResult, { type: "json" }>> {
  const response = await fetch(resolveAssetUrl(entry.src), { signal });
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${entry.src}: ${response.status} ${response.statusText}`,
    );
  }
  return { type: "json", data: await response.json() };
}

async function loadArrayBuffer(
  entry: Extract<ResourceEntry, { type: "arrayBuffer" }>,
  signal: AbortSignal,
): Promise<Extract<ResourceResult, { type: "arrayBuffer" }>> {
  const response = await fetch(resolveAssetUrl(entry.src), { signal });
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${entry.src}: ${response.status} ${response.statusText}`,
    );
  }
  return { type: "arrayBuffer", data: await response.arrayBuffer() };
}

function normalizeEntries(entries: ResourceEntry[]): ResourceEntry[] {
  const uniqueEntries = new Map<string, ResourceEntry>();
  for (const entry of entries) {
    const src = normalizeResourcePath(entry.src);
    const previous = uniqueEntries.get(src);
    if (previous && previous.type !== entry.type) {
      throw new ResourceTypeConflictError(src, previous.type, entry.type);
    }
    if (!previous) uniqueEntries.set(src, { ...entry, src });
  }
  return Array.from(uniqueEntries.values());
}

/** 批量加载资源；成功时把结果和清理闭环整体移交给 AssetMap。 */
export async function preloadResources(
  entries: ResourceEntry[],
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<AssetMap> {
  const normalizedEntries = normalizeEntries(entries);
  if (options?.signal?.aborted) {
    throw options.signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  if (normalizedEntries.length === 0) return new AssetMap(new Map());

  const internalController = new AbortController();
  const internalSignal = internalController.signal;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      internalController.abort(
        new Error(`Preload timeout after ${options.timeoutMs}ms`),
      );
    }, options.timeoutMs);
  }

  const onExternalAbort = () => {
    internalController.abort(
      options?.signal?.reason ?? new DOMException("Aborted", "AbortError"),
    );
  };
  options?.signal?.addEventListener("abort", onExternalAbort, { once: true });

  const cleanups = new Set<() => void>();
  const registerCleanup = (cleanup: () => void) => {
    cleanups.add(cleanup);
    return () => cleanups.delete(cleanup);
  };

  try {
    const tasks = normalizedEntries.map(
      async (entry): Promise<[string, ResourceResult]> => {
        switch (entry.type) {
          case "image":
            return [
              entry.src,
              await loadImage(entry, internalSignal, registerCleanup),
            ];
          case "video":
            return [
              entry.src,
              await loadVideo(entry, internalSignal, registerCleanup),
            ];
          case "json":
            return [entry.src, await loadJson(entry, internalSignal)];
          case "arrayBuffer":
            return [entry.src, await loadArrayBuffer(entry, internalSignal)];
          default: {
            const exhaustiveCheck: never = entry;
            throw new Error(
              `Unsupported resource type: ${(exhaustiveCheck as { type: string }).type}`,
            );
          }
        }
      },
    );

    const settledResults = await Promise.all(tasks);
    return new AssetMap(
      new Map<string, ResourceResult>(settledResults),
      Array.from(cleanups),
    );
  } catch (error) {
    if (!internalSignal.aborted) internalController.abort(error);
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // 清理失败不能掩盖原始加载错误。
      }
    }
    cleanups.clear();
    throw error;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    options?.signal?.removeEventListener("abort", onExternalAbort);
  }
}
