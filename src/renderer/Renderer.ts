import type { BannerConfig, BannerRef } from "../types";
import { assertSeasonalCapabilities } from "./capabilities";
import { OfficialRenderer } from "./official/OfficialRenderer";
import { SimpleImageRenderer } from "./SimpleImageRenderer";

export type RuntimeErrorHandler = (error: unknown) => void;

export interface Renderer {
  /**
   * 阶段一：纯资产准备阶段
   * - 并行加载图片、Blob 视频、音频等资产（含 Logo 资源）
   * - 绝不执行任何 DOM 操作，不碰目标容器
   * - 响应 AbortSignal，随时可被中止
   */
  prepare(banner: BannerRef, signal: AbortSignal): Promise<void>;

  /**
   * 阶段二：同步原子挂载阶段
   * - 一次性创建全部 DOM 结构插入容器
   * - 多帧图层的全部帧预挂载为兄弟节点
   * - 几何尺寸、基础样式与 LogoView 一次性挂载
   */
  mount(container: HTMLElement): void;

  /**
   * 阶段三：动画与交互启动阶段
   * - 启动 RAF、绑定事件监听、启动物理模拟或交互循环
   */
  start(onRuntimeError?: RuntimeErrorHandler): void;

  /**
   * 阶段四：资源销毁阶段（必须幂等，允许从任意前序阶段安全调用）
   * - 从 DOM 移除渲染节点与 LogoView 节点
   * - 取消 RAF，解绑全部事件监听与计时器
   * - 释放媒体元素、Blob URL 与派生节点
   */
  dispose(): void;
}

/**
 * 主包异步工厂。季节能力通过前不会触发对应动态模块请求。
 */
export async function createRenderer(
  config: BannerConfig,
  signal: AbortSignal,
): Promise<Renderer> {
  throwIfAborted(signal);
  switch (config.type) {
    case "simple-image":
      return new SimpleImageRenderer();
    case "official_2021":
      return new OfficialRenderer();
    case "spring_2022": {
      assertSeasonalCapabilities(config.type);
      throwIfAborted(signal);
      const { SpringRenderer } = await import("./spring/SpringRenderer");
      throwIfAborted(signal);
      return new SpringRenderer();
    }
    case "summer_2022": {
      assertSeasonalCapabilities(config.type);
      throwIfAborted(signal);
      const { SummerRenderer } = await import("./summer/SummerRenderer");
      throwIfAborted(signal);
      return new SummerRenderer();
    }
    case "autumn_2022": {
      assertSeasonalCapabilities(config.type);
      throwIfAborted(signal);
      const { AutumnRenderer } = await import("./autumn/AutumnRenderer");
      throwIfAborted(signal);
      return new AutumnRenderer();
    }
    default:
      throw new Error(
        `[createRenderer] 未知的 Banner 类型: ${(config as { type?: string }).type}`,
      );
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason ?? new DOMException("Aborted", "AbortError");
}
