import * as THREE from "three";
import {
  type AutumnTemplateRepository,
  disposeGltfInstances,
} from "../AutumnTemplateRepository";
import type { AutumnAudioManager } from "../audio";
import { setupButterfly } from "../butterfly";
import { setupCharacters } from "../character";
import type { ExtensionEventBus } from "../event-bus";
import { setupLeafParticles } from "../particles";
import {
  createMouseTracker,
  decodeLatin1ToUtf8,
  SceneConstructionScope,
  type SceneData,
} from "../scene";
import type { AsepriteData } from "../sprite-animator";

export function createMainScene(
  templates: AutumnTemplateRepository,
  eventBus: ExtensionEventBus,
  audioManager: AutumnAudioManager,
  autumnRoot: HTMLElement,
): SceneData {
  const construction = new SceneConstructionScope();
  return construction.run(() => {
    const scene = new THREE.Scene();
    construction.addCleanup(() => scene.clear());
    const main = templates.instantiateModel("mainSceneModel");
    const char22Left = templates.instantiateModel("character22LeftModel");
    const char22Right = templates.instantiateModel("character22RightModel");
    const char33Left = templates.instantiateModel("character33LeftModel");
    const char33Right = templates.instantiateModel("character33RightModel");
    construction.addCleanup(() =>
      disposeGltfInstances([
        main,
        char22Left,
        char22Right,
        char33Left,
        char33Right,
      ]),
    );

    main.scene.scale.set(10, 10, 10);
    scene.add(main.scene);
    const camera = main.cameras[0];
    if (!camera) throw new Error("[AutumnRenderer] Main camera missing");

    let ground: THREE.Object3D | undefined;
    main.scene.traverse((node) => {
      if (node.name === "地面" || decodeLatin1ToUtf8(node.name) === "地面") {
        ground = node;
      }
    });

    const characters = construction.own(
      setupCharacters({
        scene,
        models: { char22Left, char22Right, char33Left, char33Right },
        groundMesh: ground ?? main.scene,
        eventBus,
        audioManager,
      }),
      (value) => value.dispose(),
    );
    const particles = construction.own(
      setupLeafParticles(
        scene,
        [
          templates.texture("leaf01Image"),
          templates.texture("leaf02Image"),
          templates.texture("leaf03Image"),
        ],
        {
          countPerTexture: 64,
          positionRange: { x: [-50, 50], y: [0, 40], z: [10, 50] },
          initialVelocity: { x: 0, y: -1, z: 0 },
          velocityDelta: { x: 0.01, y: -0.01, z: 0.005 },
          // 官方主场景的点精灵尺寸为 0.5，升级到 Three.js r184 后按画面校准为 4。
          size: 4,
          visible: true,
          groupPosition: [0, 0, 0],
          depthTest: false,
          yResetThreshold: -5,
        },
      ),
      (value) => value.dispose(),
    );
    const butterflyTexture = templates.cloneTexture("butterflyImage");
    const butterfly = construction.own(
      (() => {
        try {
          return setupButterfly(scene, {
            texture: butterflyTexture,
            jsonData: templates.atlas<AsepriteData>("butterflyAtlas"),
          });
        } catch (error) {
          butterflyTexture.dispose();
          throw error;
        }
      })(),
      (value) => value.dispose(),
    );

    let transitionTriggered = false;
    const checkTransition = (position: THREE.Vector2): void => {
      if (transitionTriggered) return;
      if (position.x < -12 || position.x > 14) {
        transitionTriggered = true;
        eventBus.emit("listen", position.x < -12 ? "left" : "right");
        audioManager.playEffect("recording");
      }
    };
    const handleHotspot = (name: string): void => {
      const targets: Record<string, THREE.Vector3> = {
        left: new THREE.Vector3(-14.447, -0.053, 34.36),
        right: new THREE.Vector3(15.305, -0.015, 34.36),
      };
      const target = targets[name];
      if (target) eventBus.emit("moveTo", target);
    };
    eventBus.on("bili22Move", checkTransition);
    eventBus.on("clickArea", handleHotspot);
    construction.addCleanup(() => {
      eventBus.off("bili22Move", checkTransition);
      eventBus.off("clickArea", handleHotspot);
    });

    const clickableObjects = new Map<
      THREE.Object3D,
      (hits: THREE.Intersection[]) => void
    >();
    if (ground) {
      clickableObjects.set(ground, (hits) => {
        if (hits.length === 1) eventBus.emit("moveTo", hits[0].point);
      });
    }

    const tracker = construction.own(createMouseTracker(autumnRoot), (value) =>
      value.dispose(),
    );
    const smooth = { x: 0.5, y: 0.5 };
    const basePosition = camera.position.clone();
    let disposed = false;

    return {
      scene,
      camera,
      clickableObjects,
      update(deltaTime): void {
        if (disposed) return;
        smooth.x += 0.05 * (tracker.mousePercent.x - smooth.x);
        smooth.y += 0.05 * (tracker.mousePercent.y - smooth.y);
        camera.position.set(
          basePosition.x + (smooth.x - 0.5) / 2,
          basePosition.y + (0.5 - smooth.y) / 4,
          basePosition.z,
        );
        characters.update(deltaTime);
        particles.update(deltaTime);
        butterfly.update(deltaTime);
      },
      dispose(): void {
        if (disposed) return;
        disposed = true;
        eventBus.off("bili22Move", checkTransition);
        eventBus.off("clickArea", handleHotspot);
        clickableObjects.clear();
        characters.dispose();
        particles.dispose();
        butterfly.dispose();
        tracker.dispose();
        disposeGltfInstances([
          main,
          char22Left,
          char22Right,
          char33Left,
          char33Right,
        ]);
        scene.clear();
      },
    };
  });
}
