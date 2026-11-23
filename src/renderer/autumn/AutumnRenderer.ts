import * as THREE from "three";
import type { AssetMap } from "../../core/asset-map";
import { loadRefAssets } from "../../core/loadRefAssets";
import type { ResourceEntry } from "../../core/preload";
import type { Autumn2022Config, BannerRef } from "../../types";
import { LogoView } from "../LogoView";
import { PreparationScope } from "../preparation-scope";
import type { Renderer, RuntimeErrorHandler } from "../Renderer";
import { RuntimeScope } from "../runtime-scope";
import { AutumnTemplateRepository } from "./AutumnTemplateRepository";
import { ExtensionEventBus } from "./event-bus";
import { AutumnSceneManager } from "./scene";

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

function resourceEntries(config: Autumn2022Config): ResourceEntry[] {
  const entries: ResourceEntry[] = [];
  for (const asset of Object.values(config.assets)) {
    switch (asset.type) {
      case "image":
        entries.push({ type: "image", src: asset.src });
        break;
      case "video":
        entries.push({ type: "video", src: asset.src });
        break;
      case "json":
        entries.push({ type: "json", src: asset.src });
        break;
      case "audio":
      case "model":
        entries.push({ type: "arrayBuffer", src: asset.src });
        break;
    }
  }
  if (config.logo?.src) entries.push({ type: "image", src: config.logo.src });
  return entries;
}

export class AutumnRenderer implements Renderer {
  private readonly runtime = new RuntimeScope();
  private readonly logo = new LogoView();

  private disposed = false;
  private mounted = false;
  private started = false;
  private expanded = false;
  private idlePlaybackDenied = false;
  private banner: BannerRef<Autumn2022Config> | null = null;
  private assets: AssetMap | null = null;
  private templates: AutumnTemplateRepository | null = null;
  private audioListener: THREE.AudioListener | null = null;
  private sceneManager: AutumnSceneManager | null = null;
  private container: HTMLElement | null = null;
  private containerStyleSnapshot: string | null = null;
  private root: HTMLDivElement | null = null;
  private video: HTMLVideoElement | null = null;
  private clickArea: HTMLDivElement | null = null;
  private collapsedHeight = 0;
  private collapsedInlineHeight = "";
  private collapsedInlineMaxHeight = "";
  private transitionTimer: ReturnType<typeof globalThis.setTimeout> | null =
    null;
  private resizeFrame: number | null = null;
  private preparationState: "idle" | "preparing" | "prepared" = "idle";
  private runtimeFailureReported = false;
  private onRuntimeError: RuntimeErrorHandler = (error) => {
    console.error("[AutumnRenderer] Unhandled runtime error", error);
    this.collapse();
  };

  public async prepare(banner: BannerRef, signal: AbortSignal): Promise<void> {
    if (banner.config.type !== "autumn_2022") {
      throw new Error(
        `[AutumnRenderer] Invalid config type: ${banner.config.type}`,
      );
    }
    if (this.preparationState !== "idle") {
      throw new Error("[AutumnRenderer] Renderer already prepared");
    }
    if (this.disposed || signal.aborted) throw abortReason(signal);
    this.preparationState = "preparing";
    const typedBanner = banner as BannerRef<Autumn2022Config>;
    const preparation = new PreparationScope(signal, () => this.disposed);

    try {
      const assets = preparation.own(
        await loadRefAssets(
          typedBanner.id,
          resourceEntries(typedBanner.config),
          signal,
          60_000,
        ),
        (value) => value.dispose(),
      );
      preparation.throwIfInvalid();

      const listener = new THREE.AudioListener();
      preparation.addCleanup(() => {
        listener.removeFromParent();
        try {
          listener.gain.disconnect();
        } catch {
          // The listener may never have been attached.
        }
      });
      const templates = await AutumnTemplateRepository.prepare(
        typedBanner.config,
        assets,
        listener.context,
        preparation,
      );
      preparation.throwIfInvalid();

      this.banner = typedBanner;
      this.assets = assets;
      this.audioListener = listener;
      this.templates = templates;
      preparation.commit();
      this.preparationState = "prepared";
    } catch (error) {
      if (!this.disposed) this.preparationState = "idle";
      throw error;
    } finally {
      preparation.dispose();
    }
  }

  public mount(container: HTMLElement): void {
    if (this.disposed) throw new Error("[AutumnRenderer] Renderer disposed");
    if (this.mounted) throw new Error("[AutumnRenderer] Renderer mounted");
    if (
      !this.assets ||
      !this.banner ||
      !this.templates ||
      !this.audioListener
    ) {
      throw new Error("[AutumnRenderer] Renderer not prepared");
    }
    this.mounted = true;
    this.container = container;
    this.containerStyleSnapshot = container.getAttribute("style");
    container.style.overflow = "hidden";
    container.style.transition = "height 0.6s linear";

    const video = this.assets.takeVideo(
      this.banner.config.assets.collapsedBackgroundVideo.src,
    );
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.disableRemotePlayback = true;
    Object.assign(video.style, {
      position: "absolute",
      top: "0",
      left: "0",
      width: "100%",
      opacity: "1",
      pointerEvents: "none",
      objectFit: "cover",
      objectPosition: "center",
      transform: "translateY(-4%)",
      transition: "transform 0.6s linear",
      zIndex: "0",
    });
    this.video = video;
    container.appendChild(video);

    const root = document.createElement("div");
    root.className = "autumn-banner";
    Object.assign(root.style, {
      position: "absolute",
      top: "50%",
      left: "50%",
      width: "100%",
      minWidth: "1654px",
      transform: "translate(-50%, -50%)",
      zIndex: "1",
    });
    this.root = root;
    container.appendChild(root);

    const clickArea = document.createElement("div");
    clickArea.className = "autumn-entry-hotspot";
    Object.assign(clickArea.style, {
      position: "absolute",
      top: "36%",
      left: "15%",
      width: "85%",
      height: "64%",
      cursor: "pointer",
      zIndex: "2",
    });
    this.clickArea = clickArea;
    container.appendChild(clickArea);
    this.logo.mount(container, this.assets, this.banner);
    this.updateSize();
  }

  public start(onRuntimeError?: RuntimeErrorHandler): void {
    if (this.disposed) return;
    if (!this.mounted) throw new Error("[AutumnRenderer] Renderer not mounted");
    if (this.started) return;
    this.started = true;
    if (onRuntimeError) this.onRuntimeError = onRuntimeError;
    if (this.clickArea) {
      this.runtime.listen(this.clickArea, "click", (event) => {
        if (this.shouldIgnoreEntryClick(event as MouseEvent)) return;
        this.expand();
      });
    }
    this.runtime.listen(window, "resize", () => this.scheduleResize());
    // Firefox 可在首次用户交互后放行视频，但不会重试先前被拒绝的 play()。
    const retryIdlePlayback = (event: Event): void => {
      if (event.isTrusted && this.idlePlaybackDenied) this.playIdleVideo();
    };
    // 冒泡到 document 时，展开按钮已切换场景并清除了重试标记。
    this.runtime.listen(document, "click", retryIdlePlayback);
    this.runtime.listen(document, "keydown", retryIdlePlayback);
    this.playIdleVideo();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTransitionTimer();
    if (this.resizeFrame !== null) {
      this.runtime.cancelAnimationFrame(this.resizeFrame);
      this.resizeFrame = null;
    }
    try {
      this.sceneManager?.dispose();
    } catch (error) {
      console.warn("[AutumnRenderer] Scene manager cleanup failed", error);
    }
    this.sceneManager = null;
    this.runtime.dispose();
    if (this.expanded) {
      this.container?.dispatchEvent(
        new CustomEvent("banner-expand", { detail: false }),
      );
    }
    this.expanded = false;
    this.logo.dispose();
    this.video?.pause();
    this.video?.remove();
    this.root?.remove();
    this.clickArea?.remove();
    try {
      this.templates?.dispose();
    } catch (error) {
      console.warn("[AutumnRenderer] Template cleanup failed", error);
    }
    this.audioListener?.removeFromParent();
    try {
      this.audioListener?.gain.disconnect();
    } catch {
      // Already disconnected during partial teardown.
    }
    this.assets?.dispose();
    if (this.container) {
      if (this.containerStyleSnapshot === null) {
        this.container.removeAttribute("style");
      } else {
        this.container.setAttribute("style", this.containerStyleSnapshot);
      }
    }
    this.sceneManager = null;
    this.templates = null;
    this.audioListener = null;
    this.assets = null;
    this.banner = null;
    this.video = null;
    this.root = null;
    this.clickArea = null;
    this.container = null;
    this.containerStyleSnapshot = null;
  }

  private expand(): void {
    if (
      this.disposed ||
      this.expanded ||
      !this.container ||
      !this.root ||
      !this.video ||
      !this.templates ||
      !this.audioListener
    ) {
      return;
    }
    this.collapsedHeight = this.container.clientHeight;
    this.collapsedInlineHeight = this.container.style.height;
    this.collapsedInlineMaxHeight = this.container.style.maxHeight;
    this.expanded = true;
    this.idlePlaybackDenied = false;
    this.video.pause();
    void this.audioListener.context.resume().catch(() => {});
    this.video.style.transform = "translateY(0%)";
    this.clickArea?.style.setProperty("display", "none");
    this.logo.hide();
    this.container.dispatchEvent(
      new CustomEvent("banner-expand", { detail: true }),
    );
    const height = this.sceneHeight();
    this.container.style.height = `${height}px`;
    this.container.style.maxHeight = `${height}px`;

    this.clearTransitionTimer();
    this.transitionTimer = this.runtime.setTimeout(() => {
      if (
        !this.root ||
        !this.container ||
        !this.templates ||
        !this.audioListener
      ) {
        return;
      }
      try {
        const manager = new AutumnSceneManager(
          this.root,
          this.container,
          this.templates,
          new ExtensionEventBus(),
          this.audioListener,
          (error) => this.reportRuntimeFailure(error),
        );
        manager.onExit = () => this.collapse();
        this.sceneManager = manager;
      } catch (error) {
        this.reportRuntimeFailure(error);
      }
    }, 600);
  }

  private collapse(): void {
    if (this.disposed || !this.expanded || !this.container || !this.video) {
      return;
    }
    this.expanded = false;
    this.sceneManager?.dispose();
    this.sceneManager = null;
    this.container.dispatchEvent(
      new CustomEvent("banner-expand", { detail: false }),
    );
    const collapsedHeight = this.collapsedInlineHeight
      ? this.collapsedHeight
      : this.responsiveCollapsedHeight();
    this.container.style.height = `${collapsedHeight}px`;
    this.video.style.transform = "translateY(-4%)";
    this.clearTransitionTimer();
    this.transitionTimer = this.runtime.setTimeout(() => {
      if (this.disposed) return;
      this.restoreCollapsedInlineSize();
      this.clickArea?.style.removeProperty("display");
      this.logo.show();
      this.playIdleVideo();
    }, 600);
  }

  private playIdleVideo(): void {
    const video = this.video;
    if (!video || this.expanded || this.disposed) return;
    this.idlePlaybackDenied = false;
    if (!video.paused) return;
    void video.play().catch((error: unknown) => {
      if (this.expanded || this.disposed || !video.paused) return;
      if (error instanceof DOMException) {
        if (error.name === "AbortError") return;
        if (error.name === "NotAllowedError") {
          this.idlePlaybackDenied = true;
          return;
        }
      }
      this.reportRuntimeFailure(error);
    });
  }

  private scheduleResize(): void {
    if (this.resizeFrame !== null) {
      this.runtime.cancelAnimationFrame(this.resizeFrame);
    }
    this.resizeFrame = this.runtime.requestAnimationFrame(() => {
      this.resizeFrame = null;
      this.updateSize();
    });
  }

  private updateSize(): void {
    if (!this.root || !this.video) return;
    const height = this.sceneHeight();
    this.root.style.height = `${height}px`;
    this.video.style.height = `${height}px`;
    if (this.expanded && this.container) {
      if (!this.collapsedInlineHeight) {
        this.collapsedHeight = this.responsiveCollapsedHeight();
      }
      this.container.style.height = `${height}px`;
      this.container.style.maxHeight = `${height}px`;
      this.sceneManager?.resize();
    }
  }

  private sceneHeight(): number {
    if (!this.root) return 155;
    return Math.max(this.root.clientWidth * 0.1875, 155);
  }

  private responsiveCollapsedHeight(): number {
    return Math.min(240, Math.max(155, window.innerWidth * 0.09375));
  }

  private reportRuntimeFailure(error: unknown): void {
    if (this.disposed || this.runtimeFailureReported) return;
    this.runtimeFailureReported = true;
    this.onRuntimeError(error);
  }

  private shouldIgnoreEntryClick(event: MouseEvent): boolean {
    const path = event.composedPath();
    if (
      path.some((target) => {
        const classList = (target as HTMLElement).classList;
        return (
          classList?.contains("autumn-banner") ||
          classList?.contains("inner-logo") ||
          (target as HTMLElement).id === "logo"
        );
      })
    ) {
      return true;
    }

    // Logo 本身 pointer-events:none，窄屏下需用几何区域阻止点击穿透。
    const logo = this.container?.querySelector<HTMLElement>("#logo");
    if (!logo) return false;
    const rect = logo.getBoundingClientRect();
    return (
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom
    );
  }

  private restoreCollapsedInlineSize(): void {
    if (!this.container) return;
    if (this.collapsedInlineHeight) {
      this.container.style.height = this.collapsedInlineHeight;
    } else {
      this.container.style.removeProperty("height");
    }
    if (this.collapsedInlineMaxHeight) {
      this.container.style.maxHeight = this.collapsedInlineMaxHeight;
    } else {
      this.container.style.removeProperty("max-height");
    }
  }

  private clearTransitionTimer(): void {
    if (this.transitionTimer === null) return;
    this.runtime.clearTimeout(this.transitionTimer);
    this.transitionTimer = null;
  }
}
