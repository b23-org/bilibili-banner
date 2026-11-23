import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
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

function autumnSources(directory: string): string[] {
  const sources: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = resolve(directory, name);
    if (statSync(path).isDirectory()) {
      sources.push(...autumnSources(path));
    } else if (path.endsWith(".ts")) {
      sources.push(readFileSync(path, "utf8"));
    }
  }
  return sources;
}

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

describe("AutumnRenderer 模板与资源边界", () => {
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

  it("季节代码不包含运行期 URL 资产加载旁路", () => {
    const source = autumnSources(resolve("src/renderer/autumn")).join("\n");
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/\.(?:load|loadAsync)\s*\(/);
    expect(source).not.toMatch(/\b(?:TextureLoader|AudioLoader)\b/);
    expect(source).not.toMatch(/resolveAssetUrl|BASE_PATH|extensions\/autumn/);
  });

  it("折叠视频、控制条和响应式恢复具备显式防线", () => {
    const renderer = readFileSync(
      resolve("src/renderer/autumn/AutumnRenderer.ts"),
      "utf8",
    );
    const scene = readFileSync(resolve("src/renderer/autumn/scene.ts"), "utf8");

    expect(renderer).toContain('opacity: "1"');
    expect(renderer).toContain("restoreCollapsedInlineSize()");
    expect(renderer).toContain("this.sceneHeight()");
    expect(scene).toContain("controlsHost.appendChild(this.controls)");
    expect(scene).not.toContain("root.appendChild(this.controls)");
  });

  it("prepare 在首个 await 前取得单飞所有权，并接入运行期错误通道", () => {
    const renderer = readFileSync(
      resolve("src/renderer/autumn/AutumnRenderer.ts"),
      "utf8",
    );
    const preparing = renderer.indexOf('this.preparationState = "preparing"');
    const load = renderer.indexOf("await loadRefAssets");

    expect(preparing).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(preparing);
    expect(renderer).toContain("reportRuntimeFailure(error)");
  });

  it("离白后先恢复热点，再等待子场景相机动画", () => {
    const source = readFileSync(
      resolve("src/renderer/autumn/scene.ts"),
      "utf8",
    );
    const hotspots = source.indexOf(
      "this.cleanupHotspots = this.setupHotspots(target)",
    );
    const enter = source.indexOf("if (next.enter) await next.enter()");

    expect(hotspots).toBeGreaterThan(-1);
    expect(enter).toBeGreaterThan(hotspots);
  });

  it("渲染成功后才预约下一帧，并保留旧版右场景落叶尺寸", () => {
    const scene = readFileSync(resolve("src/renderer/autumn/scene.ts"), "utf8");
    const right = readFileSync(
      resolve("src/renderer/autumn/scenes/right.ts"),
      "utf8",
    );
    const render = scene.indexOf("this.composer.render()");
    const nextFrame = scene.indexOf(
      "this.runtime.requestAnimationFrame(tick)",
      render,
    );

    expect(render).toBeGreaterThan(-1);
    expect(nextFrame).toBeGreaterThan(render);
    expect(right).toContain("size: 0.3,");
  });

  it("地面名称兼容 UTF-8 与历史 Latin-1 乱码", () => {
    const mojibake = String.fromCharCode(0xe5, 0x9c, 0xb0, 0xe9, 0x9d, 0xa2);
    expect(decodeLatin1ToUtf8("地面")).toBe("地面");
    expect(decodeLatin1ToUtf8(mojibake)).toBe("地面");
  });
});
