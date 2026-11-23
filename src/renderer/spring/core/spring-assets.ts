import type { AssetMap } from "../../../core/asset-map";
import type { Spring2022Assets, Spring2022Config } from "../../../types";

const LEGACY_KEYS = {
  sprite22: "player22Image",
  sprite22Atlas: "player22Atlas",
  sprite33: "character33Image",
  sprite33Atlas: "character33Atlas",
  count: "countImage",
  countAtlas: "countAtlas",
  sky: "backgroundSky",
  mountain: "backgroundMountain",
  clouds: "backgroundClouds",
  near: "backgroundNear",
  space: "backgroundSpace",
  shamrock1: "shamrock01Image",
  shamrock1Atlas: "shamrock01Atlas",
  shamrock2: "shamrock02Image",
  shamrock2Atlas: "shamrock02Atlas",
  shamrock3: "shamrock03Image",
  shamrock3Atlas: "shamrock03Atlas",
  shamrock4: "shamrock04Image",
  shamrock4Atlas: "shamrock04Atlas",
  shamrockTrap: "shamrockTrapImage",
  shamrockTrapAtlas: "shamrockTrapAtlas",
  shamrockLucky: "shamrockLuckyImage",
  shamrockLuckyAtlas: "shamrockLuckyAtlas",
  leaves1: "leaf01Image",
  leaves2: "leaf02Image",
  leaves3: "leaf03Image",
  leaves4: "leaf04Image",
  wind1: "wind01Image",
  wind1Atlas: "wind01Atlas",
  wind2: "wind02Image",
  wind2Atlas: "wind02Atlas",
  wind3: "wind03Image",
  wind3Atlas: "wind03Atlas",
  wind4: "wind04Image",
  wind4Atlas: "wind04Atlas",
  bird: "birdImage",
  birdAtlas: "birdAtlas",
  numbers2: "birdNumbersSmallImage",
  guideBubble: "guideBubble",
  guideBubbleOption: "guideBubbleOption",
  guideEndCover: "guideEndCover",
  guideShareBg: "guideShareBackground",
} as const satisfies Record<string, keyof Spring2022Assets>;

export type SpringAssetKey = keyof typeof LEGACY_KEYS;

export class SpringAssets {
  public constructor(
    private readonly map: AssetMap,
    private readonly config: Spring2022Config,
  ) {}

  public get<T>(key: SpringAssetKey): T {
    const ref = this.config.assets[LEGACY_KEYS[key]];
    switch (ref.type) {
      case "image":
        return this.map.getImage(ref.src) as unknown as T;
      case "json":
        return this.map.getJson<T>(ref.src);
      default:
        throw new Error(`[SpringAssets] ${key} is not an image or JSON asset`);
    }
  }

  public image(key: keyof Spring2022Assets): HTMLImageElement {
    const ref = this.config.assets[key];
    if (ref.type !== "image") {
      throw new Error(`[SpringAssets] ${String(key)} is not an image`);
    }
    return this.map.getImage(ref.src);
  }

  public takeImage(key: keyof Spring2022Assets): HTMLImageElement {
    const ref = this.config.assets[key];
    if (ref.type !== "image") {
      throw new Error(`[SpringAssets] ${String(key)} is not an image`);
    }
    return this.map.takeImage(ref.src);
  }

  public takeVideo(key: keyof Spring2022Assets): HTMLVideoElement {
    const ref = this.config.assets[key];
    if (ref.type !== "video") {
      throw new Error(`[SpringAssets] ${String(key)} is not a video`);
    }
    return this.map.takeVideo(ref.src);
  }
}
