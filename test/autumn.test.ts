import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { describe, expect, it, vi } from "vitest";
import {
  AUTUMN_ATLAS_KEYS,
  AUTUMN_AUDIO_KEYS,
  AUTUMN_IMAGE_KEYS,
  AUTUMN_MODEL_KEYS,
  cloneGltfTemplate,
  disposeGltfInstances,
  disposeGltfTemplates,
} from "../src/renderer/autumn/AutumnTemplateRepository";
import {
  decodeLatin1ToUtf8,
  SceneConstructionScope,
} from "../src/renderer/autumn/scene";
import { createSpriteAnimator } from "../src/renderer/autumn/sprite-animator";

function gltf(scene: THREE.Group, cameras: THREE.Camera[] = []): GLTF {
  return {
    animations: [],
    cameras,
    scene,
    scenes: [scene],
    asset: { version: "2.0" },
    parser: {},
    userData: {},
  } as unknown as GLTF;
}

describe("AutumnRenderer 模板所有权与纯逻辑", () => {
  it("完整声明 9 模型、9 图片、6 图集与 11 音频", () => {
    expect(AUTUMN_MODEL_KEYS).toHaveLength(9);
    expect(AUTUMN_IMAGE_KEYS).toHaveLength(9);
    expect(AUTUMN_ATLAS_KEYS).toHaveLength(6);
    expect(AUTUMN_AUDIO_KEYS).toHaveLength(11);
  });

  it("克隆场景树并把 camera 映射到克隆树", () => {
    const scene = new THREE.Group();
    const nested = new THREE.Group();
    const camera = new THREE.PerspectiveCamera();
    nested.add(camera);
    scene.add(nested);

    const template = gltf(scene, [camera]);
    const instance = cloneGltfTemplate(template, "camera-model");

    expect(instance.scene).not.toBe(template.scene);
    expect(instance.cameras[0]).not.toBe(camera);
    expect(instance.cameras[0]).toBe(instance.scene.children[0].children[0]);
    expect(instance.animations).not.toBe(template.animations);
  });

  it("带 skin 的模型实例拥有独立 Skeleton 与 Bone", () => {
    const scene = new THREE.Group();
    const bone = new THREE.Bone();
    const mesh = new THREE.SkinnedMesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial(),
    );
    mesh.name = "character";
    mesh.add(bone);
    mesh.bind(new THREE.Skeleton([bone]));
    scene.add(mesh);

    const instance = cloneGltfTemplate(gltf(scene), "skinned-character");
    const cloned = instance.scene.getObjectByName(
      "character",
    ) as THREE.SkinnedMesh;

    expect(cloned).not.toBe(mesh);
    expect(cloned.skeleton).not.toBe(mesh.skeleton);
    expect(cloned.skeleton.bones[0]).not.toBe(mesh.skeleton.bones[0]);
  });

  it("共享 Geometry、Material 与 Texture 最终只释放一次", () => {
    const geometry = new THREE.BufferGeometry();
    const texture = new THREE.Texture();
    const material = new THREE.MeshBasicMaterial({ map: texture });
    const scene = new THREE.Group();
    scene.add(
      new THREE.Mesh(geometry, material),
      new THREE.Mesh(geometry, material),
    );
    const geometryDispose = vi.spyOn(geometry, "dispose");
    const materialDispose = vi.spyOn(material, "dispose");
    const textureDispose = vi.spyOn(texture, "dispose");

    disposeGltfTemplates([gltf(scene), gltf(scene)]);

    expect(geometryDispose).toHaveBeenCalledTimes(1);
    expect(materialDispose).toHaveBeenCalledTimes(1);
    expect(textureDispose).toHaveBeenCalledTimes(1);
  });

  it("场景实例释放独占 Skeleton 与 InstancedMesh GPU 状态", () => {
    const scene = new THREE.Group();
    const bone = new THREE.Bone();
    const skinned = new THREE.SkinnedMesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial(),
    );
    skinned.add(bone);
    skinned.bind(new THREE.Skeleton([bone]));
    const instanced = new THREE.InstancedMesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial(),
      1,
    );
    scene.add(skinned, instanced);
    const skeletonDispose = vi.spyOn(skinned.skeleton, "dispose");
    const instancedDispose = vi.spyOn(instanced, "dispose");

    disposeGltfInstances([gltf(scene)]);

    expect(skeletonDispose).toHaveBeenCalledTimes(1);
    expect(instancedDispose).toHaveBeenCalledTimes(1);
  });

  it("场景构造失败时按反向顺序回滚局部所有权", () => {
    const scope = new SceneConstructionScope();
    const order: number[] = [];

    expect(() =>
      scope.run(() => {
        scope.addCleanup(() => order.push(1));
        scope.addCleanup(() => order.push(2));
        throw new Error("construction failed");
      }),
    ).toThrow("construction failed");
    expect(order).toEqual([2, 1]);
  });

  it("sprite waiter 在销毁时主动完成且销毁幂等", async () => {
    const texture = new THREE.Texture();
    const dispose = vi.spyOn(texture, "dispose");
    const sprite = createSpriteAnimator(texture, {
      frames: [
        {
          frame: { x: 0, y: 0, w: 1, h: 1 },
          spriteSourceSize: { x: 0, y: 0, w: 1, h: 1 },
          sourceSize: { w: 1, h: 1 },
          duration: 100,
        },
      ],
      meta: {
        size: { w: 1, h: 1 },
        frameTags: [{ name: "idle", from: 0, to: 0, direction: "forward" }],
      },
    });
    const completion = sprite.animations[0].playOnce();

    sprite.dispose();
    sprite.dispose();
    await expect(completion).resolves.toBeUndefined();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("地面名称兼容 UTF-8 与历史 Latin-1 乱码", () => {
    const mojibake = String.fromCharCode(0xe5, 0x9c, 0xb0, 0xe9, 0x9d, 0xa2);
    expect(decodeLatin1ToUtf8("地面")).toBe("地面");
    expect(decodeLatin1ToUtf8(mojibake)).toBe("地面");
  });
});
