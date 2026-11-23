import * as THREE from "three";
import type { AssetMap } from "../../core/asset-map";
import { loadRefAssets } from "../../core/loadRefAssets";
import type { ResourceEntry } from "../../core/preload";
import type {
  BannerRef,
  Summer2022Assets,
  Summer2022Config,
} from "../../types";
import { LogoView } from "../LogoView";
import { PreparationScope } from "../preparation-scope";
import type { Renderer } from "../Renderer";
import { RuntimeScope } from "../runtime-scope";
import { advanceTelevision, type TelevisionVideoKey } from "./television-state";

const VIDEO_KEYS = [
  "emptyBackgroundVideo",
  "character22GamingVideo",
  "gameScreenVideo",
  "character33ReadingIdleVideo",
  "character33PutDownPhoneVideo",
  "character33PickupPhoneVideo",
  "character33FlipBookVideo",
  "character33RubEyesVideo",
  "rainGatherVideo",
  "rainFallVideo",
] as const satisfies readonly (keyof Summer2022Assets)[];

const IMAGE_KEYS = [
  "decorationBackgroundImage",
  "sceneBackgroundImage",
  "screenBlinkImage",
  "phoneBackgroundImage",
  "volumeOnImage",
  "volumeMutedImage",
] as const satisfies readonly (keyof Summer2022Assets)[];

const AUDIO_KEYS = [
  "backgroundAudio",
  "flipBookAudio",
  "rubEyesAudio",
  "pickupPhoneAudio",
  "putDownPhoneAudio",
] as const satisfies readonly (keyof Summer2022Assets)[];

type VideoKey = (typeof VIDEO_KEYS)[number];
type ImageKey = (typeof IMAGE_KEYS)[number];
type AudioKey = (typeof AUDIO_KEYS)[number];
type PhoneState = 0 | 1 | 2;

interface PeriodicVideoState {
  readonly video: HTMLVideoElement;
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  readonly period: number;
  elapsed: number;
  lastTime: number;
}

const BLINK_SEQUENCE = [
  80, 160, 240, 320, 400, 480, 920, 960, 1040, 1120, 1200, 1280, 1360, 1440,
  5440, 5520,
] as const;

const GAME_URL =
  "https://www.bilibili.com/blackboard/fe/activity-HQjQSdd3L8.html";

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

function resourceEntries(config: Summer2022Config): ResourceEntry[] {
  const entries: ResourceEntry[] = [];
  for (const asset of Object.values(config.assets)) {
    switch (asset.type) {
      case "image":
        entries.push({ type: "image", src: asset.src });
        break;
      case "video":
        entries.push({ type: "video", src: asset.src });
        break;
      case "audio":
        entries.push({ type: "arrayBuffer", src: asset.src });
        break;
    }
  }
  if (config.logo?.src) {
    entries.push({ type: "image", src: config.logo.src });
  }
  return entries;
}

function stopAudio(audio: THREE.Audio | null | undefined): void {
  if (!audio) return;
  try {
    if (audio.isPlaying) audio.stop();
  } catch {
    // The Web Audio source may already have ended or been disconnected.
  }
}

function playAudio(audio: THREE.Audio | null | undefined): void {
  if (!audio) return;
  try {
    if (audio.isPlaying) audio.stop();
    audio.play();
  } catch {
    // A suspended AudioContext is resumed by the next user gesture.
  }
}

function disconnectAudio(audio: THREE.Audio): void {
  stopAudio(audio);
  try {
    audio.disconnect();
  } catch {
    // Disconnect is best-effort because Three may already have detached it.
  }
  try {
    audio.getOutput().disconnect();
  } catch {
    // The per-audio gain may already be detached from the borrowed listener.
  }
}

function disposeGpuResource(resource: { dispose(): void }): void {
  try {
    resource.dispose();
  } catch (error) {
    console.warn("[SummerRenderer] GPU resource cleanup failed", error);
  }
}

export class SummerRenderer implements Renderer {
  private readonly runtime = new RuntimeScope();
  private readonly logoView = new LogoView();

  private disposed = false;
  private mounted = false;
  private started = false;
  private banner: BannerRef<Summer2022Config> | null = null;
  private assets: AssetMap | null = null;
  private audioListener: THREE.AudioListener | null = null;
  private readonly imageTextures = new Map<ImageKey, THREE.Texture>();
  private readonly audioBuffers = new Map<AudioKey, AudioBuffer>();

  private container: HTMLElement | null = null;
  private containerStyleSnapshot: string | null = null;
  private root: HTMLDivElement | null = null;
  private clickHotspot: HTMLDivElement | null = null;
  private gameArea: HTMLDivElement | null = null;
  private phoneArea: HTMLDivElement | null = null;
  private closeButton: HTMLButtonElement | null = null;
  private phonePanel: HTMLDivElement | null = null;
  private phoneBody: HTMLDivElement | null = null;
  private muteButton: HTMLButtonElement | null = null;
  private volumeOnImage: HTMLImageElement | null = null;
  private volumeMutedImage: HTMLImageElement | null = null;
  private volumeInput: HTMLInputElement | null = null;
  private volumeStyle: HTMLStyleElement | null = null;

  private scene: THREE.Scene | null = null;
  private camera: THREE.OrthographicCamera | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private televisionMesh: THREE.Mesh<
    THREE.PlaneGeometry,
    THREE.MeshBasicMaterial
  > | null = null;
  private blinkMesh: THREE.Mesh<
    THREE.PlaneGeometry,
    THREE.MeshBasicMaterial
  > | null = null;
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly videoTextures = new Map<VideoKey, THREE.VideoTexture>();
  private readonly videoMeshes = new Set<
    THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
  >();
  private readonly periodicVideos: PeriodicVideoState[] = [];

  private readonly videos = new Map<VideoKey, HTMLVideoElement>();
  private readonly audios = new Map<AudioKey, THREE.Audio>();
  private readonly videoAudio = new Map<VideoKey, AudioKey>();

  private originalHeight = 0;
  private expanded = false;
  private extendTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private resizeRaf: number | null = null;

  private currentTvKey: VideoKey = "character33ReadingIdleVideo";
  private readingLoopCount = 5;
  private phoneState: PhoneState = 0;
  private phoneGeneration = 0;
  private removePickupEnded: (() => void) | null = null;
  private tvGeneration = 0;
  private backgroundAudioPaused = false;

  private blinkElapsed = 0;
  private blinkIndex = 0;
  private blinkLastTime = 0;
  private lastRenderTime = 0;

  public async prepare(banner: BannerRef, signal: AbortSignal): Promise<void> {
    if (banner.config.type !== "summer_2022") {
      throw new Error(
        `[SummerRenderer] Invalid config type: ${banner.config.type}`,
      );
    }
    if (this.assets || this.banner) {
      throw new Error("[SummerRenderer] Renderer is already prepared");
    }
    if (this.disposed || signal.aborted) throw abortError(signal);

    const typedBanner = banner as BannerRef<Summer2022Config>;
    const preparation = new PreparationScope(signal, () => this.disposed);

    try {
      const assetMap = preparation.own(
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
          // The listener may never have been connected to a camera.
        }
      });

      const textures = new Map<ImageKey, THREE.Texture>();
      for (const key of IMAGE_KEYS) {
        const texture = new THREE.Texture(
          assetMap.getImage(typedBanner.config.assets[key].src),
        );
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.needsUpdate = true;
        textures.set(key, texture);
        preparation.addCleanup(() => texture.dispose());
      }

      const encodedAudio = new Map<AudioKey, ArrayBuffer>();
      for (const key of AUDIO_KEYS) {
        encodedAudio.set(
          key,
          assetMap.takeArrayBuffer(typedBanner.config.assets[key].src),
        );
      }

      const decodedResults = await Promise.allSettled(
        AUDIO_KEYS.map(async (key) => {
          preparation.throwIfInvalid();
          const encoded = encodedAudio.get(key);
          if (!encoded)
            throw new Error(`[SummerRenderer] Missing audio: ${key}`);
          const decoded = await listener.context.decodeAudioData(encoded);
          preparation.throwIfInvalid();
          return [key, decoded] as const;
        }),
      );
      preparation.throwIfInvalid();

      const failedDecode = decodedResults.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (failedDecode) throw failedDecode.reason;

      const buffers = new Map<AudioKey, AudioBuffer>();
      for (const result of decodedResults) {
        if (result.status === "fulfilled") {
          buffers.set(result.value[0], result.value[1]);
        }
      }

      preparation.throwIfInvalid();
      this.banner = typedBanner;
      this.assets = assetMap;
      this.audioListener = listener;
      for (const [key, texture] of textures) {
        this.imageTextures.set(key, texture);
      }
      for (const [key, buffer] of buffers) {
        this.audioBuffers.set(key, buffer);
      }
      preparation.commit();
    } finally {
      preparation.dispose();
    }
  }

  public mount(container: HTMLElement): void {
    if (this.disposed) throw new Error("[SummerRenderer] Renderer is disposed");
    if (this.mounted) throw new Error("[SummerRenderer] Renderer is mounted");
    if (!this.assets || !this.banner || !this.audioListener) {
      throw new Error("[SummerRenderer] Renderer is not prepared");
    }

    this.mounted = true;
    this.container = container;
    this.containerStyleSnapshot = container.getAttribute("style");
    this.originalHeight = container.clientHeight;
    container.style.overflow = "hidden";
    container.style.transition = "height 0.6s linear";

    this.createRoot();
    this.createScene();
    this.createAudioObjects();
    this.createControls();
    this.logoView.mount(container, this.assets, this.banner);
    this.updateSizeNow();
  }

  public start(): void {
    if (this.disposed) return;
    if (!this.mounted)
      throw new Error("[SummerRenderer] Renderer is not mounted");
    if (this.started) return;
    this.started = true;

    this.bindRuntimeEvents();

    const empty = this.video("emptyBackgroundVideo");
    const gaming = this.video("character22GamingVideo");
    const gameScreen = this.video("gameScreenVideo");
    empty.loop = true;
    gaming.loop = true;
    gameScreen.loop = true;

    this.safePlay(empty);
    this.safePlay(gaming);
    this.safePlay(gameScreen);
    this.safePlay(this.video("character33ReadingIdleVideo"));
    this.startRenderLoop();
  }

  private createRoot(): void {
    if (!this.container) return;
    const root = document.createElement("div");
    root.className = "summer-banner-renderer";
    Object.assign(root.style, {
      position: "absolute",
      top: "75%",
      left: "50%",
      width: "100%",
      minWidth: "1654px",
      transform: "translate(-50%, -50%)",
      transition: "top 0.6s linear",
      zIndex: "1",
    });
    this.root = root;
    this.container.appendChild(root);

    for (const key of VIDEO_KEYS) {
      const video = this.assets!.getVideo(this.assetSrc(key));
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      // preloadResources uses a loop-friendly media default. Summer's TV,
      // phone and rain clips rely on ended, so opt every clip out first.
      video.loop = false;
      this.videos.set(key, video);
    }
  }

  private createScene(): void {
    if (!this.root || !this.audioListener) return;

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-960, 960, 180, -180, 1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.add(this.audioListener);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(1920, 360);
    renderer.setClearColor(0x000000, 0);
    Object.assign(renderer.domElement.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
    });
    this.root.appendChild(renderer.domElement);

    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;

    for (const key of VIDEO_KEYS) {
      const texture = new THREE.VideoTexture(this.video(key));
      texture.colorSpace = THREE.SRGBColorSpace;
      this.videoTextures.set(key, texture);
    }

    let order = 0;
    this.periodicVideos.push(
      this.createPeriodicVideo(
        "rainGatherVideo",
        3600,
        50,
        240,
        160,
        20,
        order++,
      ),
      this.createPeriodicVideo("rainFallVideo", 2000, 30, 220, 30, 70, order++),
    );

    scene.add(
      this.createMesh(
        this.texture("decorationBackgroundImage"),
        1920,
        360,
        0,
        0,
        order++,
      ),
      this.createMesh(
        this.videoTexture("emptyBackgroundVideo"),
        1920,
        360,
        0,
        0,
        order++,
      ),
      this.createMesh(
        this.videoTexture("gameScreenVideo"),
        96,
        48,
        735,
        60,
        order++,
      ),
      this.createMesh(
        this.texture("sceneBackgroundImage"),
        1920,
        360,
        0,
        0,
        order++,
      ),
      this.createMesh(
        this.videoTexture("character22GamingVideo"),
        200,
        265,
        550,
        -2.5,
        order++,
      ),
    );

    this.televisionMesh = this.createMesh(
      this.videoTexture("character33ReadingIdleVideo"),
      520,
      360,
      -140,
      0,
      order++,
    );
    scene.add(this.televisionMesh);

    this.blinkMesh = this.createMesh(
      this.texture("screenBlinkImage"),
      1920,
      360,
      0,
      0,
      order,
    );
    scene.add(this.blinkMesh);
  }

  private createMesh(
    texture: THREE.Texture,
    width: number,
    height: number,
    x: number,
    y: number,
    renderOrder: number,
  ): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
    const geometry = new THREE.PlaneGeometry(width, height);
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, 0);
    mesh.renderOrder = renderOrder;
    this.geometries.add(geometry);
    this.materials.add(material);
    if (texture instanceof THREE.VideoTexture) this.videoMeshes.add(mesh);
    return mesh;
  }

  private createPeriodicVideo(
    key: VideoKey,
    period: number,
    width: number,
    height: number,
    xPos: number,
    yPos: number,
    renderOrder: number,
  ): PeriodicVideoState {
    const mesh = this.createMesh(
      this.videoTexture(key),
      width,
      height,
      -960 + xPos + width / 2,
      180 - yPos - height / 2,
      renderOrder,
    );
    this.scene!.add(mesh);
    return {
      video: this.video(key),
      mesh,
      period,
      elapsed: 0,
      lastTime: 0,
    };
  }

  private createAudioObjects(): void {
    if (!this.audioListener) return;
    const rawVolume = Number.parseFloat(
      localStorage.getItem("banner_audio_volume") ?? "",
    );
    const volume = Number.isNaN(rawVolume)
      ? 0.5
      : Math.max(0, Math.min(1, rawVolume));
    this.backgroundAudioPaused =
      localStorage.getItem("banner_audio_paused") === "1";

    for (const key of AUDIO_KEYS) {
      const buffer = this.audioBuffers.get(key);
      if (!buffer) throw new Error(`[SummerRenderer] Missing buffer: ${key}`);
      const audio = new THREE.Audio(this.audioListener);
      audio.setBuffer(buffer);
      audio.setVolume(volume);
      this.audios.set(key, audio);
    }
    this.audio("backgroundAudio").setLoop(true);

    this.videoAudio.set("character33FlipBookVideo", "flipBookAudio");
    this.videoAudio.set("character33RubEyesVideo", "rubEyesAudio");
    this.videoAudio.set("character33PickupPhoneVideo", "pickupPhoneAudio");
    this.videoAudio.set("character33PutDownPhoneVideo", "putDownPhoneAudio");
  }

  private createControls(): void {
    if (!this.root || !this.container || !this.assets) return;

    const gameArea = document.createElement("div");
    Object.assign(gameArea.style, {
      position: "absolute",
      left: "85%",
      top: "18%",
      width: "7.5%",
      height: "32%",
      cursor: "pointer",
      display: "none",
    });
    this.gameArea = gameArea;
    this.root.appendChild(gameArea);

    const phoneArea = document.createElement("div");
    Object.assign(phoneArea.style, {
      position: "absolute",
      left: "30%",
      top: "40%",
      width: "10%",
      height: "60%",
      cursor: "pointer",
      display: "none",
    });
    this.phoneArea = phoneArea;
    this.root.appendChild(phoneArea);

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "关闭互动横幅");
    Object.assign(closeButton.style, {
      position: "absolute",
      right: "24px",
      top: "24px",
      width: "36px",
      height: "36px",
      padding: "0",
      border: "0",
      borderRadius: "4px",
      backgroundColor: "#ccc",
      mixBlendMode: "overlay",
      cursor: "pointer",
      display: "none",
      justifyContent: "center",
      alignItems: "center",
      zIndex: "12",
    });
    const closeIcon = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "svg",
    );
    closeIcon.setAttribute("viewBox", "0 0 24 24");
    closeIcon.setAttribute("fill", "none");
    closeIcon.setAttribute("stroke", "white");
    closeIcon.setAttribute("stroke-width", "3.5");
    closeIcon.setAttribute("stroke-linecap", "round");
    closeIcon.setAttribute("stroke-linejoin", "round");
    closeIcon.setAttribute("aria-hidden", "true");
    closeIcon.innerHTML =
      '<line x1="21" y1="3" x2="3" y2="21"></line><line x1="3" y1="3" x2="21" y2="21"></line>';
    Object.assign(closeIcon.style, {
      width: "32px",
      height: "32px",
      pointerEvents: "none",
    });
    closeButton.appendChild(closeIcon);
    this.closeButton = closeButton;
    this.container.appendChild(closeButton);

    const phonePanel = document.createElement("div");
    Object.assign(phonePanel.style, {
      position: "absolute",
      inset: "0",
      overflow: "hidden",
      display: "none",
      zIndex: "10",
      cursor: "pointer",
    });
    this.phonePanel = phonePanel;
    this.root.appendChild(phonePanel);

    const phoneBody = document.createElement("div");
    Object.assign(phoneBody.style, {
      position: "absolute",
      bottom: "-100%",
      left: "40%",
      width: "20%",
      height: "98.75%",
      transition: "bottom 0.6s ease-in-out",
      cursor: "default",
    });
    this.phoneBody = phoneBody;
    phonePanel.appendChild(phoneBody);

    const phoneBackground = this.assets.takeImage(
      this.assetSrc("phoneBackgroundImage"),
    );
    phoneBackground.alt = "";
    phoneBackground.draggable = false;
    Object.assign(phoneBackground.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      objectFit: "contain",
      objectPosition: "bottom",
      pointerEvents: "none",
    });
    phoneBody.appendChild(phoneBackground);

    const muteButton = document.createElement("button");
    muteButton.type = "button";
    muteButton.setAttribute("aria-label", "切换背景音乐");
    Object.assign(muteButton.style, {
      position: "absolute",
      top: "33%",
      left: "45%",
      width: "12%",
      height: "12%",
      padding: "0",
      border: "0",
      background: "transparent",
      cursor: "pointer",
    });

    const volumeOn = this.assets.takeImage(this.assetSrc("volumeOnImage"));
    const volumeMuted = this.assets.takeImage(
      this.assetSrc("volumeMutedImage"),
    );
    for (const image of [volumeOn, volumeMuted]) {
      image.alt = "";
      image.draggable = false;
      Object.assign(image.style, {
        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        objectFit: "contain",
        pointerEvents: "none",
      });
      muteButton.appendChild(image);
    }
    this.volumeOnImage = volumeOn;
    this.volumeMutedImage = volumeMuted;
    this.muteButton = muteButton;
    this.syncVolumeIcon();
    phoneBody.appendChild(muteButton);

    const volumeInput = document.createElement("input");
    volumeInput.type = "range";
    volumeInput.className = "summer-2022-volume";
    const backgroundAudio = this.audio("backgroundAudio");
    volumeInput.value = `${Math.round(backgroundAudio.getVolume() * 100)}`;
    this.volumeInput = volumeInput;
    phoneBody.appendChild(volumeInput);

    const style = document.createElement("style");
    style.textContent =
      "input.summer-2022-volume[type=range]{-webkit-appearance:none;background:transparent;position:absolute;width:36%;top:83%;left:32%;margin:0}" +
      "input.summer-2022-volume[type=range]:focus{outline:none}" +
      "input.summer-2022-volume[type=range]::-webkit-slider-runnable-track{width:100%;height:8px;cursor:pointer;background:#004a87;border-radius:4px}" +
      "input.summer-2022-volume[type=range]::-webkit-slider-thumb{border:4px solid #fff;height:24px;width:24px;border-radius:50%;background:#004a87;cursor:pointer;-webkit-appearance:none;margin-top:-8px}" +
      "input.summer-2022-volume[type=range]::-moz-range-track{width:100%;height:8px;cursor:pointer;background:#004a87;border-radius:4px}" +
      "input.summer-2022-volume[type=range]::-moz-range-thumb{border:4px solid #fff;height:24px;width:24px;border-radius:50%;background:#004a87;cursor:pointer}";
    this.volumeStyle = style;
    document.head.appendChild(style);

    const clickHotspot = document.createElement("div");
    clickHotspot.className = "summer-banner-click-hotspot";
    Object.assign(clickHotspot.style, {
      position: "absolute",
      top: "36%",
      left: "15%",
      width: "85%",
      height: "64%",
      cursor: "pointer",
      zIndex: "11",
    });
    this.clickHotspot = clickHotspot;
    this.container.appendChild(clickHotspot);
  }

  private bindRuntimeEvents(): void {
    if (
      !this.container ||
      !this.clickHotspot ||
      !this.gameArea ||
      !this.phoneArea ||
      !this.closeButton ||
      !this.phonePanel ||
      !this.phoneBody ||
      !this.muteButton ||
      !this.volumeInput
    ) {
      throw new Error("[SummerRenderer] Controls are not mounted");
    }

    this.runtime.listen(window, "resize", () => this.scheduleResize());
    this.runtime.listen(document, "visibilitychange", () =>
      this.handleVisibilityChange(),
    );
    this.runtime.listen(this.clickHotspot, "click", () => this.expandBanner());
    this.runtime.listen(this.gameArea, "click", () => {
      if (this.expanded) window.open(GAME_URL);
    });
    this.runtime.listen(this.phoneArea, "click", () => this.pickupPhone());
    this.runtime.listen(this.closeButton, "click", () => this.exitExpanded());
    this.runtime.listen(this.muteButton, "click", () =>
      this.toggleBackgroundAudio(),
    );
    this.runtime.listen(this.phonePanel, "click", (event) => {
      if (event.target === this.phonePanel) this.putDownPhone();
    });
    this.runtime.listen(this.phoneBody, "transitionend", (event) => {
      if (
        (event as TransitionEvent).propertyName === "bottom" &&
        this.phoneBody?.style.bottom === "-100%"
      ) {
        this.phonePanel?.style.setProperty("display", "none");
      }
    });
    this.runtime.listen(this.volumeInput, "change", () => {
      const value = Math.max(
        0,
        Math.min(1, Number(this.volumeInput!.value) / 100),
      );
      for (const audio of this.audios.values()) audio.setVolume(value);
      localStorage.setItem("banner_audio_volume", value.toString());
    });

    for (const state of this.periodicVideos) {
      this.runtime.listen(state.video, "ended", () => {
        state.mesh.visible = false;
      });
    }

    for (const key of [
      "character33ReadingIdleVideo",
      "character33FlipBookVideo",
      "character33RubEyesVideo",
      "character33PutDownPhoneVideo",
    ] as const) {
      this.runtime.listen(this.video(key), "ended", (event) => {
        if (event.currentTarget === this.video(this.currentTvKey)) {
          this.handleTelevisionEnded();
        }
      });
    }
  }

  private startRenderLoop(): void {
    const tick = (time: number): void => {
      if (!this.runtime.isCurrent()) return;
      this.runtime.requestAnimationFrame(tick);
      if (this.lastRenderTime + 28.57 > time) return;

      this.updateBlink(time);
      for (const state of this.periodicVideos) {
        this.updatePeriodicVideo(state, time);
      }
      this.renderScene();
      this.lastRenderTime = time;
    };
    this.runtime.requestAnimationFrame(tick);
  }

  private renderScene(): void {
    if (!this.renderer || !this.scene || !this.camera) return;
    const waitingMeshes: Array<
      THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
    > = [];
    for (const mesh of this.videoMeshes) {
      if (!mesh.visible) continue;
      const texture = mesh.material.map as THREE.VideoTexture;
      const video = texture.image as HTMLVideoElement;
      // metadata 不代表已有解码帧；seek 也会暂时丢失当前帧。
      // 此时不能让 Three.js 上传尚未就绪的视频或采样不完整的纹理。
      if (
        video.seeking ||
        video.readyState < video.HAVE_CURRENT_DATA ||
        video.videoWidth <= 0 ||
        video.videoHeight <= 0
      ) {
        mesh.visible = false;
        waitingMeshes.push(mesh);
      } else if (texture.version === 0) {
        // 首帧可能早于 VideoTexture 的 requestVideoFrameCallback 注册。
        texture.needsUpdate = true;
      }
    }
    try {
      this.renderer.render(this.scene, this.camera);
    } finally {
      // 仅跳过本次绘制，不改变雨滴、电话等互动维护的可见性状态。
      for (const mesh of waitingMeshes) mesh.visible = true;
    }
  }

  private updateBlink(time: number): void {
    if (!this.blinkMesh) return;
    this.blinkElapsed += time - this.blinkLastTime;
    const cycle = BLINK_SEQUENCE[BLINK_SEQUENCE.length - 1];
    if (this.blinkElapsed > cycle) {
      this.blinkElapsed = 0;
      this.blinkIndex = 0;
      this.blinkMesh.visible = true;
    } else if (this.blinkElapsed > BLINK_SEQUENCE[this.blinkIndex]) {
      this.blinkIndex += 1;
      this.blinkMesh.visible = this.blinkIndex % 2 === 0;
    }
    this.blinkLastTime = time;
  }

  private updatePeriodicVideo(state: PeriodicVideoState, time: number): void {
    state.elapsed += time - state.lastTime;
    if (state.elapsed > state.period) {
      state.elapsed = 0;
      state.mesh.visible = true;
      state.video.currentTime = 0;
      this.safePlay(state.video);
    }
    state.lastTime = time;
  }

  private handleTelevisionEnded(): void {
    if (!this.runtime.isCurrent()) return;
    const previousKey = this.currentTvKey;
    const nextState = advanceTelevision(
      {
        current: this.currentTvKey as TelevisionVideoKey,
        readingLoopCount: this.readingLoopCount,
      },
      Math.random(),
    );
    if (previousKey !== "character33ReadingIdleVideo") this.phoneState = 0;
    this.currentTvKey = nextState.current;
    this.readingLoopCount = nextState.readingLoopCount;

    const transition = ++this.tvGeneration;
    const nextKey = this.currentTvKey;
    const next = this.video(nextKey);
    next.currentTime = 0;
    this.safePlayThenFrame(next, () => {
      if (transition !== this.tvGeneration || this.currentTvKey !== nextKey)
        return;
      if (previousKey === nextKey) return;

      if (this.televisionMesh) {
        this.televisionMesh.material.map = this.videoTexture(nextKey);
      }
      this.stopMappedAudio(previousKey);
      if (this.expanded) this.playMappedAudio(nextKey);
      if (previousKey !== "character33ReadingIdleVideo") {
        const previous = this.video(previousKey);
        previous.currentTime = 0;
        previous.pause();
      }
    });
  }

  private pickupPhone(): void {
    if (!this.expanded || this.phoneState !== 0) return;
    this.phoneState = 1;
    const phoneToken = ++this.phoneGeneration;
    const transition = ++this.tvGeneration;

    const previousKey = this.currentTvKey;
    const previous = this.video(previousKey);
    previous.pause();
    previous.currentTime = 0;
    this.stopMappedAudio(previousKey);

    const pickupKey: VideoKey = "character33PickupPhoneVideo";
    this.currentTvKey = pickupKey;
    const pickup = this.video(pickupKey);
    pickup.currentTime = 0;
    this.removePickupEnded?.();
    this.removePickupEnded = this.runtime.listen(
      pickup,
      "ended",
      () => {
        this.removePickupEnded?.();
        this.removePickupEnded = null;
        this.handlePickupEnded(phoneToken);
      },
      { once: true },
    );
    this.safePlayThenFrame(pickup, () => {
      if (
        phoneToken !== this.phoneGeneration ||
        transition !== this.tvGeneration ||
        !this.expanded ||
        this.currentTvKey !== pickupKey
      ) {
        return;
      }
      this.playMappedAudio(pickupKey);
      if (this.televisionMesh) {
        this.televisionMesh.material.map = this.videoTexture(pickupKey);
      }
    });
  }

  private handlePickupEnded(phoneToken: number): void {
    if (
      !this.runtime.isCurrent() ||
      phoneToken !== this.phoneGeneration ||
      !this.expanded ||
      this.phoneState !== 1 ||
      this.currentTvKey !== "character33PickupPhoneVideo" ||
      !this.phonePanel ||
      !this.phoneBody
    ) {
      return;
    }

    this.phoneState = 2;
    this.phonePanel.style.removeProperty("display");
    void this.phonePanel.offsetHeight;
    this.runtime.requestAnimationFrame(() => {
      if (
        phoneToken === this.phoneGeneration &&
        this.expanded &&
        this.phoneState === 2
      ) {
        this.phoneBody?.style.setProperty("bottom", "0%");
      }
    });
  }

  private putDownPhone(): boolean {
    if (this.phoneState !== 2 || !this.phoneBody) return false;
    this.phoneState = 1;
    const token = ++this.phoneGeneration;
    const transition = ++this.tvGeneration;
    this.phoneBody.style.setProperty("bottom", "-100%");

    const previousKey = this.currentTvKey;
    const putDownKey: VideoKey = "character33PutDownPhoneVideo";
    const putDown = this.video(putDownKey);

    this.safePlayThenFrame(putDown, () => {
      if (
        token !== this.phoneGeneration ||
        transition !== this.tvGeneration ||
        this.phoneState !== 1
      ) {
        return;
      }

      putDown.currentTime = 0;
      this.currentTvKey = putDownKey;
      const previous = this.video(previousKey);
      previous.pause();
      previous.currentTime = 0;
      this.stopMappedAudio(previousKey);
      if (this.expanded) this.playMappedAudio(putDownKey);
      if (this.televisionMesh) {
        this.televisionMesh.material.map = this.videoTexture(putDownKey);
      }
    });
    return true;
  }

  private cancelPendingPhone(): void {
    ++this.phoneGeneration;
    ++this.tvGeneration;
    this.removePickupEnded?.();
    this.removePickupEnded = null;
    this.phoneState = 0;
    this.phonePanel?.style.setProperty("display", "none");
    this.phoneBody?.style.setProperty("bottom", "-100%");

    if (
      this.currentTvKey === "character33PickupPhoneVideo" ||
      this.currentTvKey === "character33PutDownPhoneVideo"
    ) {
      const current = this.video(this.currentTvKey);
      current.pause();
      current.currentTime = 0;
      this.stopMappedAudio(this.currentTvKey);
      this.currentTvKey = "character33ReadingIdleVideo";
      const idle = this.video(this.currentTvKey);
      idle.currentTime = 0;
      this.safePlay(idle);
      if (this.televisionMesh) {
        this.televisionMesh.material.map = this.videoTexture(this.currentTvKey);
      }
    }
  }

  private expandBanner(): void {
    if (this.expanded || !this.container || !this.root || !this.clickHotspot) {
      return;
    }
    this.expanded = true;

    // User activation starts resume, while the official 600 ms layout and
    // control transition proceeds independently. BGM starts with the controls.
    void this.resumeAudioContext();

    this.container.dispatchEvent(
      new CustomEvent("banner-expand", { detail: true }),
    );
    this.logoView.hide();
    this.clickHotspot.style.setProperty("display", "none");

    const targetHeight = this.container.clientWidth * (3 / 16);
    this.container.style.height = `${targetHeight}px`;
    this.container.style.maxHeight = `${targetHeight}px`;
    this.root.style.top = "50%";

    this.clearExtendTimer();
    this.extendTimer = this.runtime.setTimeout(() => {
      this.extendTimer = null;
      this.toggleExtendedControls(true);
    }, 600);
  }

  private exitExpanded(): void {
    if (!this.expanded) return;
    const completingPutDown = this.phoneState === 2 && this.putDownPhone();
    if (!completingPutDown && this.phoneState === 1) {
      this.cancelPendingPhone();
    }
    this.collapseBanner();
  }

  private collapseBanner(): void {
    if (!this.container || !this.root || !this.clickHotspot) return;
    this.expanded = false;
    this.container.dispatchEvent(
      new CustomEvent("banner-expand", { detail: false }),
    );
    this.toggleExtendedControls(false);
    this.container.style.height = `${this.originalHeight}px`;
    this.root.style.top = "80%";

    this.clearExtendTimer();
    this.extendTimer = this.runtime.setTimeout(() => {
      this.extendTimer = null;
      this.logoView.show();
      this.clickHotspot?.style.removeProperty("display");
      if (this.container) this.container.style.maxHeight = "240px";
    }, 600);
  }

  private toggleExtendedControls(show: boolean): void {
    const controls = [this.gameArea, this.phoneArea];
    if (show) {
      for (const control of controls) control?.style.removeProperty("display");
      if (this.closeButton) this.closeButton.style.display = "flex";
      if (!this.backgroundAudioPaused) playAudio(this.audio("backgroundAudio"));
      return;
    }

    for (const control of controls)
      control?.style.setProperty("display", "none");
    this.closeButton?.style.setProperty("display", "none");
    this.audio("backgroundAudio").pause();
  }

  private toggleBackgroundAudio(): void {
    this.backgroundAudioPaused = !this.backgroundAudioPaused;
    localStorage.setItem(
      "banner_audio_paused",
      this.backgroundAudioPaused ? "1" : "0",
    );
    this.syncVolumeIcon();
    if (this.backgroundAudioPaused) {
      this.audio("backgroundAudio").pause();
      return;
    }

    const generation = this.runtime.captureGeneration();
    void this.resumeAudioContext().then(() => {
      if (
        this.runtime.isCurrent(generation) &&
        this.expanded &&
        !this.backgroundAudioPaused
      ) {
        playAudio(this.audio("backgroundAudio"));
      }
    });
  }

  private syncVolumeIcon(): void {
    if (this.volumeOnImage) {
      this.volumeOnImage.style.display = this.backgroundAudioPaused
        ? "none"
        : "block";
    }
    if (this.volumeMutedImage) {
      this.volumeMutedImage.style.display = this.backgroundAudioPaused
        ? "block"
        : "none";
    }
  }

  private handleVisibilityChange(): void {
    if (document.visibilityState === "hidden") {
      this.video(this.currentTvKey).pause();
      this.audio("backgroundAudio").pause();
      return;
    }

    this.safePlay(this.video(this.currentTvKey));
    if (this.expanded && !this.backgroundAudioPaused) {
      playAudio(this.audio("backgroundAudio"));
    }
  }

  private scheduleResize(): void {
    if (this.resizeRaf !== null) {
      this.runtime.cancelAnimationFrame(this.resizeRaf);
    }
    this.resizeRaf = this.runtime.requestAnimationFrame(() => {
      this.resizeRaf = null;
      this.updateSizeNow();
    });
  }

  private updateSizeNow(): void {
    if (!this.root || !this.container) return;
    const height = Math.max(this.root.clientWidth * 0.1875, 155);
    this.root.style.height = `${height}px`;
    if (this.expanded) {
      this.container.style.height = `${height}px`;
      this.container.style.maxHeight = `${height}px`;
    }
  }

  private safePlay(video: HTMLVideoElement): void {
    video.play().catch((error: unknown) => {
      if (
        error instanceof DOMException &&
        (error.name === "NotAllowedError" || error.name === "AbortError")
      ) {
        return;
      }
      console.warn("[SummerRenderer] Video play failed", error);
    });
  }

  private safePlayThenFrame(
    video: HTMLVideoElement,
    continuation: () => void,
  ): void {
    const generation = this.runtime.captureGeneration();
    video
      .play()
      .catch(() => undefined)
      .then(() => {
        if (!this.runtime.isCurrent(generation)) return;
        this.runtime.requestAnimationFrame(() => {
          if (this.runtime.isCurrent(generation)) continuation();
        });
      });
  }

  private async resumeAudioContext(): Promise<void> {
    const context = this.audioListener?.context;
    if (context?.state === "suspended") {
      try {
        await context.resume();
      } catch {
        // Audio remains optional when browser activation policy rejects resume.
      }
    }
  }

  private mappedAudio(key: VideoKey): THREE.Audio | null {
    const audioKey = this.videoAudio.get(key);
    return audioKey ? (this.audios.get(audioKey) ?? null) : null;
  }

  private stopMappedAudio(key: VideoKey): void {
    stopAudio(this.mappedAudio(key));
  }

  private playMappedAudio(key: VideoKey): void {
    playAudio(this.mappedAudio(key));
  }

  private clearExtendTimer(): void {
    if (this.extendTimer === null) return;
    this.runtime.clearTimeout(this.extendTimer);
    this.extendTimer = null;
  }

  private assetSrc(key: keyof Summer2022Assets): string {
    const asset = this.banner?.config.assets[key];
    if (!asset)
      throw new Error(`[SummerRenderer] Missing asset config: ${key}`);
    return asset.src;
  }

  private video(key: VideoKey): HTMLVideoElement {
    const video = this.videos.get(key);
    if (!video) throw new Error(`[SummerRenderer] Missing video: ${key}`);
    return video;
  }

  private texture(key: ImageKey): THREE.Texture {
    const texture = this.imageTextures.get(key);
    if (!texture) throw new Error(`[SummerRenderer] Missing texture: ${key}`);
    return texture;
  }

  private videoTexture(key: VideoKey): THREE.VideoTexture {
    const texture = this.videoTextures.get(key);
    if (!texture)
      throw new Error(`[SummerRenderer] Missing video texture: ${key}`);
    return texture;
  }

  private audio(key: AudioKey): THREE.Audio {
    const audio = this.audios.get(key);
    if (!audio) throw new Error(`[SummerRenderer] Missing audio: ${key}`);
    return audio;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ++this.phoneGeneration;
    ++this.tvGeneration;
    this.removePickupEnded?.();
    this.removePickupEnded = null;
    this.clearExtendTimer();
    this.runtime.dispose();

    if (this.expanded && this.container) {
      this.container.dispatchEvent(
        new CustomEvent("banner-expand", { detail: false }),
      );
    }
    this.expanded = false;

    for (const video of this.videos.values()) video.pause();
    for (const audio of this.audios.values()) disconnectAudio(audio);
    this.audios.clear();
    this.audioBuffers.clear();

    this.logoView.dispose();
    this.volumeStyle?.remove();
    this.closeButton?.remove();
    this.clickHotspot?.remove();
    this.root?.remove();

    for (const geometry of this.geometries) disposeGpuResource(geometry);
    for (const material of this.materials) disposeGpuResource(material);
    for (const texture of this.videoTextures.values()) {
      disposeGpuResource(texture);
    }
    for (const texture of this.imageTextures.values()) {
      disposeGpuResource(texture);
    }
    this.geometries.clear();
    this.materials.clear();
    this.videoTextures.clear();
    this.videoMeshes.clear();
    this.imageTextures.clear();

    this.audioListener?.removeFromParent();
    try {
      this.audioListener?.gain.disconnect();
    } catch {
      // The shared AudioContext itself intentionally remains open.
    }
    this.audioListener = null;

    if (this.renderer) {
      try {
        this.renderer.renderLists.dispose();
      } catch (error) {
        console.warn("[SummerRenderer] Render-list cleanup failed", error);
      }
      disposeGpuResource(this.renderer);
      try {
        this.renderer.forceContextLoss();
      } catch (error) {
        console.warn("[SummerRenderer] Context release failed", error);
      }
      this.renderer.domElement.remove();
    }

    this.assets?.dispose();
    this.assets = null;
    this.videos.clear();
    this.videoAudio.clear();
    this.periodicVideos.length = 0;
    this.scene?.clear();
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.televisionMesh = null;
    this.blinkMesh = null;

    if (this.container) {
      if (this.containerStyleSnapshot === null) {
        this.container.removeAttribute("style");
      } else {
        this.container.setAttribute("style", this.containerStyleSnapshot);
      }
    }
    this.container = null;
    this.root = null;
    this.clickHotspot = null;
    this.gameArea = null;
    this.phoneArea = null;
    this.closeButton = null;
    this.phonePanel = null;
    this.phoneBody = null;
    this.muteButton = null;
    this.volumeOnImage = null;
    this.volumeMutedImage = null;
    this.volumeInput = null;
    this.volumeStyle = null;
    this.banner = null;
  }
}

export default SummerRenderer;
