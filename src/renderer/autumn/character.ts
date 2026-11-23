import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { AutumnAudioManager } from "./audio";
import type { ExtensionEventBus } from "./event-bus";

export interface CharacterModels {
  char22Left: GLTF;
  char22Right: GLTF;
  char33Left: GLTF;
  char33Right: GLTF;
}

export interface CharacterSetup {
  scene: THREE.Scene;
  models: CharacterModels;
  groundMesh: THREE.Object3D;
  eventBus: ExtensionEventBus;
  audioManager: AutumnAudioManager;
}

type CharacterAnimation = "idle" | "lean" | "walk";

function crossFadeAnimation(
  fromAction: THREE.AnimationAction,
  toAction: THREE.AnimationAction,
  duration: number,
): void {
  toAction.enabled = true;
  toAction.setEffectiveTimeScale(1);
  toAction.setEffectiveWeight(1);
  toAction.time = 0;
  fromAction.crossFadeTo(toAction, duration, true);
}

function animationActions(
  mixer: THREE.AnimationMixer,
  clips: readonly THREE.AnimationClip[],
): Record<CharacterAnimation, THREE.AnimationAction> {
  const actions = clips.map((clip) => {
    const action = mixer.clipAction(clip);
    action.play();
    action.weight = 0;
    return action;
  });
  actions[0].weight = 1;
  return { idle: actions[0], lean: actions[1], walk: actions[2] };
}

export function setupCharacters(setup: CharacterSetup): {
  update(deltaTime: number): void;
  dispose(): void;
} {
  const { scene, models, groundMesh, eventBus, audioManager } = setup;
  const { char22Left, char22Right, char33Left, char33Right } = models;
  if (
    char22Left.animations.length < 4 ||
    char22Right.animations.length < 3 ||
    char33Left.animations.length < 3 ||
    char33Right.animations.length < 3
  ) {
    throw new Error(
      "[AutumnRenderer] Character animation clips are incomplete",
    );
  }
  const clips22 = [
    [
      char22Left.animations[0],
      char22Left.animations[1],
      char22Left.animations[3],
    ],
    [
      char22Right.animations[1],
      char22Right.animations[2],
      char22Right.animations[0],
    ],
  ] as const;
  const clips33 = [
    [
      char33Left.animations[2],
      char33Left.animations[1],
      char33Left.animations[0],
    ],
    [
      char33Right.animations[0],
      char33Right.animations[1],
      char33Right.animations[2],
    ],
  ] as const;

  const group22 = new THREE.Group();
  const group33 = new THREE.Group();
  scene.add(group22, group33);

  const raycaster = new THREE.Raycaster();
  const rayOrigin = new THREE.Vector3(0, 10, 0);
  const rayDirection = new THREE.Vector3(0, -1, 0);
  const groundY = (position: THREE.Vector3): number => {
    rayOrigin.x = position.x;
    rayOrigin.z = position.z;
    raycaster.set(rayOrigin, rayDirection);
    const hit = raycaster.intersectObject(groundMesh)[0];
    return hit ? rayOrigin.y - hit.distance : 0;
  };

  group22.add(char22Left.scene, char22Right.scene);
  char22Left.scene.visible = false;
  group22.position.set(0, 0, 30);
  group22.rotateX(-20 * THREE.MathUtils.DEG2RAD);
  const mixers22 = [char22Left.scene, char22Right.scene].map(
    (root) => new THREE.AnimationMixer(root),
  );
  const actions22 = mixers22.map((mixer, index) =>
    animationActions(mixer, clips22[index]),
  );
  let facingRight22 = true;
  let walking22 = false;
  let listening22 = false;
  let current22: CharacterAnimation = "idle";
  const target22 = new THREE.Vector2(group22.position.x, group22.position.z);
  const currentPosition22 = target22.clone();

  const setAnimation22 = (next: CharacterAnimation, duration = 0.1): void => {
    if (next === current22) return;
    for (const actions of actions22) {
      crossFadeAnimation(actions[current22], actions[next], duration);
    }
    current22 = next;
  };
  const setFacing22 = (right: boolean): void => {
    facingRight22 = right;
    char22Left.scene.visible = !right;
    char22Right.scene.visible = right;
  };

  const onMoveTo = (point: THREE.Vector3): void => {
    if (!listening22) target22.set(point.x, point.z);
  };
  eventBus.on("moveTo", onMoveTo);

  let removeLeanListeners = (): void => {};
  const onListen22 = (targetScene: "left" | "right"): void => {
    if (listening22) return;
    listening22 = true;
    const removers: Array<() => void> = [];
    let triggered = false;
    for (let index = 0; index < mixers22.length; index++) {
      const mixer = mixers22[index];
      const action = actions22[index].lean;
      action.clampWhenFinished = true;
      action.setLoop(THREE.LoopOnce, 1);
      const onFinished = (
        event: THREE.Event & { action?: THREE.AnimationAction },
      ) => {
        if (event.action !== action || triggered) return;
        triggered = true;
        removeLeanListeners();
        eventBus.emit("changeScene", targetScene);
      };
      mixer.addEventListener("finished", onFinished);
      removers.push(() => mixer.removeEventListener("finished", onFinished));
    }
    removeLeanListeners = () => {
      for (const remove of removers) remove();
      removers.length = 0;
    };
    setAnimation22("lean", 0.1);
  };
  eventBus.on("listen", onListen22);

  group33.add(char33Left.scene, char33Right.scene);
  char33Right.scene.visible = false;
  group33.position.set(5, 0, 30);
  group33.rotateX(-20 * THREE.MathUtils.DEG2RAD);
  group33.scale.set(0.8, 0.8, 0.8);
  const mixers33 = [char33Left.scene, char33Right.scene].map(
    (root) => new THREE.AnimationMixer(root),
  );
  const actions33 = mixers33.map((mixer, index) =>
    animationActions(mixer, clips33[index]),
  );
  let facingRight33 = false;
  let walking33 = false;
  let listening33 = false;
  let current33: CharacterAnimation = "idle";
  const bili22Position = currentPosition22.clone();
  const currentPosition33 = new THREE.Vector2(
    group33.position.x,
    group33.position.z,
  );

  const setAnimation33 = (next: CharacterAnimation, duration = 0.3): void => {
    if (next === current33) return;
    for (const actions of actions33) {
      crossFadeAnimation(actions[current33], actions[next], duration);
    }
    current33 = next;
  };
  const setFacing33 = (right: boolean): void => {
    facingRight33 = right;
    char33Left.scene.visible = !right;
    char33Right.scene.visible = right;
  };
  const onBili22Move = (position: THREE.Vector2): void => {
    bili22Position.copy(position);
  };
  const onListen33 = (): void => {
    if (listening33) return;
    listening33 = true;
    for (const actions of actions33) {
      actions.lean.clampWhenFinished = true;
      actions.lean.setLoop(THREE.LoopOnce, 1);
    }
    setAnimation33("lean", 0.3);
  };
  eventBus.on("bili22Move", onBili22Move);
  eventBus.on("listen", onListen33);

  let disposed = false;
  return {
    update(deltaTime: number): void {
      if (disposed) return;
      for (const mixer of mixers22) mixer.update(deltaTime);

      if (target22.distanceTo(currentPosition22) > 0.1) {
        if (currentPosition22.x > target22.x && facingRight22) {
          setFacing22(false);
        } else if (currentPosition22.x < target22.x && !facingRight22) {
          setFacing22(true);
        }
        if (!walking22 && !listening22) {
          walking22 = true;
          setAnimation22("walk");
          audioManager.playEffect("walk");
        }
        const step = target22
          .clone()
          .sub(currentPosition22)
          .normalize()
          .multiplyScalar(5 * deltaTime);
        const groundHeight22 = groundY(group22.position);
        currentPosition22.add(step);
        group22.position.set(
          currentPosition22.x,
          groundHeight22,
          currentPosition22.y,
        );
        eventBus.emit("bili22Move", currentPosition22);
      } else if (walking22) {
        walking22 = false;
        if (!listening22) setAnimation22("idle");
        currentPosition22.copy(target22);
        group22.position.x = currentPosition22.x;
        group22.position.z = currentPosition22.y;
        audioManager.stopEffect("walk");
        eventBus.emit("bili22Move", currentPosition22);
      }

      for (const mixer of mixers33) mixer.update(deltaTime);
      if (bili22Position.distanceTo(currentPosition33) - 5 > 0.2) {
        if (currentPosition33.x > bili22Position.x && facingRight33) {
          setFacing33(false);
        } else if (currentPosition33.x < bili22Position.x && !facingRight33) {
          setFacing33(true);
        }
        if (!walking33 && !listening33) {
          walking33 = true;
          setAnimation33("walk");
        }
        const step = bili22Position
          .clone()
          .sub(currentPosition33)
          .normalize()
          .multiplyScalar(4 * deltaTime);
        const groundHeight33 = groundY(group33.position);
        currentPosition33.add(step);
        group33.position.set(
          currentPosition33.x,
          groundHeight33,
          currentPosition33.y,
        );
      } else if (walking33) {
        walking33 = false;
        if (!listening33) setAnimation33("idle");
        const offset = currentPosition33
          .clone()
          .sub(bili22Position)
          .normalize()
          .multiplyScalar(5);
        const groundHeight33 = groundY(group33.position);
        currentPosition33.copy(bili22Position).add(offset);
        group33.position.set(
          currentPosition33.x,
          groundHeight33,
          currentPosition33.y,
        );
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      removeLeanListeners();
      eventBus.off("moveTo", onMoveTo);
      eventBus.off("listen", onListen22);
      eventBus.off("bili22Move", onBili22Move);
      eventBus.off("listen", onListen33);
      audioManager.stopEffect("walk");
      for (const mixer of [...mixers22, ...mixers33]) {
        mixer.stopAllAction();
      }
      scene.remove(group22, group33);
    },
  };
}
