import { createRenderer, type Renderer } from "../renderer/Renderer";
import type { BannerRef } from "../types";
import { assertRefNotFailed } from "./loadRefAssets";

export type RenderSessionState =
  | "created"
  | "resolving"
  | "preparing"
  | "running"
  | "failed"
  | "disposed";

export class RenderSession {
  private readonly controller = new AbortController();
  private renderer: Renderer | null = null;
  private readonly styleSnapshot: string | null;
  private currentState: RenderSessionState = "created";
  private teardownComplete = false;
  private runStarted = false;

  constructor(
    public readonly banner: BannerRef,
    public readonly container: HTMLElement,
    private readonly onRuntimeError?: (
      session: RenderSession,
      error: unknown,
    ) => void,
  ) {
    this.styleSnapshot = container.getAttribute("style");
  }

  public get signal(): AbortSignal {
    return this.controller.signal;
  }

  public get state(): RenderSessionState {
    return this.currentState;
  }

  public get isAborted(): boolean {
    return this.controller.signal.aborted;
  }

  public get isActive(): boolean {
    return (
      this.currentState === "resolving" ||
      this.currentState === "preparing" ||
      this.currentState === "running"
    );
  }

  public async run(): Promise<void> {
    if (this.runStarted) {
      throw new Error(
        `[RenderSession] run() may only be called once: ${this.banner.id}`,
      );
    }
    this.runStarted = true;

    try {
      // 必须先于能力检测和动态 import，保证失败 Ref 零 JS/零资产请求。
      assertRefNotFailed(this.banner.id);
      this.throwIfAborted();

      this.currentState = "resolving";
      const renderer = await createRenderer(this.banner.config, this.signal);
      if (this.isAborted) {
        renderer.dispose();
        this.throwIfAborted();
      }
      this.renderer = renderer;

      this.currentState = "preparing";
      await renderer.prepare(this.banner, this.signal);
      this.throwIfAborted();

      renderer.mount(this.container);
      renderer.start(this.handleRuntimeError);
      this.currentState = "running";
    } catch (error) {
      if (this.isAborted) {
        this.currentState = "disposed";
      } else {
        this.currentState = "failed";
      }
      this.teardown();
      throw error;
    }
  }

  public abort(): void {
    if (!this.controller.signal.aborted) {
      this.controller.abort(
        new DOMException("Render session aborted", "AbortError"),
      );
    }
    if (
      this.currentState === "created" ||
      this.currentState === "resolving" ||
      this.currentState === "preparing" ||
      this.currentState === "running"
    ) {
      this.currentState = "disposed";
    }
    this.teardown();
  }

  private throwIfAborted(): void {
    if (!this.isAborted) return;
    throw this.signal.reason ?? new DOMException("Aborted", "AbortError");
  }

  private readonly handleRuntimeError = (error: unknown): void => {
    if (
      this.isAborted ||
      this.currentState !== "running" ||
      this.teardownComplete
    ) {
      return;
    }
    this.currentState = "failed";
    this.teardown();
    this.onRuntimeError?.(this, error);
  };

  private teardown(): void {
    if (this.teardownComplete) return;
    this.teardownComplete = true;
    try {
      this.renderer?.dispose();
    } catch (error) {
      console.warn(
        `[RenderSession] Renderer dispose failed: ${this.banner.id}`,
        error,
      );
    }
    this.renderer = null;
    this.restoreContainerStyle();
  }

  private restoreContainerStyle(): void {
    if (this.styleSnapshot !== null) {
      this.container.setAttribute("style", this.styleSnapshot);
    } else {
      this.container.removeAttribute("style");
    }
  }
}
