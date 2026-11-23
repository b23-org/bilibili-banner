import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CapabilityError,
  capabilityErrorToast,
  checkSeasonalCapabilities,
  isSafariUserAgent,
  resetCapabilityCache,
} from "../src/renderer/capabilities";

describe("seasonal capability policy", () => {
  afterEach(() => {
    resetCapabilityCache();
    vi.unstubAllGlobals();
  });

  it("保持已批准的 Safari UA 识别语义", () => {
    expect(
      isSafariUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15",
      ),
    ).toBe(true);
    expect(
      isSafariUserAgent(
        "Mozilla/5.0 AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      ),
    ).toBe(false);
    // 沿用旧策略：CriOS 不含字面量 chrome，因此仍归入 Safari/WebKit 拒绝范围。
    expect(
      isSafariUserAgent(
        "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 CriOS/120.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe(true);
  });

  it("仅慢网时显示网络提示，混合硬能力失败时优先设备提示", () => {
    expect(
      capabilityErrorToast(
        new CapabilityError("summer_2022", ["slow-network"]),
      ),
    ).toBe("当前网络环境不适合加载此互动横幅");
    expect(
      capabilityErrorToast(
        new CapabilityError("summer_2022", ["webgl2", "slow-network"]),
      ),
    ).toBe("当前浏览器或设备不支持此互动横幅");
  });

  it("WebGL context 创建抛错时转为能力失败而不是逃逸异常", () => {
    vi.stubGlobal("CSS", { supports: () => true });
    vi.stubGlobal("FontFace", class {});
    vi.stubGlobal("navigator", {
      userAgent: "Chrome/120",
      deviceMemory: 8,
    });
    vi.stubGlobal("document", {
      fonts: {},
      createElement: (tag: string) => {
        if (tag === "canvas") {
          return {
            getContext: () => {
              throw new Error("context blocked");
            },
          };
        }
        if (tag === "video") return { canPlayType: () => "probably" };
        return { attachShadow: () => ({}) };
      },
    });

    expect(checkSeasonalCapabilities("spring_2022").reasons).toContain(
      "webgl2",
    );
  });
});
