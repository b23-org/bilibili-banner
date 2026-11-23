import Matter from "matter-js";
import {
  Background,
  LeavesEffect,
  WindsManager,
} from "../entities/effect-particles";
import {
  BirdsManager,
  CountDown,
  EndEffectNode,
} from "../entities/game-decorations";
import type { LuckyLeaf, NormalLeaf, TrapLeaf } from "../entities/leaves";
import { Player } from "../entities/player";
import { ShamrocksManager } from "../entities/shamrocks-manager";
import { Vec3 } from "../render/math";
import { Camera, SceneNode } from "../render/scene";
import { WebGLRenderer } from "../render/webgl-renderer";
import { createGameElements, type GameDomElements } from "../ui/dom-manager";
import { showGuide } from "../ui/guide-interactive";
import { KeyboardInput, SpringGameRuntime, StateMachine } from "./game-runtime";
import { renderShareCard } from "./share-card";
import type { SpringAssets } from "./spring-assets";

interface SyncLeafPlatformMaskOptions {
  currentMask: number;
  playerVelocityY: number;
  playerBodyY: number;
  playerHeight: number;
  leafBodyY: number;
}

const syncLeafPlatformMask = ({
  currentMask,
  playerVelocityY,
  playerBodyY,
  playerHeight,
  leafBodyY,
}: SyncLeafPlatformMaskOptions): number => {
  if (playerVelocityY < 0.5 && playerBodyY - playerHeight / 2 > leafBodyY + 8) {
    return 5 | currentMask;
  }

  return ~(5 | ~currentMask);
};

export class BannerGameSpring2022 {
  private banner: HTMLElement;
  private gameContainer: HTMLDivElement;
  private root: ShadowRoot;
  private canvas: HTMLCanvasElement;
  private domElements: GameDomElements;
  private readonly runtime = new SpringGameRuntime();

  private renderer!: WebGLRenderer;
  private camera!: Camera;
  private scene!: SceneNode;
  private keyboardInput!: KeyboardInput;

  private gameState = new StateMachine([
    "MainMenu",
    "InGame",
    "Paused",
    "EndPage",
  ]);
  private lockInput = false;
  private player: Player | null = null;
  private shamrocks: ShamrocksManager | null = null;
  private winds: WindsManager | null = null;
  private birds: BirdsManager | null = null;
  private endEffectNode: SceneNode | null = null;
  private countDown: CountDown | null = null;

  private lag = false;
  private lastT = 0;
  private rafId: number | null = null;
  private readonly endPageTimers = new Set<
    ReturnType<typeof globalThis.setTimeout>
  >();

  onExitRequested?: () => void;

  private cleanups: (() => void)[] = [];

  private syncLeafCollisionMasks(): void {
    if (!this.player || !this.shamrocks) return;

    const player = this.player;
    const shamrocks = this.shamrocks;

    shamrocks.all.forEach((leaf) => {
      const nl = leaf as NormalLeaf;
      const body = nl.leafBody;
      if (nl.leafDisableLock) return;

      body.collisionFilter.mask = syncLeafPlatformMask({
        currentMask: body.collisionFilter.mask ?? 0,
        playerVelocityY: player.body.velocity.y,
        playerBodyY: player.body.position.y,
        playerHeight: player.size.h,
        leafBodyY: body.position.y,
      });
    });
  }

  private destroyed = false;

  constructor(
    host: HTMLElement,
    private readonly assets: SpringAssets,
  ) {
    this.banner = host;

    this.domElements = createGameElements(host, assets, this.runtime);
    this.gameContainer = this.domElements.bannerGame;
    this.root = this.domElements.root;
    this.canvas = this.domElements.canvas;

    let renderer: WebGLRenderer | null = null;
    try {
      renderer = new WebGLRenderer(this.canvas);
      this.renderer = renderer;
      this.camera = new Camera({
        position: [0, 0, 10],
        direction: [0, 0, -1],
        width: this.canvas.width,
        height: this.canvas.height,
        orthographic: true,
      });
      this.scene = new SceneNode();
      this.keyboardInput = new KeyboardInput(this.gameContainer, this.runtime);
    } catch (error) {
      this.gameContainer.remove();
      renderer?.dispose();
      this.runtime.dispose();
      throw error;
    }
  }

  init(): void {
    const playerInst = new Player(this.assets, this.runtime);
    const shamrocksInst = new ShamrocksManager(this.assets, this.runtime);
    const windsInst = new WindsManager(this.assets, this.runtime);
    this.player = playerInst;
    this.shamrocks = shamrocksInst;
    this.winds = windsInst;
    this.birds = new BirdsManager(this.assets, this.runtime);
    this.countDown = new CountDown(this.assets, this.runtime);

    this.scene.addChild(new Background(this.assets, this.runtime));
    this.scene.addChild(this.birds);
    this.scene.addChild(shamrocksInst);
    this.scene.addChild(this.countDown);
    this.scene.addChild(playerInst);
    this.scene.addChild(new LeavesEffect(this.assets, this.runtime));
    this.scene.addChild(windsInst);

    this.runtime.scope.listen(this.domElements.restartEl, "click", () => {
      this.lastT = performance.now();
      this.start();
    });

    this.runtime.scope.listen(this.domElements.closeEl, "click", () => {
      this.lastT = performance.now();
      this.onExitRequested?.();
    });

    this.runtime.scope.listen(this.domElements.shareEl, "click", () => {
      this.lastT = performance.now();
      renderShareCard(
        this.runtime.score,
        this.domElements.scoreTextRef,
        this.assets,
        this.runtime,
      );
    });

    this.runtime.scope.listen(this.domElements.viewGuideEl, "click", () => {
      this.lastT = performance.now();
      this.showGuide(true);
    });

    this.runtime.setScoreSink(this.domElements.updateScore);

    this.cleanups.push(
      this.keyboardInput.onKeyDown((event) => {
        this.lastT = performance.now();
        if (
          this.domElements.endCover.style.display !== "none" &&
          !this.lockInput &&
          event.key === "z"
        ) {
          this.start();
        }
      }),
    );

    this.registerGamingControls();
    this.registerStateMachineHooks();
    this.registerPhysicsCollisions();

    this.renderer.render(this.camera, this.scene);

    if (this.banner.children.length > 2) {
      this.banner.insertBefore(
        this.gameContainer,
        this.banner.lastElementChild,
      );
    } else {
      this.banner.appendChild(this.gameContainer);
    }

    this.runtime.scope.listen(this.gameContainer, "blur", () => this.pause());
    this.runtime.scope.listen(this.gameContainer, "focus", () => this.resume());
    this.runtime.scope.listen(document, "visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.pause();
      } else if (document.visibilityState === "visible") {
        this.resume();
      }
    });
    this.runtime.scope.listen(window, "resize", () => {
      const bannerHeight = this.banner.clientWidth / (16 / 3);
      this.gameContainer.style.height = `${bannerHeight}px`;
      this.canvas.style.height = `${bannerHeight}px`;

      const scaleFactor = this.banner.clientWidth / 1920 || 1;
      this.domElements.endContainer.style.transform = `scale(${scaleFactor})`;
      const guideContainer = this.root.querySelector(".guide-container");
      if (guideContainer instanceof HTMLElement) {
        guideContainer.style.transform = `scale(${scaleFactor})`;
      }
    });
    this.runtime.scope.listen(window, "beforeunload", () => this.destroy());
  }

  private registerGamingControls(): void {
    this.cleanups.push(
      this.keyboardInput.onKeyDown((event) => {
        if (this.runtime.time < 3000) return;
        if (!this.player || !this.shamrocks) return;

        const performJump = () => {
          const jumpActions: Record<string, () => void> = {
            Ground: () => {
              if (this.player!.lockGround) {
                const luckyLeaf = this.shamrocks!.luckies.find(
                  (leaf) =>
                    (leaf as LuckyLeaf).leafBody === this.player!.ground,
                ) as LuckyLeaf | undefined;
                luckyLeaf?.triggerEnd();

                this.player!.lockGround = false;
                Matter.Body.translate(this.player!.body, { x: 0, y: 4 });
                Matter.Body.setStatic(this.player!.body, false);
                this.player!.body.collisionFilter.mask = 2;
                Matter.Body.setVelocity(this.player!.body, { x: 0, y: 0 });
              }
              Matter.Body.setVelocity(this.player!.body, {
                x: this.player!.body.velocity.x,
                y: 12,
              });
              this.player!.groundJumpTime = this.runtime.duration;
            },
            Climb: () => {
              if (this.player!.lockStem) {
                const luckyLeaf = this.shamrocks!.luckies.find(
                  (leaf) => (leaf as LuckyLeaf).stemBody === this.player!.stem,
                ) as LuckyLeaf | undefined;
                luckyLeaf?.triggerEnd();

                this.player!.lockStem = false;
                this.player!.body.collisionFilter.mask = 2;
              }
              this.player!.state.changeState("Air");
              Matter.Body.setVelocity(this.player!.body, {
                x: this.player!.body.velocity.x,
                y: 12,
              });
              this.player!.groundJumpTime = this.runtime.duration;
            },
          };

          jumpActions[this.player!.state.currentState]?.();
        };

        const performClimb = () => {
          const climbProcess = () => {
            if (!this.player!.lockGround && !this.player!.lockStem) {
              if (this.player!.stem) {
                if (this.player!.stem.label === "stem_trap") {
                  const trapLeaf = this.shamrocks!.traps.find(
                    (leaf) => (leaf as TrapLeaf).stemBody === this.player!.stem,
                  ) as TrapLeaf | undefined;
                  trapLeaf?.triggerTrap();
                } else if (this.player!.stem.label === "stem_lucky") {
                  const luckyLeaf = this.shamrocks!.luckies.find(
                    (leaf) =>
                      (leaf as LuckyLeaf).stemBody === this.player!.stem,
                  ) as LuckyLeaf | undefined;
                  if (luckyLeaf?.state.currentState === "idle") {
                    luckyLeaf.triggerFly();

                    this.player!.lockStem = true;
                    this.player!.lockStemEndAt =
                      this.runtime.duration + this.runtime.luckyDuration;
                    this.player!.body.collisionFilter.mask = 0;
                  }
                }

                this.player!.state.changeState("Climb");
              } else {
                this.player!.tryClimbTime = this.runtime.duration;
                this.player!.animationState.changeState(
                  this.player!.state.currentState === "Ground"
                    ? "try_climb"
                    : "jump_try_climb",
                );
              }
            }
          };

          const climbAllowedStates: Record<string, () => void> = {
            Ground: climbProcess,
            Air: climbProcess,
          };
          climbAllowedStates[this.player!.state.currentState]?.();
        };

        const performFallThrough = () => {
          if (!this.shamrocks) return;
          const currentLeaf = this.shamrocks.all.find(
            (leaf) => (leaf as NormalLeaf).leafBody === this.player!.ground,
          ) as NormalLeaf | undefined;
          if (currentLeaf) {
            currentLeaf.leafDisableLockTime = this.runtime.duration;
            currentLeaf.leafDisableLock = true;
            const leafMask = currentLeaf.leafBody.collisionFilter.mask ?? 0;
            currentLeaf.leafBody.collisionFilter.mask = ~(5 | ~leafMask);
          }
        };

        const inputActions: Record<string, () => void> = {
          " ": performJump,
          c: performJump,
          ArrowUp: performJump,
          w: performJump,
          j: performJump,
          z: performClimb,
          k: performClimb,
          ArrowDown: performFallThrough,
          s: performFallThrough,
        };

        inputActions[event.key]?.();
      }),
    );

    this.cleanups.push(
      this.keyboardInput.onKeyUp((event) => {
        const keyUpActions: Record<string, () => void> = {
          " ": () => {
            if (this.player?.groundJumpTime) {
              this.player.groundJumpTime = NaN;
            }
          },
        };
        keyUpActions[event.key]?.();
      }),
    );
  }

  private registerStateMachineHooks(): void {
    this.gameState.addHook("EndPage", "enter", () => {
      this.clearEndPageTimers();
      this.lastT = performance.now();

      this.domElements.scoreEl.style.display = "none";
      this.lockInput = true;

      if (this.player) {
        const playerPos = this.player.position;
        const effect = new EndEffectNode(
          {
            center: [playerPos[0], playerPos[1]],
            duration: 1000,
          },
          this.runtime,
        );

        this.endEffectNode = new SceneNode(effect);
        this.endEffectNode.position = Vec3.fromValues(0, 0, 1);
        this.scene.addChild(this.endEffectNode);
      }

      this.setEndPageTimeout(() => {
        this.domElements.endCover.style.display = "block";
        this.domElements.updateEndScore(this.runtime.score);

        this.setEndPageTimeout(() => {
          this.domElements.endCover.style.opacity = "1";
        }, 50);

        this.setEndPageTimeout(() => {
          this.removeEndEffect();
          this.lockInput = false;
        }, 550);
      }, 1000);
    });

    this.gameState.addHook("EndPage", "leave", () => {
      this.clearEndPageTimers();
      this.removeEndEffect();
      this.lockInput = false;
      this.domElements.endCover.style.display = "none";
      this.domElements.endCover.style.opacity = "0";
    });

    this.gameState.addHook("InGame", "enter", () => {
      this.runtime.lastT = performance.now();
      if (this.rafId !== null) {
        this.runtime.scope.cancelAnimationFrame(this.rafId);
      }
      this.rafId = this.runtime.scope.requestAnimationFrame((timestamp) =>
        this.loop(timestamp),
      );
    });

    this.gameState.addHook("InGame", "leave", () => {});

    this.gameState.addHook("InGame", "update", () => {
      if (!this.player || !this.shamrocks) return;

      this.runtime.duration += this.runtime.deltaT;
      if (Math.floor(this.runtime.duration / 1000) > this.runtime.score) {
        this.runtime.score = Math.floor(this.runtime.duration / 1000);
      }

      this.runtime.updateStage();
      this.runtime.translateSpeed =
        this.runtime.baseSpeed + this.runtime.bonusSpeed;

      if (this.player.position[1] > 130) {
        this.camera.position = Vec3.fromValues(
          0,
          this.player.position[1] - 130,
          this.camera.position[2],
        );
      } else if (this.camera.position[1] > 0) {
        this.camera.position = Vec3.fromValues(0, 0, this.camera.position[2]);
      }

      Matter.Engine.update(this.runtime.engine, this.runtime.deltaT);

      const goLeft =
        (this.keyboardInput.keys.ArrowLeft || this.keyboardInput.keys.a) &&
        !(this.keyboardInput.keys.ArrowRight || this.keyboardInput.keys.d);
      const goRight =
        (this.keyboardInput.keys.ArrowRight || this.keyboardInput.keys.d) &&
        !(this.keyboardInput.keys.ArrowLeft || this.keyboardInput.keys.a);

      if (goLeft && this.player.facingState.currentState !== "left") {
        this.player.facingState.changeState("left");
      } else if (goRight && this.player.facingState.currentState !== "right") {
        this.player.facingState.changeState("right");
      }

      const applyWalkForce = () => {
        if (goRight && this.player!.body.velocity.x < 5.5) {
          Matter.Body.setVelocity(this.player!.body, {
            x: Math.min(5.5, this.player!.body.velocity.x + 1),
            y: this.player!.body.velocity.y,
          });
        } else if (goLeft && this.player!.body.velocity.x > -3) {
          Matter.Body.setVelocity(this.player!.body, {
            x: Math.max(-3, this.player!.body.velocity.x - 0.5),
            y: this.player!.body.velocity.y,
          });
        }
      };

      if (
        this.player.lockGround ||
        this.player.state.currentState === "Air" ||
        this.player.state.currentState === "Ground"
      ) {
        if (!this.player.lockGround) {
          applyWalkForce();
        }
      }

      this.syncLeafCollisionMasks();

      Matter.Composite.translate(this.runtime.engine.world, {
        x: -0.18 * this.runtime.deltaT,
        y: 0,
      });
    });

    this.gameState.addCondition("InGame", "EndPage", () => {
      if (!this.player) return false;
      const playerPos = this.player.position;
      return playerPos[0] < -980 || playerPos[1] < -220;
    });
  }

  private registerPhysicsCollisions(): void {
    this.runtime.onMatterEvent("collisionStart", (event) => {
      if (!this.player || !this.shamrocks) return;
      for (const pair of event.pairs) {
        if (
          !this.player.lockGround &&
          pair.bodyA.label === "groundSensor" &&
          pair.bodyB.label.startsWith("leaf")
        ) {
          this.player.ground = pair.bodyB;

          if (pair.bodyB.label === "leaf_trap") {
            const trap = this.shamrocks.traps.find(
              (t) => (t as TrapLeaf).leafBody === pair.bodyB,
            ) as TrapLeaf | undefined;
            trap?.triggerTrap();
          } else if (pair.bodyB.label === "leaf_lucky") {
            const lucky = this.shamrocks.luckies.find(
              (l) => (l as LuckyLeaf).leafBody === pair.bodyB,
            ) as LuckyLeaf | undefined;
            if (lucky?.state.currentState === "idle") {
              lucky.triggerFly();

              this.player.lockGround = true;
              this.player.lockGroundEndAt =
                this.runtime.duration + this.runtime.luckyDuration;
              Matter.Body.setStatic(this.player.body, true);
              this.player.body.collisionFilter.mask = 0;
            }
          }
        }

        if (
          !this.player.lockStem &&
          pair.bodyA.label === "player" &&
          pair.bodyB.label.startsWith("stem") &&
          this.player.state.currentState !== "Climb"
        ) {
          this.player.stem = pair.bodyB;
        }
      }
    });

    this.runtime.onMatterEvent("collisionEnd", (event) => {
      if (!this.player) return;
      for (const pair of event.pairs) {
        if (
          !this.player.lockGround &&
          pair.bodyA.label === "groundSensor" &&
          pair.bodyB.label.startsWith("leaf") &&
          this.player.ground === pair.bodyB
        ) {
          this.player.ground = null;
        }

        if (
          !this.player.lockStem &&
          pair.bodyA.label === "player" &&
          pair.bodyB.label.startsWith("stem") &&
          this.player.stem === pair.bodyB
        ) {
          this.player.stem = null;
        }
      }
    });
  }

  private gameLoop(): void {
    const gl = this.renderer.gl;
    gl.clearColor(
      0.6235294117647059,
      0.8823529411764706,
      0.8627450980392157,
      1,
    );
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (this.runtime.time > 3000) {
      this.gameState.update();
      this.scene.updateRecursive();
    }
    this.renderer.render(this.camera, this.scene);
  }

  private setEndPageTimeout(callback: () => void, delay: number): void {
    let id: ReturnType<typeof globalThis.setTimeout>;
    id = this.runtime.scope.setTimeout(() => {
      this.endPageTimers.delete(id);
      if (this.gameState.currentState === "EndPage") callback();
    }, delay);
    this.endPageTimers.add(id);
  }

  private clearEndPageTimers(): void {
    for (const id of this.endPageTimers) {
      this.runtime.scope.clearTimeout(id);
    }
    this.endPageTimers.clear();
  }

  private removeEndEffect(): void {
    if (!this.endEffectNode) return;
    const index = this.scene.children.indexOf(this.endEffectNode);
    if (index >= 0) this.scene.children.splice(index, 1);
    this.endEffectNode.destroy();
    this.endEffectNode = null;
  }

  private loop(timestamp: number): void {
    if (this.destroyed) return;
    try {
      this.runtime.rawDeltaT = timestamp - this.runtime.rawLastT;
      this.runtime.deltaT = 1000 / 60;
      this.runtime.lastT = this.runtime.time;
      this.runtime.time = this.runtime.lastT + this.runtime.deltaT;

      if (this.runtime.rawDeltaT >= this.runtime.interval) {
        this.runtime.rawLastT = timestamp;

        if (this.gameState.currentState === "InGame") {
          this.gameLoop();

          if (!this.lag && timestamp - this.lastT > 100) {
            this.lag = true;
          }
        }

        if (this.gameState.currentState === "EndPage" && this.endEffectNode) {
          this.renderer.render(this.camera, this.scene);
        }

        this.lastT = timestamp;
      }
    } catch (error) {
      const requestExit = this.onExitRequested;
      console.error("[SpringGame] Render loop failed", error);
      this.destroy();
      requestExit?.();
      return;
    }

    this.rafId = this.runtime.scope.requestAnimationFrame((nextTimestamp) =>
      this.loop(nextTimestamp),
    );
  }

  start(): void {
    if (this.destroyed) return;
    if (
      this.gameState.currentState === "MainMenu" ||
      this.gameState.currentState === "EndPage"
    ) {
      this.domElements.scoreEl.style.display = "flex";
      this.reset();
      this.gameState.changeState("InGame");
    }
  }

  pause(): void {
    if (this.destroyed) return;
    if (this.gameState.currentState === "InGame") {
      this.gameState.changeState("Paused");
    }
  }

  resume(): void {
    if (this.destroyed) return;
    if (this.gameState.currentState === "Paused") {
      this.lastT = performance.now();
      this.gameState.changeState("InGame");
    }
  }

  showGuide(isReviewMode = false): void {
    if (this.destroyed) return;
    const scaleFactor = this.banner.clientWidth / 1920 || 1;
    showGuide(
      this.root,
      scaleFactor,
      () => {
        this.start();
      },
      this.assets,
      this.runtime,
      isReviewMode,
    );
  }

  renderFirstFrame(): void {
    if (this.destroyed) return;
    this.reset();
    this.gameLoop();
  }

  focus(): void {
    if (this.destroyed) return;
    this.gameContainer.focus();
  }

  private reset(): void {
    this.runtime.reset();

    this.shamrocks?.reset();
    this.winds?.reset();
    this.birds?.reset();
    this.countDown?.reset();

    this.lastT = performance.now();
    this.lag = false;

    if (this.player && this.shamrocks) {
      const firstLeaf = this.shamrocks.all[0] as NormalLeaf | undefined;
      if (firstLeaf) {
        const leafPos = firstLeaf.position;
        this.player.stem = firstLeaf.stemBody;

        if (!this.player.body.isStatic) {
          Matter.Body.setStatic(this.player.body, true);
        }
        Matter.Body.setVelocity(this.player.body, { x: 0, y: 0 });

        this.player.position = Vec3.fromValues(
          leafPos[0] + firstLeaf.stemOffset[0] - 5,
          leafPos[1] + firstLeaf.stemOffset[1] - 20,
          this.player.zIndex,
        );

        this.player.state.currentState = "Climb";
        this.player.animationState.changeState("climb");

        this.runtime.scope.setTimeout(() => {
          if (this.player?.sprite) {
            this.player.sprite.lastChange = 3000;
          }
        }, 34);
      }

      Matter.Body.setVelocity(this.player.body, { x: 0, y: 0 });
      Matter.Engine.update(this.runtime.engine, 0);
    }

    // 手动执行一次矩阵更新。确保前3秒场景静止期间，所有叶子和玩家都拥有计算好的初始 modelMatrix，正确渲染
    this.scene.updateRecursive();
  }

  showEndPage(): void {
    if (this.destroyed) return;
    this.gameState.changeState("EndPage");
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.runtime.scope.dispose();
    this.endPageTimers.clear();
    this.rafId = null;
    this.onExitRequested = undefined;
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    this.gameContainer.remove();
    try {
      this.scene.destroy();
    } finally {
      try {
        this.renderer.dispose();
      } finally {
        this.runtime.dispose();
      }
    }
  }
}
