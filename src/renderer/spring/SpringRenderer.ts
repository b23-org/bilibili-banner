import type { AssetMap } from "../../core/asset-map";
import { loadRefAssets } from "../../core/loadRefAssets";
import type { ResourceEntry } from "../../core/preload";
import type { BannerRef, Spring2022Config } from "../../types";
import { LogoView } from "../LogoView";
import { PreparationScope } from "../preparation-scope";
import type { Renderer } from "../Renderer";
import { RuntimeScope } from "../runtime-scope";
import { BannerGameSpring2022 } from "./core/core-game";
import { SpringAssets } from "./core/spring-assets";

const FONT_KEYS = ["uiFont", "shareTextFont", "shareScoreFont"] as const;
const GUIDE_STORAGE_KEY = "banner_game_2022_spring";
type SpringState =
  | "created"
  | "idle"
  | "transitioning"
  | "playing"
  | "disposed";

function collectResources(config: Spring2022Config): ResourceEntry[] {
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
      case "font":
        entries.push({ type: "arrayBuffer", src: asset.src });
        break;
    }
  }
  if (config.logo?.src) entries.push({ type: "image", src: config.logo.src });
  return entries;
}

export class SpringRenderer implements Renderer {
  private readonly runtime = new RuntimeScope();
  private readonly logoView = new LogoView();
  private state: SpringState = "created";
  private started = false;
  private operationGeneration = 0;
  private assetsMap: AssetMap | null = null;
  private assets: SpringAssets | null = null;
  private banner: BannerRef<Spring2022Config> | null = null;
  private fonts: FontFace[] = [];
  private container: HTMLElement | null = null;
  private containerStyleSnapshot: string | null = null;
  private originalHeight = 0;
  private originalMaxHeight = "";
  private idleVideo: HTMLVideoElement | null = null;
  private transitionVideo: HTMLVideoElement | null = null;
  private clickArea: HTMLDivElement | null = null;
  private pendingGame: BannerGameSpring2022 | null = null;
  private game: BannerGameSpring2022 | null = null;

  public async prepare(banner: BannerRef, signal: AbortSignal): Promise<void> {
    if (banner.config.type !== "spring_2022") {
      throw new Error(`[SpringRenderer] Invalid config: ${banner.config.type}`);
    }
    if (this.assetsMap || this.state === "disposed") {
      throw new Error("[SpringRenderer] Renderer cannot be prepared twice");
    }

    const typedBanner = banner as BannerRef<Spring2022Config>;
    const preparation = new PreparationScope(
      signal,
      () => this.state === "disposed",
    );
    try {
      const map = preparation.own(
        await loadRefAssets(
          typedBanner.id,
          collectResources(typedBanner.config),
          signal,
          60_000,
        ),
        (value) => value.dispose(),
      );
      preparation.throwIfInvalid();

      const fontBuffers = FONT_KEYS.map((key) => {
        const ref = typedBanner.config.assets[key];
        return [key, map.takeArrayBuffer(ref.src)] as const;
      });
      const fontResults = await Promise.allSettled(
        fontBuffers.map(async ([key, buffer]) => {
          preparation.throwIfInvalid();
          const ref = typedBanner.config.assets[key];
          const font = await new FontFace(ref.family, buffer).load();
          preparation.throwIfInvalid();
          document.fonts.add(font);
          preparation.addCleanup(() => document.fonts.delete(font));
          return font;
        }),
      );
      preparation.throwIfInvalid();
      const rejected = fontResults.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (rejected) throw rejected.reason;

      const fonts = fontResults.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      this.banner = typedBanner;
      this.assetsMap = map;
      this.assets = new SpringAssets(map, typedBanner.config);
      this.fonts = fonts;
      preparation.commit();
    } finally {
      preparation.dispose();
    }
  }

  public mount(container: HTMLElement): void {
    if (!this.assetsMap || !this.assets || !this.banner) {
      throw new Error("[SpringRenderer] Renderer is not prepared");
    }
    if (this.state !== "created") {
      throw new Error(`[SpringRenderer] Cannot mount from ${this.state}`);
    }

    this.container = container;
    this.containerStyleSnapshot = container.getAttribute("style");
    this.originalHeight = container.clientHeight;
    this.originalMaxHeight = container.style.maxHeight;
    container.style.overflow = "hidden";
    container.style.transition = "height 1s linear";

    this.idleVideo = this.assets.takeVideo("idleVideo");
    this.transitionVideo = this.assets.takeVideo("transitionVideo");
    this.idleVideo.loop = true;
    this.transitionVideo.loop = false;
    this.styleIdleVideo(this.idleVideo);
    container.appendChild(this.idleVideo);

    const clickArea = document.createElement("div");
    Object.assign(clickArea.style, {
      position: "absolute",
      inset: "0",
      cursor: "pointer",
      zIndex: "2",
    });
    this.clickArea = clickArea;
    container.appendChild(clickArea);
    this.logoView.mount(container, this.assetsMap, this.banner);
    this.state = "idle";
  }

  public start(): void {
    if (
      this.started ||
      this.state !== "idle" ||
      !this.clickArea ||
      !this.idleVideo
    ) {
      return;
    }
    this.started = true;
    this.runtime.listen(this.clickArea, "click", () => {
      void this.enterGame();
    });
    this.idleVideo.play().catch(() => undefined);
  }

  private async enterGame(): Promise<void> {
    if (
      this.state !== "idle" ||
      !this.container ||
      !this.idleVideo ||
      !this.transitionVideo ||
      !this.assets
    ) {
      return;
    }
    this.state = "transitioning";
    const operation = ++this.operationGeneration;
    this.clickArea?.style.setProperty("display", "none");
    this.idleVideo.style.top = "50%";
    this.logoView.hide();
    this.container.dispatchEvent(
      new CustomEvent("banner-expand", { detail: true }),
    );
    const expandedHeight = this.container.clientWidth / (16 / 3);
    this.container.style.height = `${expandedHeight}px`;
    this.container.style.maxHeight = `${expandedHeight}px`;

    let candidateGame: BannerGameSpring2022 | null = null;
    try {
      await this.wait(1000);
      if (!this.isOperationCurrent(operation)) return;

      this.styleTransitionVideo(this.transitionVideo);
      this.container.appendChild(this.transitionVideo);
      const transitionDone = this.playTransition(this.transitionVideo);
      this.idleVideo.pause();
      this.idleVideo.style.display = "none";

      candidateGame = new BannerGameSpring2022(this.container, this.assets);
      this.pendingGame = candidateGame;
      candidateGame.onExitRequested = () => this.exitToIdle();
      candidateGame.init();
      await transitionDone;
      if (!this.isOperationCurrent(operation)) {
        candidateGame.destroy();
        this.pendingGame = null;
        candidateGame = null;
        return;
      }

      this.transitionVideo.remove();
      const game = candidateGame;
      if (!game) throw new Error("[SpringRenderer] Game preparation was lost");
      this.game = game;
      this.pendingGame = null;
      candidateGame = null;
      this.state = "playing";
      if (localStorage.getItem(GUIDE_STORAGE_KEY)) {
        game.focus();
        game.start();
      } else {
        localStorage.setItem(GUIDE_STORAGE_KEY, "1");
        game.showGuide();
        game.renderFirstFrame();
      }
    } catch (error) {
      try {
        candidateGame?.destroy();
      } catch (cleanupError) {
        console.warn("[SpringRenderer] Candidate cleanup failed", cleanupError);
      }
      if (this.pendingGame === candidateGame) this.pendingGame = null;
      if (!this.runtime.disposed) {
        console.error("[SpringRenderer] Failed to enter game", error);
        this.exitToIdle();
      }
    }
  }

  private exitToIdle(): void {
    if (this.state === "idle" || this.state === "disposed" || !this.container)
      return;
    ++this.operationGeneration;
    this.state = "idle";
    this.game?.pause();
    this.container.dispatchEvent(
      new CustomEvent("banner-expand", { detail: false }),
    );
    this.container.style.height = `${this.originalHeight}px`;
    if (this.idleVideo) this.idleVideo.style.top = "40%";

    this.runtime.setTimeout(() => {
      if (this.state !== "idle") return;
      try {
        this.game?.destroy();
      } catch (error) {
        console.warn("[SpringRenderer] Game cleanup failed", error);
      }
      this.game = null;
      this.transitionVideo?.remove();
      if (this.container) {
        this.container.style.maxHeight = this.originalMaxHeight;
      }
      this.logoView.show();
      this.clickArea?.style.removeProperty("display");
      if (this.idleVideo) {
        this.idleVideo.style.removeProperty("display");
        this.idleVideo.play().catch(() => undefined);
      }
    }, 1000);
  }

  private wait(delay: number): Promise<void> {
    const waiter = this.runtime.createWaiter<void>();
    this.runtime.setTimeout(() => waiter.resolve(undefined), delay);
    return waiter.promise;
  }

  private playTransition(video: HTMLVideoElement): Promise<void> {
    const waiter = this.runtime.createWaiter<void>();
    const finish = (): void => {
      removeEnded();
      removeError();
      waiter.resolve(undefined);
    };
    const removeEnded = this.runtime.listen(video, "ended", finish, {
      once: true,
    });
    const removeError = this.runtime.listen(video, "error", finish, {
      once: true,
    });
    video.currentTime = 0;
    video.play().catch(finish);
    return waiter.promise;
  }

  private isOperationCurrent(operation: number): boolean {
    return this.runtime.isCurrent() && operation === this.operationGeneration;
  }

  private styleIdleVideo(video: HTMLVideoElement): void {
    Object.assign(video.style, {
      position: "absolute",
      top: "40%",
      left: "0",
      width: "100%",
      height: "auto",
      transform: "translateY(-50%)",
      objectFit: "cover",
      objectPosition: "center",
      imageRendering: "pixelated",
      zIndex: "1",
      opacity: "1",
      pointerEvents: "none",
      transition: "top 0.6s linear",
    });
  }

  private styleTransitionVideo(video: HTMLVideoElement): void {
    Object.assign(video.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      objectFit: "cover",
      imageRendering: "pixelated",
      zIndex: "10",
      opacity: "1",
      pointerEvents: "none",
    });
  }

  public dispose(): void {
    if (this.state === "disposed") return;
    const wasExpanded =
      this.state === "transitioning" || this.state === "playing";
    this.state = "disposed";
    ++this.operationGeneration;
    this.runtime.dispose();
    if (wasExpanded && this.container) {
      this.container.dispatchEvent(
        new CustomEvent("banner-expand", { detail: false }),
      );
    }
    try {
      this.pendingGame?.destroy();
    } catch (error) {
      console.warn("[SpringRenderer] Pending game cleanup failed", error);
    }
    this.pendingGame = null;
    try {
      this.game?.destroy();
    } catch (error) {
      console.warn("[SpringRenderer] Game cleanup failed", error);
    }
    this.game = null;
    this.logoView.dispose();
    this.clickArea?.remove();
    this.idleVideo?.pause();
    this.idleVideo?.remove();
    this.transitionVideo?.pause();
    this.transitionVideo?.remove();
    for (const font of this.fonts) document.fonts.delete(font);
    this.fonts = [];
    this.assetsMap?.dispose();
    this.assetsMap = null;
    this.assets = null;
    if (this.container) {
      if (this.containerStyleSnapshot === null)
        this.container.removeAttribute("style");
      else this.container.setAttribute("style", this.containerStyleSnapshot);
    }
    this.container = null;
    this.banner = null;
    this.idleVideo = null;
    this.transitionVideo = null;
    this.clickArea = null;
  }
}

export default SpringRenderer;
