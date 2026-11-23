import type { SeasonalBannerType } from "../types";

export type CapabilityFailureReason =
  | "webgl2"
  | "shadow-dom"
  | "pixelated-rendering"
  | "font-face"
  | "mp4"
  | "webm"
  | "web-audio"
  | "low-memory"
  | "slow-network"
  | "safari";

export interface CapabilityCheckResult {
  ok: boolean;
  reasons: readonly CapabilityFailureReason[];
}

export class CapabilityError extends Error {
  constructor(
    public readonly bannerType: SeasonalBannerType,
    public readonly reasons: readonly CapabilityFailureReason[],
  ) {
    super(`Unsupported capabilities for ${bannerType}: ${reasons.join(", ")}`);
    this.name = "CapabilityError";
  }
}

type NavigatorWithDevicePolicy = Navigator & {
  deviceMemory?: number;
  connection?: {
    effectiveType?: string;
  };
};

type WindowWithWebkitAudio = Window & {
  webkitAudioContext?: typeof AudioContext;
};

interface StableCapabilities {
  webgl2: boolean;
  shadowDom: boolean;
  pixelatedRendering: boolean;
  fontFace: boolean;
  mp4: boolean;
  webm: boolean;
  webAudio: boolean;
  lowMemory: boolean;
  safari: boolean;
}

let stableCapabilities: StableCapabilities | null = null;

/** 保留 Phase 2 季节扩展已采用的 Safari UA 策略。 */
export function isSafariUserAgent(userAgent: string): boolean {
  return /^((?!chrome|android).)*safari/i.test(userAgent);
}

function supportsWebGl2(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl2");
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function supportsMediaType(type: string): boolean {
  if (typeof document === "undefined") return false;
  try {
    return document.createElement("video").canPlayType(type) !== "";
  } catch {
    return false;
  }
}

function supportsShadowDom(): boolean {
  if (typeof document === "undefined") return false;
  try {
    return typeof document.createElement("div").attachShadow === "function";
  } catch {
    return false;
  }
}

function supportsPixelatedRendering(): boolean {
  try {
    return (
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("image-rendering", "pixelated")
    );
  } catch {
    return false;
  }
}

function readStableCapabilities(): StableCapabilities {
  if (stableCapabilities) return stableCapabilities;

  const hasDocument = typeof document !== "undefined";
  const hasWindow = typeof window !== "undefined";
  const nav =
    typeof navigator === "undefined"
      ? undefined
      : (navigator as NavigatorWithDevicePolicy);

  stableCapabilities = {
    webgl2: supportsWebGl2(),
    shadowDom: supportsShadowDom(),
    pixelatedRendering: supportsPixelatedRendering(),
    fontFace:
      typeof FontFace !== "undefined" && hasDocument && "fonts" in document,
    mp4: supportsMediaType('video/mp4; codecs="avc1.42E01E"'),
    webm: supportsMediaType('video/webm; codecs="vp8, vorbis"'),
    webAudio:
      hasWindow &&
      (typeof AudioContext !== "undefined" ||
        typeof (window as WindowWithWebkitAudio).webkitAudioContext ===
          "function"),
    lowMemory: nav?.deviceMemory !== undefined && nav.deviceMemory < 4,
    safari: isSafariUserAgent(nav?.userAgent ?? ""),
  };
  return stableCapabilities;
}

function isSlowNetwork(): boolean {
  if (typeof navigator === "undefined") return false;
  const effectiveType = (navigator as NavigatorWithDevicePolicy).connection
    ?.effectiveType;
  return effectiveType === "slow-2g" || effectiveType === "2g";
}

export function checkSeasonalCapabilities(
  bannerType: SeasonalBannerType,
): CapabilityCheckResult {
  const capabilities = readStableCapabilities();
  const reasons: CapabilityFailureReason[] = [];
  const require = (
    supported: boolean,
    reason: CapabilityFailureReason,
  ): void => {
    if (!supported) reasons.push(reason);
  };

  require(capabilities.webgl2, "webgl2");
  switch (bannerType) {
    case "spring_2022":
      require(capabilities.shadowDom, "shadow-dom");
      require(capabilities.pixelatedRendering, "pixelated-rendering");
      require(capabilities.fontFace, "font-face");
      require(capabilities.mp4, "mp4");
      break;
    case "summer_2022":
      require(capabilities.webm, "webm");
      require(capabilities.webAudio, "web-audio");
      require(!capabilities.lowMemory, "low-memory");
      require(!capabilities.safari, "safari");
      if (isSlowNetwork()) reasons.push("slow-network");
      break;
    case "autumn_2022":
      require(capabilities.mp4, "mp4");
      require(capabilities.webAudio, "web-audio");
      require(!capabilities.lowMemory, "low-memory");
      require(!capabilities.safari, "safari");
      if (isSlowNetwork()) reasons.push("slow-network");
      break;
  }

  return { ok: reasons.length === 0, reasons };
}

export function assertSeasonalCapabilities(
  bannerType: SeasonalBannerType,
): void {
  const result = checkSeasonalCapabilities(bannerType);
  if (!result.ok) throw new CapabilityError(bannerType, result.reasons);
}

export function capabilityErrorToast(error: CapabilityError): string {
  return error.reasons.length === 1 && error.reasons[0] === "slow-network"
    ? "当前网络环境不适合加载此互动横幅"
    : "当前浏览器或设备不支持此互动横幅";
}

/** 测试隔离使用；生产调用方不应主动清除稳定能力缓存。 */
export function resetCapabilityCache(): void {
  stableCapabilities = null;
}
