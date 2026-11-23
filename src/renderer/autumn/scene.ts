import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { RuntimeScope } from "../runtime-scope";
import type { AutumnTemplateRepository } from "./AutumnTemplateRepository";
import { AutumnAudioManager, type AutumnSceneName } from "./audio";
import type { ExtensionEventBus } from "./event-bus";
import { createLeftScene } from "./scenes/left";
import { createMainScene } from "./scenes/main";
import { createRightScene } from "./scenes/right";

export interface SceneData {
  scene: THREE.Scene;
  camera: THREE.Camera;
  clickableObjects?: Map<THREE.Object3D, (hits: THREE.Intersection[]) => void>;
  enter?(): Promise<void>;
  update(deltaTime: number): void;
  dispose(): void;
}

export class SceneConstructionScope {
  private cleanups: Array<() => void> = [];

  public own<T>(value: T, cleanup: (value: T) => void): T {
    this.cleanups.push(() => cleanup(value));
    return value;
  }

  public addCleanup(cleanup: () => void): void {
    this.cleanups.push(cleanup);
  }

  public run<T>(factory: () => T): T {
    try {
      const result = factory();
      this.cleanups.length = 0;
      return result;
    } catch (error) {
      for (let index = this.cleanups.length - 1; index >= 0; index--) {
        cleanupSafely("scene construction", this.cleanups[index]);
      }
      this.cleanups.length = 0;
      throw error;
    }
  }
}

export function decodeLatin1ToUtf8(value: string): string {
  // 已经包含 Unicode 字符时无需把正常字符串重新解释为 Latin-1。
  const characters = Array.from(value);
  if (characters.some((character) => character.charCodeAt(0) > 0xff)) {
    return value;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(characters, (character) => character.charCodeAt(0)),
    );
  } catch {
    return value;
  }
}

const HOTSPOTS: Record<
  AutumnSceneName,
  Array<{ name: string; style: Record<string, string> }>
> = {
  main: [
    {
      name: "left",
      style: {
        borderRadius: "30% 30% 0 0",
        top: "37%",
        left: "11%",
        width: "11%",
        height: "63%",
      },
    },
    {
      name: "right",
      style: {
        borderRadius: "30% 30% 0 0",
        top: "37%",
        left: "84%",
        width: "12%",
        height: "63%",
      },
    },
  ],
  left: [
    {
      name: "seagull",
      style: { top: "30%", left: "40%", width: "4%", height: "25%" },
    },
    {
      name: "people",
      style: { top: "57%", left: "52%", width: "15%", height: "32%" },
    },
    {
      name: "whale",
      style: { top: "16%", left: "53%", width: "11%", height: "20%" },
    },
  ],
  right: [
    {
      name: "rainbow",
      style: { top: "12%", left: "45%", width: "18%", height: "60%" },
    },
    {
      name: "bell",
      style: { top: "32%", left: "30.5%", width: "2%", height: "22%" },
    },
    {
      name: "leaves",
      style: { top: "21%", left: "63%", width: "10%", height: "40%" },
    },
  ],
};

const FADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    fade: { value: 0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  // Three.js r184 的中间渲染目标存储线性颜色，淡入淡出前先转为屏幕使用的 sRGB。
  fragmentShader: `
    uniform float fade;
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    vec4 LinearTosRGB(vec4 value) {
      vec3 safeRgb = max(value.rgb, vec3(0.0));
      return vec4(
        mix(
          pow(safeRgb, vec3(0.41666)) * 1.055 - vec3(0.055),
          safeRgb * 12.92,
          vec3(lessThanEqual(safeRgb, vec3(0.0031308)))
        ),
        value.a
      );
    }
    void main() {
      gl_FragColor = mix(
        LinearTosRGB(texture2D(tDiffuse, vUv)),
        vec4(1.0),
        fade
      );
    }
  `,
};

const CLOSE_ICON =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3.5' stroke-linecap='round'%3E%3Cpath d='M4 4l16 16M20 4L4 20'/%3E%3C/svg%3E\")";
const BACK_ICON =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3.5' stroke-linecap='round'%3E%3Cpath d='M15 18l-6-6 6-6'/%3E%3C/svg%3E\")";
const VOLUME_ICON =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3.5'%3E%3Cpath d='M4 9h4l5-4v14l-5-4H4zM17 8c2 2 2 6 0 8'/%3E%3C/svg%3E\")";
const MUTED_ICON =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3.5'%3E%3Cpath d='M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6'/%3E%3C/svg%3E\")";

function cleanupSafely(label: string, cleanup: () => void): void {
  try {
    cleanup();
  } catch (error) {
    console.warn(`[AutumnRenderer] ${label} cleanup failed`, error);
  }
}

export class AutumnSceneManager {
  public onExit: () => void = () => {};

  private readonly runtime = new RuntimeScope();
  private readonly renderer!: THREE.WebGLRenderer;
  private readonly composer!: EffectComposer;
  private readonly fadePass!: ShaderPass;
  private readonly audio!: AutumnAudioManager;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly clickable = new Map<
    THREE.Object3D,
    (hits: THREE.Intersection[]) => void
  >();
  private readonly controls!: HTMLDivElement;
  private readonly backButton!: HTMLButtonElement;
  private readonly muteButton!: HTMLButtonElement;

  private currentScene: SceneData | null = null;
  private pendingScene: SceneData | null = null;
  private renderPass: RenderPass | null = null;
  private activeCamera: THREE.Camera | null = null;
  private cleanupHotspots: () => void = () => {};
  private removeBackListener: () => void = () => {};
  private currentSceneName: AutumnSceneName = "main";
  private sceneChanging = false;
  private disposed = false;
  private lastFrameTime = Number.POSITIVE_INFINITY;
  private fadeAnimation:
    | {
        from: number;
        to: number;
        elapsed: number;
        duration: number;
        resolve: () => void;
      }
    | undefined;

  constructor(
    private readonly root: HTMLElement,
    controlsHost: HTMLElement,
    private readonly templates: AutumnTemplateRepository,
    private readonly eventBus: ExtensionEventBus,
    private readonly audioListener: THREE.AudioListener,
    private readonly onFatalError: (error: unknown) => void,
  ) {
    let renderer: THREE.WebGLRenderer | null = null;
    let composer: EffectComposer | null = null;
    let fadePass: ShaderPass | null = null;
    let controls: HTMLDivElement | null = null;
    let fieldsAssigned = false;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false });
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.className = "autumn-renderer-canvas";
      root.appendChild(renderer.domElement);

      composer = new EffectComposer(renderer);
      fadePass = new ShaderPass(FADE_SHADER);
      composer.addPass(fadePass);
      const audio = new AutumnAudioManager(audioListener, templates);
      controls = document.createElement("div");
      const backButton = this.controlButton("返回主场景", BACK_ICON);
      const muteButton = this.controlButton(
        "切换声音",
        audio.isMuted ? MUTED_ICON : VOLUME_ICON,
      );
      const closeButton = this.controlButton("收起横幅", CLOSE_ICON);
      Object.assign(controls.style, {
        position: "absolute",
        top: "24px",
        right: "24px",
        height: "36px",
        display: "flex",
        flexDirection: "row-reverse",
        zIndex: "12",
      });
      backButton.style.display = "none";
      controls.append(closeButton, backButton, muteButton);

      this.renderer = renderer;
      this.composer = composer;
      this.fadePass = fadePass;
      this.audio = audio;
      this.controls = controls;
      this.backButton = backButton;
      this.muteButton = muteButton;
      fieldsAssigned = true;

      controlsHost.appendChild(controls);
      this.runtime.listen(closeButton, "click", () => this.onExit());
      this.runtime.listen(muteButton, "click", () => {
        void this.audio.setMuted(!this.audio.isMuted).then((muted) => {
          if (!this.runtime.disposed) {
            this.muteButton.style.backgroundImage = muted
              ? MUTED_ICON
              : VOLUME_ICON;
          }
        });
      });
      this.runtime.listen(renderer.domElement, "click", (event) => {
        this.handleCanvasClick(event as MouseEvent);
      });
      this.runtime.listen(window, "resize", () => this.resize());
      const mainScene = createMainScene(templates, eventBus, this.audio, root);
      this.pendingScene = mainScene;
      this.setScene(mainScene, "main");
      this.pendingScene = null;
      this.audio.activateScene("main");
      this.cleanupHotspots = this.setupHotspots("main");
      this.resize();
      this.startLoop();
      eventBus.on("changeScene", this.handleSceneChange);
      this.runtime.addCleanup(() =>
        eventBus.off("changeScene", this.handleSceneChange),
      );
    } catch (error) {
      if (fieldsAssigned) {
        this.dispose();
      } else {
        this.runtime.dispose();
        controls?.remove();
        cleanupSafely("partial fade pass", () => fadePass?.dispose());
        cleanupSafely("partial composer", () => composer?.dispose());
        renderer?.domElement.remove();
        cleanupSafely("partial render lists", () =>
          renderer?.renderLists.dispose(),
        );
        cleanupSafely("partial renderer", () => renderer?.dispose());
        cleanupSafely("partial WebGL context", () =>
          renderer?.forceContextLoss(),
        );
        eventBus.clear();
      }
      throw error;
    }
  }

  public resize(): void {
    if (this.disposed) return;
    const width = this.root.clientWidth || 1920;
    const height = this.root.clientHeight || 360;
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.runtime.dispose();
    this.fadeAnimation = undefined;
    cleanupSafely("back listener", this.removeBackListener);
    cleanupSafely("hotspots", this.cleanupHotspots);
    cleanupSafely("pending scene", () => this.pendingScene?.dispose());
    this.pendingScene = null;
    cleanupSafely("current scene", () => this.currentScene?.dispose());
    this.currentScene = null;
    cleanupSafely("audio", () => this.audio.dispose());
    cleanupSafely("audio listener", () =>
      this.audioListener.removeFromParent(),
    );
    this.clickable.clear();
    cleanupSafely("render pass", () => {
      if (this.renderPass) this.composer.removePass(this.renderPass);
    });
    this.renderPass = null;
    cleanupSafely("fade pass", () => this.fadePass.dispose());
    cleanupSafely("composer", () => this.composer.dispose());
    // renderer.dispose() 不会替共享资源移除它注册的 dispose 监听器。
    // 模板仍需供下一次展开使用，必须先释放 GPU 状态，再销毁 renderer。
    cleanupSafely("template GPU resources", () =>
      this.templates.releaseGpuResources(),
    );
    this.controls.remove();
    this.renderer.domElement.remove();
    cleanupSafely("render lists", () => this.renderer.renderLists.dispose());
    cleanupSafely("WebGL renderer", () => this.renderer.dispose());
    cleanupSafely("WebGL context", () => this.renderer.forceContextLoss());
    this.eventBus.clear();
  }

  private readonly handleSceneChange = (target: AutumnSceneName): void => {
    void this.changeScene(target).catch((error) => {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        console.error("[AutumnRenderer] Scene change failed", error);
        this.onFatalError(error);
      }
    });
  };

  private async changeScene(target: AutumnSceneName): Promise<void> {
    if (this.sceneChanging || this.disposed) return;
    this.sceneChanging = true;
    const previousSceneName = this.currentSceneName;
    let switched = false;
    this.disableBackButton();
    this.cleanupHotspots();
    this.cleanupHotspots = () => {};

    try {
      await this.fadeTo(1, 0.7);
      this.runtime.throwIfInvalid();
      const next = this.createScene(target);
      this.pendingScene = next;
      this.setScene(next, target);
      switched = true;
      this.pendingScene = null;
      this.audio.activateScene(target);
      await this.fadeTo(0, 0.7);
      this.runtime.throwIfInvalid();
      this.cleanupHotspots = this.setupHotspots(target);
      this.eventBus.emit("changeSceneEnd", target);
      if (next.enter) await next.enter();
      this.runtime.throwIfInvalid();
      if (target !== "main") this.enableBackButton();
    } catch (error) {
      this.pendingScene?.dispose();
      this.pendingScene = null;
      if (!this.disposed) {
        this.fadeAnimation = undefined;
        this.fadePass.uniforms.fade.value = 0;
        this.cleanupHotspots();
        const recoveryScene = switched ? target : previousSceneName;
        this.cleanupHotspots = this.setupHotspots(recoveryScene);
        if (recoveryScene === "main") {
          this.disableBackButton();
        } else {
          this.enableBackButton();
        }
      }
      throw error;
    } finally {
      if (!this.disposed) this.sceneChanging = false;
    }
  }

  private createScene(name: AutumnSceneName): SceneData {
    switch (name) {
      case "main":
        return createMainScene(
          this.templates,
          this.eventBus,
          this.audio,
          this.root,
        );
      case "left":
        return createLeftScene(
          this.templates,
          this.eventBus,
          this.audio,
          this.root,
        );
      case "right":
        return createRightScene(
          this.templates,
          this.eventBus,
          this.audio,
          this.root,
        );
    }
  }

  private setScene(next: SceneData, name: AutumnSceneName): void {
    if (next.camera instanceof THREE.PerspectiveCamera) {
      // 三张官方宣传截图的取景比 GLB 默认投影约放大 0.35%。
      next.camera.zoom = 1.0035;
      next.camera.updateProjectionMatrix();
    }
    const nextPass = new RenderPass(next.scene, next.camera);
    const nextClickable = new Map<
      THREE.Object3D,
      (hits: THREE.Intersection[]) => void
    >(next.clickableObjects ?? []);
    const previousPass = this.renderPass;
    const previousScene = this.currentScene;
    const previousAudioParent = this.audioListener.parent;
    let passInserted = false;

    try {
      next.scene.add(this.audioListener);
      this.composer.insertPass(nextPass, 0);
      passInserted = true;
    } catch (error) {
      if (passInserted) this.composer.removePass(nextPass);
      if (previousAudioParent) previousAudioParent.add(this.audioListener);
      throw error;
    }

    // 从这里开始进入无抛错的提交区；旧场景只在新状态完整就位后销毁。
    this.currentScene = next;
    this.currentSceneName = name;
    this.renderPass = nextPass;
    this.activeCamera = next.camera;
    this.clickable.clear();
    for (const [object, handler] of nextClickable) {
      this.clickable.set(object, handler);
    }
    if (previousPass) this.composer.removePass(previousPass);
    cleanupSafely("previous scene", () => previousScene?.dispose());
  }

  private fadeTo(target: number, duration: number): Promise<void> {
    this.runtime.throwIfInvalid();
    const waiter = this.runtime.createWaiter<void>();
    this.fadeAnimation = {
      from: Number(this.fadePass.uniforms.fade.value),
      to: target,
      elapsed: 0,
      duration,
      resolve: () => waiter.resolve(),
    };
    return waiter.promise;
  }

  private updateFade(deltaTime: number): void {
    const animation = this.fadeAnimation;
    if (!animation) return;
    animation.elapsed += deltaTime;
    const progress = Math.min(animation.elapsed / animation.duration, 1);
    this.fadePass.uniforms.fade.value = THREE.MathUtils.lerp(
      animation.from,
      animation.to,
      progress,
    );
    if (progress >= 1) {
      this.fadeAnimation = undefined;
      animation.resolve();
    }
  }

  private startLoop(): void {
    const tick = (time: number): void => {
      if (this.disposed) return;
      try {
        const delta = Number.isFinite(this.lastFrameTime)
          ? (time - this.lastFrameTime) / 1000
          : 1 / 30;
        if (delta >= 0.02857) {
          this.currentScene?.update(delta);
          this.updateFade(delta);
          if (this.activeCamera) {
            this.audioListener.position.copy(this.activeCamera.position);
            this.audioListener.quaternion.copy(this.activeCamera.quaternion);
          }
          this.composer.render();
          this.lastFrameTime = time;
        }
      } catch (error) {
        console.error("[AutumnRenderer] Render loop failed", error);
        this.onFatalError(error);
        return;
      }
      if (!this.disposed) this.runtime.requestAnimationFrame(tick);
    };
    this.runtime.requestAnimationFrame(tick);
  }

  private setupHotspots(scene: AutumnSceneName): () => void {
    const elements = HOTSPOTS[scene].map(({ name, style }) => {
      const element = document.createElement("div");
      Object.assign(
        element.style,
        { position: "absolute", cursor: "pointer", borderRadius: "50%" },
        style,
      );
      const remove = this.runtime.listen(element, "click", () =>
        this.eventBus.emit("clickArea", name),
      );
      this.root.appendChild(element);
      return { element, remove };
    });
    return () => {
      for (const { element, remove } of elements) {
        remove();
        element.remove();
      }
    };
  }

  private enableBackButton(): void {
    this.removeBackListener();
    this.backButton.style.display = "block";
    this.removeBackListener = this.runtime.listen(
      this.backButton,
      "click",
      () => {
        this.disableBackButton();
        this.eventBus.emit("changeScene", "main");
      },
    );
  }

  private disableBackButton(): void {
    this.removeBackListener();
    this.removeBackListener = () => {};
    this.backButton.style.display = "none";
  }

  private handleCanvasClick(event: MouseEvent): void {
    if (!this.activeCamera) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.activeCamera);
    const hits = this.raycaster.intersectObjects([...this.clickable.keys()]);
    for (const hit of hits) this.clickable.get(hit.object)?.(hits);
  }

  private controlButton(label: string, image: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.ariaLabel = label;
    Object.assign(button.style, {
      width: "36px",
      height: "36px",
      border: "0",
      borderRadius: "4px",
      backgroundColor: "rgba(0, 0, 0, 0.3)",
      backgroundImage: image,
      cursor: "pointer",
      marginLeft: "6px",
    });
    return button;
  }
}

export interface MouseTracker {
  mousePercent: { x: number; y: number };
  dispose(): void;
}

export function createMouseTracker(container: HTMLElement): MouseTracker {
  const mousePercent = { x: 0.5, y: 0.5 };
  const onMove = (event: MouseEvent): void => {
    const rect = container.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    mousePercent.x = (event.clientX - rect.left) / rect.width;
    mousePercent.y = (event.clientY - rect.top) / rect.height;
  };
  const onLeave = (): void => {
    mousePercent.x = 0.5;
    mousePercent.y = 0.5;
  };
  container.addEventListener("mousemove", onMove);
  container.addEventListener("mouseleave", onLeave);
  return {
    mousePercent,
    dispose(): void {
      container.removeEventListener("mousemove", onMove);
      container.removeEventListener("mouseleave", onLeave);
    },
  };
}

export interface SphericalCameraFollowParams {
  radius: number;
  target: THREE.Vector3;
  maxTheta: number;
  minTheta: number;
  centerTheta?: number;
  maxPhi: number;
  minPhi: number;
  centerPhi?: number;
}

function angleAtPointer(
  percent: number,
  min: number,
  center: number,
  max: number,
): number {
  return percent <= 0.5
    ? THREE.MathUtils.lerp(max, center, percent * 2)
    : THREE.MathUtils.lerp(center, min, percent * 2 - 1);
}

export function setupSphericalCameraFollow(
  camera: THREE.Camera,
  params: SphericalCameraFollowParams,
  container: HTMLElement,
): { update(): void; dispose(): void } {
  const centerPhi = params.centerPhi ?? (params.maxPhi + params.minPhi) / 2;
  const centerTheta =
    params.centerTheta ?? (params.maxTheta + params.minTheta) / 2;
  const spherical = new THREE.Spherical(params.radius, centerPhi, centerTheta);
  const current = { phi: spherical.phi, theta: spherical.theta };
  const tracker = createMouseTracker(container);
  const updatePosition = (): void => {
    camera.position.setFromSpherical(spherical).add(params.target);
    camera.lookAt(params.target);
  };
  updatePosition();
  return {
    update(): void {
      const phi = angleAtPointer(
        tracker.mousePercent.y,
        params.minPhi,
        centerPhi,
        params.maxPhi,
      );
      const theta = angleAtPointer(
        tracker.mousePercent.x,
        params.minTheta,
        centerTheta,
        params.maxTheta,
      );
      current.phi += 0.05 * (phi - current.phi);
      current.theta += 0.05 * (theta - current.theta);
      spherical.set(params.radius, current.phi, current.theta);
      updatePosition();
    },
    dispose(): void {
      tracker.dispose();
    },
  };
}
