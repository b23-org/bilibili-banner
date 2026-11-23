import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { AssetMap } from "../../core/asset-map";
import type { Autumn2022Assets, Autumn2022Config } from "../../types";
import type { PreparationScope } from "../preparation-scope";

export const AUTUMN_MODEL_KEYS = [
  "mainSceneModel",
  "character22LeftModel",
  "character22RightModel",
  "character33LeftModel",
  "character33RightModel",
  "leftSceneModel",
  "seagullModel",
  "rightSceneModel",
  "bellModel",
] as const satisfies readonly (keyof Autumn2022Assets)[];

export const AUTUMN_IMAGE_KEYS = [
  "leaf01Image",
  "leaf02Image",
  "leaf03Image",
  "butterflyImage",
  "peopleImage",
  "seaImage",
  "seagullImage",
  "whaleImage",
  "waterfallImage",
] as const satisfies readonly (keyof Autumn2022Assets)[];

export const AUTUMN_ATLAS_KEYS = [
  "butterflyAtlas",
  "peopleAtlas",
  "seaAtlas",
  "seagullAtlas",
  "whaleAtlas",
  "waterfallAtlas",
] as const satisfies readonly (keyof Autumn2022Assets)[];

export const AUTUMN_AUDIO_KEYS = [
  "mainBackgroundAudio",
  "mainRecordingAudio",
  "mainWalkAudio",
  "leftBackgroundAudio",
  "leftPeopleAudio",
  "leftBellAudio",
  "leftWhaleAudio",
  "rightBackgroundAudio",
  "rightRainbowAudio",
  "rightBellAudio",
  "rightLeavesAudio",
] as const satisfies readonly (keyof Autumn2022Assets)[];

export type AutumnModelKey = (typeof AUTUMN_MODEL_KEYS)[number];
export type AutumnImageKey = (typeof AUTUMN_IMAGE_KEYS)[number];
export type AutumnAtlasKey = (typeof AUTUMN_ATLAS_KEYS)[number];
export type AutumnAudioKey = (typeof AUTUMN_AUDIO_KEYS)[number];

interface ParsedJob {
  run(): Promise<void>;
}

function nodePath(
  root: THREE.Object3D,
  target: THREE.Object3D,
): number[] | null {
  if (root === target) return [];
  for (let index = 0; index < root.children.length; index++) {
    const childPath = nodePath(root.children[index], target);
    if (childPath) return [index, ...childPath];
  }
  return null;
}

function resolveNodePath(
  root: THREE.Object3D,
  path: readonly number[],
): THREE.Object3D | null {
  let current: THREE.Object3D | undefined = root;
  for (const index of path) current = current.children[index];
  return current ?? null;
}

export function cloneGltfTemplate(template: GLTF, key = "model"): GLTF {
  const scene = cloneSkeleton(template.scene) as THREE.Group;
  const cameras = template.cameras.map((camera) => {
    const path = nodePath(template.scene, camera);
    if (!path) {
      throw new Error(`[AutumnRenderer] Camera is outside model scene: ${key}`);
    }
    const clone = resolveNodePath(scene, path);
    if (!(clone instanceof THREE.Camera)) {
      throw new Error(`[AutumnRenderer] Camera clone not found: ${key}`);
    }
    return clone;
  });
  return {
    ...template,
    scene,
    scenes: [scene],
    cameras,
    animations: [...template.animations],
  };
}

function collectMaterialTextures(
  material: THREE.Material,
  textures: Set<THREE.Texture>,
): void {
  for (const value of Object.values(material)) {
    if (value instanceof THREE.Texture) textures.add(value);
  }
}

export function disposeGltfTemplates(
  models: Iterable<GLTF>,
  { closeImages = true }: { closeImages?: boolean } = {},
): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  for (const gltf of models) {
    for (const scene of gltf.scenes) {
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry) geometries.add(mesh.geometry);
        const meshMaterials = mesh.material
          ? Array.isArray(mesh.material)
            ? mesh.material
            : [mesh.material]
          : [];
        for (const material of meshMaterials) {
          materials.add(material);
          collectMaterialTextures(material, textures);
        }
      });
    }
  }

  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  const imageBitmaps = new Set<ImageBitmap>();
  for (const texture of textures) {
    const image = texture.source?.data;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) {
      imageBitmaps.add(image);
    }
    texture.dispose();
  }
  if (closeImages) {
    for (const image of imageBitmaps) image.close();
  }
}

/**
 * 仅释放 GLTF 实例独占的 GPU 状态。Geometry/Material/Texture 仍由模板仓库共享，
 * 不得在场景切换时销毁。
 */
export function disposeGltfInstances(models: Iterable<GLTF>): void {
  const skeletons = new Set<THREE.Skeleton>();
  const instancedMeshes = new Set<THREE.InstancedMesh>();
  for (const gltf of models) {
    gltf.scene.traverse((object) => {
      if (object instanceof THREE.SkinnedMesh) {
        skeletons.add(object.skeleton);
      }
      if (object instanceof THREE.InstancedMesh) {
        instancedMeshes.add(object);
      }
    });
  }
  for (const skeleton of skeletons) skeleton.dispose();
  for (const mesh of instancedMeshes) mesh.dispose();
}

async function runBounded(
  jobs: readonly ParsedJob[],
  concurrency: number,
): Promise<void> {
  let cursor = 0;
  const errors: unknown[] = [];
  const workers = Array.from(
    { length: Math.min(concurrency, jobs.length) },
    async () => {
      while (cursor < jobs.length) {
        const index = cursor++;
        try {
          await jobs[index].run();
        } catch (error) {
          errors.push(error);
        }
      }
    },
  );
  await Promise.allSettled(workers);
  if (errors.length > 0) throw errors[0];
}

export class AutumnTemplateRepository {
  private disposed = false;

  private constructor(
    private readonly models: Map<AutumnModelKey, GLTF>,
    private readonly textures: Map<AutumnImageKey, THREE.Texture>,
    private readonly atlases: Map<AutumnAtlasKey, unknown>,
    private readonly audioBuffers: Map<AutumnAudioKey, AudioBuffer>,
  ) {}

  public static async prepare(
    config: Autumn2022Config,
    assets: AssetMap,
    audioContext: AudioContext,
    scope: PreparationScope,
  ): Promise<AutumnTemplateRepository> {
    const models = new Map<AutumnModelKey, GLTF>();
    const textures = new Map<AutumnImageKey, THREE.Texture>();
    const atlases = new Map<AutumnAtlasKey, unknown>();
    const audioBuffers = new Map<AutumnAudioKey, AudioBuffer>();

    for (const key of AUTUMN_IMAGE_KEYS) {
      const texture = scope.own(
        new THREE.Texture(assets.getImage(config.assets[key].src)),
        (value) => value.dispose(),
      );
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
      textures.set(key, texture);
    }
    for (const key of AUTUMN_ATLAS_KEYS) {
      atlases.set(key, assets.getJson(config.assets[key].src));
    }

    const loadingManager = new THREE.LoadingManager();
    loadingManager.setURLModifier((url) => {
      if (/^(?:blob:|data:)/i.test(url)) return url;
      throw new Error(`[AutumnRenderer] GLB attempted external load: ${url}`);
    });
    const jobs: ParsedJob[] = [];

    for (const key of AUTUMN_MODEL_KEYS) {
      const buffer = assets.takeArrayBuffer(config.assets[key].src);
      jobs.push({
        async run() {
          scope.throwIfInvalid();
          const loader = new GLTFLoader(loadingManager);
          const gltf = await loader.parseAsync(buffer, "");
          scope.own(gltf, (value) => disposeGltfTemplates([value]));
          scope.throwIfInvalid();
          models.set(key, gltf);
        },
      });
    }
    for (const key of AUTUMN_AUDIO_KEYS) {
      const buffer = assets.takeArrayBuffer(config.assets[key].src);
      jobs.push({
        async run() {
          scope.throwIfInvalid();
          const decoded = await audioContext.decodeAudioData(buffer);
          scope.throwIfInvalid();
          audioBuffers.set(key, decoded);
        },
      });
    }

    await runBounded(jobs, 2);
    scope.throwIfInvalid();
    return new AutumnTemplateRepository(
      models,
      textures,
      atlases,
      audioBuffers,
    );
  }

  public instantiateModel(key: AutumnModelKey): GLTF {
    this.assertAvailable();
    const template = this.require(this.models, key);
    return cloneGltfTemplate(template, key);
  }

  public texture(key: AutumnImageKey): THREE.Texture {
    this.assertAvailable();
    return this.require(this.textures, key);
  }

  public cloneTexture(key: AutumnImageKey): THREE.Texture {
    const texture = this.texture(key).clone();
    texture.needsUpdate = true;
    return texture;
  }

  public atlas<T>(key: AutumnAtlasKey): T {
    this.assertAvailable();
    return this.require(this.atlases, key) as T;
  }

  public audio(key: AutumnAudioKey): AudioBuffer {
    this.assertAvailable();
    return this.require(this.audioBuffers, key);
  }

  /** 在旧 renderer 销毁前解除共享资源的 GPU 状态和 dispose 监听器。 */
  public releaseGpuResources(): void {
    if (this.disposed) return;
    // 保留 CPU 图像与模型；再次展开时 Three.js 会重新上传到新 context。
    disposeGltfTemplates(this.models.values(), { closeImages: false });
    for (const texture of this.textures.values()) texture.dispose();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    disposeGltfTemplates(this.models.values());
    for (const texture of this.textures.values()) texture.dispose();
    this.models.clear();
    this.textures.clear();
    this.atlases.clear();
    this.audioBuffers.clear();
  }

  private require<K, V>(map: Map<K, V>, key: K): V {
    const value = map.get(key);
    if (value === undefined) {
      throw new Error(
        `[AutumnRenderer] Missing template asset: ${String(key)}`,
      );
    }
    return value;
  }

  private assertAvailable(): void {
    if (this.disposed) {
      throw new Error("[AutumnRenderer] Template repository is disposed");
    }
  }
}
