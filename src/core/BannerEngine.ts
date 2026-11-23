import {
  CapabilityError,
  capabilityErrorToast,
} from "../renderer/capabilities";
import { store } from "../state/store";
import type { BannerRef } from "../types";
import { RenderSession } from "./RenderSession";

export class BannerEngine {
  private activeSession: RenderSession | null = null;

  /**
   * 播放指定 Banner，显式传入目标舞台容器
   * - 废除两阶段初始化，无持久化 DOM 引用
   * - 基于 RenderSession 实行 RAII 自闭环管理
   */
  public async display(
    container: HTMLElement,
    banner: BannerRef,
  ): Promise<void> {
    // 仅活动会话参与同 Ref 去重；failed/disposed 允许显式重试。
    if (
      this.activeSession?.banner.id === banner.id &&
      this.activeSession.isActive
    ) {
      return;
    }

    // 1. 立即中止并释放旧会话
    this.activeSession?.abort();
    this.activeSession = null;

    // 2. 舞台立即呈现 loading 占位
    container.setAttribute("data-state", "loading");

    // 3. 构建并运行新会话
    const session = new RenderSession(
      banner,
      container,
      (failedSession, error) => {
        if (this.activeSession !== failedSession) return;
        store.markRefFailed(banner.id);
        container.setAttribute("data-state", "failed");
        console.error(`[BannerEngine] 运行期渲染失败: ${banner.id}`, error);
      },
    );
    this.activeSession = session;

    try {
      await session.run();
      if (this.activeSession === session && session.state === "running") {
        container.setAttribute("data-state", "running");
      }
    } catch (error) {
      if (session.isAborted) return;
      // 旧会话的晚到失败不得污染当前舞台、Toast 或失败黑名单。
      if (this.activeSession !== session) return;

      if (error instanceof CapabilityError) {
        store.showToast(capabilityErrorToast(error));
      } else {
        // loadRefAssets 已处理资源异常；其余 import/解析/mount/start 在此兜底。
        store.markRefFailed(banner.id);
      }
      container.setAttribute("data-state", "failed");
      console.error(`[BannerEngine] 渲染失败: ${banner.id}`, error);
    }
  }

  /**
   * 全局清理销毁
   */
  public dispose(): void {
    this.activeSession?.abort();
    this.activeSession = null;
  }
}

/** 全站导出的唯一原生单例 */
export const bannerEngine = new BannerEngine();
export default BannerEngine;
