import type { ResourceResult } from "./preload";

export class InvalidResourcePathError extends Error {
  constructor(
    public readonly src: string,
    reason: string,
  ) {
    super(`Invalid resource path [${src}]: ${reason}`);
    this.name = "InvalidResourcePathError";
  }
}

export function normalizeResourcePath(src: string): string {
  if (src.length === 0) {
    throw new InvalidResourcePathError(src, "path is empty");
  }
  if (src.trim() !== src) {
    throw new InvalidResourcePathError(
      src,
      "surrounding whitespace is forbidden",
    );
  }
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src)) {
    throw new InvalidResourcePathError(
      src,
      "URLs and URI schemes are forbidden",
    );
  }
  if (src.startsWith("/")) {
    throw new InvalidResourcePathError(src, "a leading slash is forbidden");
  }
  if (src.includes("\\")) {
    throw new InvalidResourcePathError(src, "backslashes are forbidden");
  }
  if (src.includes("?") || src.includes("#")) {
    throw new InvalidResourcePathError(
      src,
      "query strings and hashes are forbidden",
    );
  }
  if (
    Array.from(src).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x1f || code === 0x7f;
    })
  ) {
    throw new InvalidResourcePathError(src, "control characters are forbidden");
  }

  const segments = src.split("/");
  if (segments.includes("..")) {
    throw new InvalidResourcePathError(
      src,
      "parent path segments are forbidden",
    );
  }
  const canonical = segments
    .filter((segment) => segment && segment !== ".")
    .join("/");
  if (!canonical) {
    throw new InvalidResourcePathError(
      src,
      "path does not identify a resource",
    );
  }
  return canonical;
}

export class AssetMap {
  private readonly results: Map<string, ResourceResult>;
  private readonly taken = new Set<string>();
  private readonly cleanups: Array<() => void>;
  private disposed = false;

  constructor(
    results: Map<string, ResourceResult>,
    initialCleanups: Array<() => void> = [],
  ) {
    this.results = results;
    this.cleanups = initialCleanups;
  }

  public has(src: string): boolean {
    this.assertAvailable();
    return this.results.has(normalizeResourcePath(src));
  }

  public getImage(src: string): HTMLImageElement {
    const result = this.requireResult(src, "image");
    return result.element;
  }

  public getVideo(src: string): HTMLVideoElement {
    const result = this.requireResult(src, "video");
    return result.element;
  }

  public takeImage(src: string): HTMLImageElement {
    return this.takeMedia(src, "image");
  }

  public takeVideo(src: string): HTMLVideoElement {
    return this.takeMedia(src, "video");
  }

  public getJson<T>(src: string): T {
    const result = this.requireResult(src, "json");
    return result.data as T;
  }

  /** 将二进制所有权一次性移交给调用方，并解除 AssetMap 对它的引用。 */
  public takeArrayBuffer(src: string): ArrayBuffer {
    const result = this.requireResult(src, "arrayBuffer");
    this.results.delete(normalizeResourcePath(src));
    return result.data;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (let i = this.cleanups.length - 1; i >= 0; i--) {
      try {
        this.cleanups[i]?.();
      } catch (error) {
        console.warn("[AssetMap] Cleanup hook error:", error);
      }
    }
    this.cleanups.length = 0;
    this.taken.clear();
    this.results.clear();
  }

  private takeMedia(src: string, type: "image"): HTMLImageElement;
  private takeMedia(src: string, type: "video"): HTMLVideoElement;
  private takeMedia(
    src: string,
    type: "image" | "video",
  ): HTMLImageElement | HTMLVideoElement {
    const canonicalSrc = normalizeResourcePath(src);
    const result = this.requireResult(src, type);
    if (!this.taken.has(canonicalSrc)) {
      this.taken.add(canonicalSrc);
      return result.element;
    }

    const clone = result.element.cloneNode(true) as
      | HTMLImageElement
      | HTMLVideoElement;
    if (type === "video") {
      const video = clone as HTMLVideoElement;
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      this.cleanups.push(() => {
        video.pause();
        video.removeAttribute("src");
        video.load();
      });
      return video;
    }

    const image = clone as HTMLImageElement;
    this.cleanups.push(() => image.removeAttribute("src"));
    return image;
  }

  private requireExisting(src: string): ResourceResult {
    this.assertAvailable(src);
    const result = this.results.get(normalizeResourcePath(src));
    if (!result) throw new Error(`[AssetMap] Asset not found: ${src}`);
    return result;
  }

  private requireResult<T extends ResourceResult["type"]>(
    src: string,
    type: T,
  ): Extract<ResourceResult, { type: T }> {
    const result = this.requireExisting(src);
    if (result.type !== type) {
      throw new Error(
        `[AssetMap] Asset [${src}] has type ${result.type}, expected ${type}`,
      );
    }
    return result as Extract<ResourceResult, { type: T }>;
  }

  private assertAvailable(src?: string): void {
    if (!this.disposed) return;
    const suffix = src ? `: ${src}` : "";
    throw new Error(`[AssetMap] Cannot read assets after dispose${suffix}`);
  }
}
