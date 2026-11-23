import gsap from "gsap";
import * as THREE from "three";
import { RuntimeScope } from "../../runtime-scope";
import type {
  AutumnAtlasKey,
  AutumnImageKey,
  AutumnTemplateRepository,
} from "../AutumnTemplateRepository";
import { disposeGltfInstances } from "../AutumnTemplateRepository";
import type { AutumnAudioManager } from "../audio";
import type { ExtensionEventBus } from "../event-bus";
import {
  SceneConstructionScope,
  type SceneData,
  setupSphericalCameraFollow,
} from "../scene";
import { type AsepriteData, createSpriteAnimator } from "../sprite-animator";

export function createLeftScene(
  templates: AutumnTemplateRepository,
  eventBus: ExtensionEventBus,
  audioManager: AutumnAudioManager,
  autumnRoot: HTMLElement,
): SceneData {
  const construction = new SceneConstructionScope();
  return construction.run(() => {
    const runtime = construction.own(new RuntimeScope(), (value) =>
      value.dispose(),
    );
    const scene = new THREE.Scene();
    construction.addCleanup(() => scene.clear());
    scene.add(new THREE.AmbientLight(0xffffff, 0.25));

    const left = templates.instantiateModel("leftSceneModel");
    const seagull = templates.instantiateModel("seagullModel");
    construction.addCleanup(() => disposeGltfInstances([left, seagull]));
    scene.add(left.scene);
    const camera = left.cameras[0];
    if (!camera) throw new Error("[AutumnRenderer] Left camera missing");
    if (seagull.animations.length < 3) {
      throw new Error(
        "[AutumnRenderer] Seagull animation clips are incomplete",
      );
    }

    let cameraFollowEnabled = false;

    const sprite = (image: AutumnImageKey, atlas: AutumnAtlasKey) => {
      const texture = templates.cloneTexture(image);
      try {
        return createSpriteAnimator(
          texture,
          templates.atlas<AsepriteData>(atlas),
        );
      } catch (error) {
        texture.dispose();
        throw error;
      }
    };
    const people = construction.own(
      sprite("peopleImage", "peopleAtlas"),
      (value) => value.dispose(),
    );
    people.instance.position.set(0.4, -0.56, 2.4923);
    people.instance.scale.set(2.43 * 0.17, 0.2397, 1);
    people.animations[0].setFrame(0);
    scene.add(people.instance);

    const sea = construction.own(sprite("seaImage", "seaAtlas"), (value) =>
      value.dispose(),
    );
    sea.instance.position.set(1.249, -1.635, -5.72);
    sea.instance.scale.set(1.68, 0.54, 1);
    scene.add(sea.instance);

    const whale = construction.own(
      sprite("whaleImage", "whaleAtlas"),
      (value) => value.dispose(),
    );
    whale.instance.position.set(1.249, -1.52, -5.7);
    whale.instance.visible = false;
    scene.add(whale.instance);

    const seagullSprites = Array.from({ length: 3 }, () => {
      const value = construction.own(
        sprite("seagullImage", "seagullAtlas"),
        (spriteValue) => spriteValue.dispose(),
      );
      value.instance.scale.set(0.1, 0.1, 1);
      value.instance.visible = false;
      scene.add(value.instance);
      return value;
    });
    const seagullMixer = new THREE.AnimationMixer(seagull.scene);
    construction.addCleanup(() => seagullMixer.stopAllAction());
    const seagullActions = seagull.animations.map((clip) => {
      const action = seagullMixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce, 1);
      return action;
    });

    let peopleAnimating = false;
    let whaleAnimating = false;
    let seagullAnimating = false;
    const handleHotspot = (name: string): void => {
      if (name === "people" && !peopleAnimating) {
        peopleAnimating = true;
        audioManager.playEffect("peoples");
        void people.animations[0].playOnce().then(() => {
          if (runtime.disposed) return;
          peopleAnimating = false;
        });
      } else if (name === "whale" && !whaleAnimating) {
        whaleAnimating = true;
        audioManager.playEffect("whale");
        whale.instance.visible = true;
        void whale.animations[0].playOnce().then(() => {
          if (runtime.disposed) return;
          whale.instance.visible = false;
          whaleAnimating = false;
        });
      } else if (name === "seagull" && !seagullAnimating) {
        seagullAnimating = true;
        audioManager.playEffect("bell");
        for (let index = 0; index < seagullSprites.length; index++) {
          seagullActions[index]?.reset().play();
          seagullSprites[index].instance.visible = true;
        }
        runtime.setTimeout(() => {
          for (let index = 0; index < seagullSprites.length; index++) {
            seagullSprites[index].instance.visible = false;
            seagullActions[index]?.stop();
          }
          seagullAnimating = false;
        }, 3500);
      }
    };
    eventBus.on("clickArea", handleHotspot);
    runtime.addCleanup(() => eventBus.off("clickArea", handleHotspot));

    const target = new THREE.Vector3(0, 0, 4.2);
    const follow = construction.own(
      setupSphericalCameraFollow(
        camera,
        {
          target,
          radius: camera.position.distanceTo(target),
          // 宣传视频中的默认构图，保留左右、上下视差的原有边界。
          centerTheta: 1.2 * THREE.MathUtils.DEG2RAD,
          centerPhi: 77 * THREE.MathUtils.DEG2RAD,
          maxTheta: 5 * THREE.MathUtils.DEG2RAD,
          minTheta: -5 * THREE.MathUtils.DEG2RAD,
          maxPhi: 79 * THREE.MathUtils.DEG2RAD,
          minPhi: 74 * THREE.MathUtils.DEG2RAD,
        },
        autumnRoot,
      ),
      (value) => value.dispose(),
    );
    camera.position.z += 0.3;

    let disposed = false;
    return {
      scene,
      camera,
      async enter(): Promise<void> {
        const waiter = runtime.createWaiter<void>();
        const tween = gsap.to(camera.position, {
          z: camera.position.z - 0.3,
          duration: 3,
          ease: "power2.inOut",
          onComplete: () => waiter.resolve(),
        });
        const unregister = runtime.addCleanup(() => tween.kill());
        try {
          await waiter.promise;
          cameraFollowEnabled = true;
        } finally {
          unregister();
        }
      },
      update(deltaTime): void {
        if (disposed) return;
        if (cameraFollowEnabled) follow.update();
        if (peopleAnimating) people.animations[0].update(deltaTime);
        sea.animations[0].update(deltaTime);
        if (whaleAnimating) whale.animations[0].update(deltaTime);
        if (seagullAnimating) {
          seagullMixer.update(deltaTime);
          for (let index = 0; index < seagullSprites.length; index++) {
            const source = seagull.scene.children[index];
            if (source) {
              seagullSprites[index].instance.position.copy(source.position);
              seagullSprites[index].instance.position.z -= 0.5;
            }
            seagullSprites[index].animations[0].update(deltaTime);
          }
        }
      },
      dispose(): void {
        if (disposed) return;
        disposed = true;
        runtime.dispose();
        follow.dispose();
        people.dispose();
        sea.dispose();
        whale.dispose();
        for (const value of seagullSprites) value.dispose();
        seagullMixer.stopAllAction();
        disposeGltfInstances([left, seagull]);
        scene.clear();
      },
    };
  });
}
