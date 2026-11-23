import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BannerExtension,
  type BannerExtensionContext,
  bannerExtensionRegistry,
  ExtensionHost,
} from "../src/renderer/extensions/core";
import type { Official2021Config } from "../src/types";

function snowConfig(): Official2021Config {
  return {
    type: "official_2021",
    layers: [],
    extensions: {
      snow: {
        assets: {
          snowflake: {
            type: "image",
            src: "extensions/snow/snowflake.png",
          },
        },
      },
    },
  };
}

describe("ExtensionHost ownership", () => {
  afterEach(() => vi.restoreAllMocks());

  it("注册表仅保留 snow 与 petals 轻量叠加扩展", () => {
    expect(Object.keys(bannerExtensionRegistry).sort()).toEqual([
      "petals",
      "snow",
    ]);
  });

  it("prepare 期间 Abort 会立即 dispose 已构造实例", async () => {
    let finishPrepare!: (ready: boolean) => void;
    const prepareResult = new Promise<boolean>((resolve) => {
      finishPrepare = resolve;
    });
    let notifyConstructed!: () => void;
    const constructed = new Promise<void>((resolve) => {
      notifyConstructed = resolve;
    });

    class PreparingExtension implements BannerExtension {
      static latest: PreparingExtension | null = null;
      readonly dispose = vi.fn();

      constructor() {
        PreparingExtension.latest = this;
        notifyConstructed();
      }

      prepare(_context: BannerExtensionContext): Promise<boolean> {
        return prepareResult;
      }

      mount(): void {}
    }

    vi.spyOn(bannerExtensionRegistry, "snow").mockResolvedValue({
      default: PreparingExtension,
    });
    const controller = new AbortController();
    const host = ExtensionHost.fromConfig({
      bannerEl: {} as HTMLElement,
      config: snowConfig(),
      signal: controller.signal,
    });
    expect(host).not.toBeNull();

    const prepareTask = host!.prepare();
    await constructed;
    controller.abort();
    expect(PreparingExtension.latest?.dispose).toHaveBeenCalledTimes(1);

    finishPrepare(false);
    await prepareTask;
    expect(PreparingExtension.latest?.dispose).toHaveBeenCalledTimes(1);
  });

  it("mount 异常会 dispose ready 实例且不向主 Renderer 抛出", async () => {
    class FailingMountExtension implements BannerExtension {
      static latest: FailingMountExtension | null = null;
      readonly dispose = vi.fn();

      constructor() {
        FailingMountExtension.latest = this;
      }

      async prepare(): Promise<boolean> {
        return true;
      }

      mount(): void {
        throw new Error("mount failed");
      }
    }

    vi.spyOn(bannerExtensionRegistry, "snow").mockResolvedValue({
      default: FailingMountExtension,
    });
    const host = ExtensionHost.fromConfig({
      bannerEl: {} as HTMLElement,
      config: snowConfig(),
      signal: new AbortController().signal,
    });

    await host!.prepare();
    await expect(host!.mount()).resolves.toBeUndefined();
    expect(FailingMountExtension.latest?.dispose).toHaveBeenCalledTimes(1);
  });
});
