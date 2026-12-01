import { describe, expect, it } from "vitest";
import {
  CapabilityError,
  capabilityErrorToast,
  isSafariUserAgent,
} from "../src/renderer/capabilities";

describe("seasonal capability policy", () => {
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
});
