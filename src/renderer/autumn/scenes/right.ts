import gsap from "gsap";
import * as THREE from "three";
import { RuntimeScope } from "../../runtime-scope";
import {
  type AutumnTemplateRepository,
  disposeGltfInstances,
} from "../AutumnTemplateRepository";
import type { AutumnAudioManager } from "../audio";
import type { ExtensionEventBus } from "../event-bus";
import { setupLeafParticles } from "../particles";
import {
  SceneConstructionScope,
  type SceneData,
  setupSphericalCameraFollow,
} from "../scene";
import { type AsepriteData, createSpriteAnimator } from "../sprite-animator";

export function createRightScene(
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
    const right = templates.instantiateModel("rightSceneModel");
    const bell = templates.instantiateModel("bellModel");
    construction.addCleanup(() => disposeGltfInstances([right, bell]));
    scene.add(right.scene, bell.scene);
    const camera = right.cameras[0];
    if (!camera) throw new Error("[AutumnRenderer] Right camera missing");
    if (!bell.animations[0]) {
      throw new Error("[AutumnRenderer] Bell animation clip is missing");
    }

    let cameraFollowEnabled = false;

    const rainbowMesh = bell.scene.children[1] as THREE.Mesh | undefined;
    if (!rainbowMesh) {
      throw new Error("[AutumnRenderer] Rainbow mesh is missing");
    }
    const sourceMaterial = rainbowMesh?.material as
      | THREE.MeshStandardMaterial
      | undefined;
    const rainbowTexture = sourceMaterial?.map?.clone() ?? null;
    if (rainbowTexture) {
      rainbowTexture.wrapS = THREE.RepeatWrapping;
      rainbowTexture.wrapT = THREE.RepeatWrapping;
      rainbowTexture.needsUpdate = true;
    }
    const rainbowMaterial = new THREE.ShaderMaterial({
      lights: false,
      transparent: true,
      uniforms: {
        map: { value: rainbowTexture },
        opacity: { value: 0 },
      },
      vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
      fragmentShader: `
      uniform sampler2D map;
      uniform float opacity;
      varying vec2 vUv;
      void main() {
        gl_FragColor = texture(map, vUv);
        gl_FragColor.a *= opacity;
      }
    `,
    });
    construction.addCleanup(() => {
      rainbowMaterial.dispose();
      rainbowTexture?.dispose();
    });
    if (rainbowMesh) rainbowMesh.material = rainbowMaterial;

    const waterfallTexture = templates.cloneTexture("waterfallImage");
    const waterfall = construction.own(
      (() => {
        try {
          return createSpriteAnimator(
            waterfallTexture,
            templates.atlas<AsepriteData>("waterfallAtlas"),
          );
        } catch (error) {
          waterfallTexture.dispose();
          throw error;
        }
      })(),
      (value) => value.dispose(),
    );
    waterfall.instance.position.set(-0.42, -1.38, -2.4);
    waterfall.instance.scale.set(4.0704, 1.3 * 1.28, 1);
    waterfall.animations[0].setFrame(0);
    scene.add(waterfall.instance);

    const bellMixer = new THREE.AnimationMixer(bell.scene.children[0]);
    construction.addCleanup(() => bellMixer.stopAllAction());
    const bellAction = bellMixer.clipAction(bell.animations[0]);
    bellAction.setLoop(THREE.LoopOnce, 1);
    const particles = construction.own(
      setupLeafParticles(
        scene,
        [
          templates.texture("leaf01Image"),
          templates.texture("leaf02Image"),
          templates.texture("leaf03Image"),
        ],
        {
          countPerTexture: 6,
          positionRange: {
            x: [-0.15, 0.15],
            y: [-0.05, 0.05],
            z: [-0.01, 0.01],
          },
          initialVelocity: {
            x: [-0.267, -0.067],
            y: [-0.4, -0.2],
            z: [0.04, 0.06],
          },
          velocityDelta: { x: -0.002, y: -0.001, z: 0 },
          // 右场景的叶子离相机较近，r184 下实测使用官方尺寸 0.3 即可。
          size: 0.3,
          visible: false,
          groupPosition: [1.2, -0.8, -0.4],
          depthTest: true,
        },
      ),
      (value) => value.dispose(),
    );

    let rainbowAnimating = false;
    let leavesAnimating = false;
    let bellAnimating = false;
    let removeBellFinished = (): void => {};
    const handleHotspot = (name: string): void => {
      if (name === "bell" && !bellAnimating) {
        bellAnimating = true;
        audioManager.playEffect("bell");
        bellAction.reset().play();
        const onFinished = (
          event: THREE.Event & { action?: THREE.AnimationAction },
        ) => {
          if (event.action !== bellAction) return;
          removeBellFinished();
          bellAction.stop();
          bellAnimating = false;
        };
        bellMixer.addEventListener("finished", onFinished);
        removeBellFinished = () =>
          bellMixer.removeEventListener("finished", onFinished);
      } else if (name === "rainbow" && !rainbowAnimating) {
        rainbowAnimating = true;
        audioManager.playEffect("rainbow");
        gsap.to(rainbowMaterial.uniforms.opacity, {
          value: 0.8,
          duration: 1.8,
          onComplete: () => {
            if (runtime.disposed) return;
            gsap.to(rainbowMaterial.uniforms.opacity, {
              value: 0,
              duration: 1.8,
              onComplete: () => {
                if (!runtime.disposed) rainbowAnimating = false;
              },
            });
          },
        });
      } else if (name === "leaves" && !leavesAnimating) {
        leavesAnimating = true;
        audioManager.playEffect("leaves");
        particles.reset();
        particles.group.visible = true;
        runtime.setTimeout(() => {
          particles.group.visible = false;
          leavesAnimating = false;
        }, 3000);
      }
    };
    eventBus.on("clickArea", handleHotspot);
    runtime.addCleanup(() => eventBus.off("clickArea", handleHotspot));
    runtime.addCleanup(() => {
      removeBellFinished();
      gsap.killTweensOf(rainbowMaterial.uniforms.opacity);
    });

    const target = new THREE.Vector3(0, 0, 4.25);
    const follow = construction.own(
      setupSphericalCameraFollow(
        camera,
        {
          target,
          radius: camera.position.distanceTo(target),
          maxTheta: 5 * THREE.MathUtils.DEG2RAD,
          minTheta: -5 * THREE.MathUtils.DEG2RAD,
          maxPhi: 80 * THREE.MathUtils.DEG2RAD,
          minPhi: 76 * THREE.MathUtils.DEG2RAD,
        },
        autumnRoot,
      ),
      (value) => value.dispose(),
    );
    // 入场偏移只用于推镜，跟随半径取模型相机的原始位置。
    camera.position.z += 0.2;

    let disposed = false;
    return {
      scene,
      camera,
      async enter(): Promise<void> {
        const waiter = runtime.createWaiter<void>();
        const tween = gsap.to(camera.position, {
          z: camera.position.z - 0.2,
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
        waterfall.animations[0].update(deltaTime);
        if (bellAnimating) bellMixer.update(deltaTime);
        if (particles.group.visible) particles.update(deltaTime);
      },
      dispose(): void {
        if (disposed) return;
        disposed = true;
        runtime.dispose();
        follow.dispose();
        waterfall.dispose();
        bellMixer.stopAllAction();
        particles.dispose();
        rainbowMaterial.dispose();
        rainbowTexture?.dispose();
        disposeGltfInstances([right, bell]);
        scene.clear();
      },
    };
  });
}
