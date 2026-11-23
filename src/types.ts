// ===============================================
// Layer Types - Official 2021
// ===============================================

export interface Resource {
  src: string;
  id?: number;
  duration?: number;
}

interface BaseProperty {
  offsetCurve?: [number, number, number, number];
}

interface ScalarProperty extends BaseProperty {
  initial?: number;
  offset?: number;
}

export interface WrappableProperty extends ScalarProperty {
  wrap?: "clamp" | "alternate";
}

interface TranslateProperty extends BaseProperty {
  initial?: [number, number];
  offset?: [number, number];
}

export interface LayersOfficial2021 {
  resources: Resource[];
  scale?: ScalarProperty;
  rotate?: ScalarProperty;
  translate?: TranslateProperty;
  blur?: WrappableProperty;
  opacity?: WrappableProperty;
  id?: number;
  name?: string;
}

// ===============================================
// Manifest Asset References
// ===============================================

export interface ImageAssetRef {
  type: "image";
  src: string;
}

export interface VideoAssetRef {
  type: "video";
  src: string;
}

export interface JsonAssetRef {
  type: "json";
  src: string;
}

export interface AudioAssetRef {
  type: "audio";
  src: string;
}

export interface ModelAssetRef {
  type: "model";
  src: string;
}

export interface FontAssetRef {
  type: "font";
  src: string;
  family: string;
}

export type AssetRef =
  | ImageAssetRef
  | VideoAssetRef
  | JsonAssetRef
  | AudioAssetRef
  | ModelAssetRef
  | FontAssetRef;

export interface SnowExtensionConfig {
  assets: {
    snowflake: ImageAssetRef;
  };
}

export interface PetalsExtensionConfig {
  assets: {
    petalPrimary: ImageAssetRef;
    petalSecondary: ImageAssetRef;
  };
}

export interface BannerExtensionMap {
  snow?: SnowExtensionConfig;
  petals?: PetalsExtensionConfig;
}

export type BannerExtensionKey = keyof BannerExtensionMap;

// ===============================================
// Simple Banner Types
// ===============================================

interface SimpleLayer {
  src: string;
}

// ===============================================
// Banner Config (纯配置，对应 JSON 文件格式)
// ===============================================

export const BANNER_TYPES_ARR = [
  "simple-image",
  "official_2021",
  "spring_2022",
  "summer_2022",
  "autumn_2022",
] as const;

export type BannerType = (typeof BANNER_TYPES_ARR)[number];

export interface LogoConfig {
  logo?: {
    src: string;
    width?: number | string;
    height?: number | string;
  };
}

/** 官方 2021 多图层配置（配置文件格式） */
export interface Official2021Config extends LogoConfig {
  type: "official_2021";
  layers: LayersOfficial2021[];
  extensions?: BannerExtensionMap;
  link?: string;
}

/** 单图层配置（配置文件格式） */
export interface SimpleImageConfig extends LogoConfig {
  type: "simple-image";
  layer: SimpleLayer;
  link?: string;
}

export interface Spring2022Assets {
  idleVideo: VideoAssetRef;
  transitionVideo: VideoAssetRef;

  uiFont: FontAssetRef;
  shareTextFont: FontAssetRef;
  shareScoreFont: FontAssetRef;

  guidePage01: ImageAssetRef;
  guidePage02: ImageAssetRef;
  guidePage03: ImageAssetRef;
  guidePage04: ImageAssetRef;
  guidePage05: ImageAssetRef;
  guidePage06: ImageAssetRef;
  guidePage07: ImageAssetRef;
  guidePage08: ImageAssetRef;
  guidePage09: ImageAssetRef;
  guidePage10: ImageAssetRef;
  guidePage11: ImageAssetRef;
  guideArrow: ImageAssetRef;
  guideBook: ImageAssetRef;
  guideBubble: ImageAssetRef;
  guideBubbleOption: ImageAssetRef;
  guideEndCover: ImageAssetRef;
  guideExit: ImageAssetRef;
  guideShare: ImageAssetRef;
  guideShareBackground: ImageAssetRef;
  guideClose: ImageAssetRef;

  player22Image: ImageAssetRef;
  player22Atlas: JsonAssetRef;
  character33Image: ImageAssetRef;
  character33Atlas: JsonAssetRef;
  countImage: ImageAssetRef;
  countAtlas: JsonAssetRef;

  backgroundSky: ImageAssetRef;
  backgroundMountain: ImageAssetRef;
  backgroundClouds: ImageAssetRef;
  backgroundNear: ImageAssetRef;
  backgroundSpace: ImageAssetRef;

  birdImage: ImageAssetRef;
  birdAtlas: JsonAssetRef;
  birdNumbersImage: ImageAssetRef;
  birdNumbersSmallImage: ImageAssetRef;

  leaf01Image: ImageAssetRef;
  leaf02Image: ImageAssetRef;
  leaf03Image: ImageAssetRef;
  leaf04Image: ImageAssetRef;

  shamrock01Image: ImageAssetRef;
  shamrock01Atlas: JsonAssetRef;
  shamrock02Image: ImageAssetRef;
  shamrock02Atlas: JsonAssetRef;
  shamrock03Image: ImageAssetRef;
  shamrock03Atlas: JsonAssetRef;
  shamrock04Image: ImageAssetRef;
  shamrock04Atlas: JsonAssetRef;
  shamrockTrapImage: ImageAssetRef;
  shamrockTrapAtlas: JsonAssetRef;
  shamrockLuckyImage: ImageAssetRef;
  shamrockLuckyAtlas: JsonAssetRef;

  wind01Image: ImageAssetRef;
  wind01Atlas: JsonAssetRef;
  wind02Image: ImageAssetRef;
  wind02Atlas: JsonAssetRef;
  wind03Image: ImageAssetRef;
  wind03Atlas: JsonAssetRef;
  wind04Image: ImageAssetRef;
  wind04Atlas: JsonAssetRef;
}

export interface Summer2022Assets {
  emptyBackgroundVideo: VideoAssetRef;
  character22GamingVideo: VideoAssetRef;
  gameScreenVideo: VideoAssetRef;
  character33ReadingIdleVideo: VideoAssetRef;
  character33PutDownPhoneVideo: VideoAssetRef;
  character33PickupPhoneVideo: VideoAssetRef;
  character33FlipBookVideo: VideoAssetRef;
  character33RubEyesVideo: VideoAssetRef;
  rainGatherVideo: VideoAssetRef;
  rainFallVideo: VideoAssetRef;

  decorationBackgroundImage: ImageAssetRef;
  sceneBackgroundImage: ImageAssetRef;
  screenBlinkImage: ImageAssetRef;
  phoneBackgroundImage: ImageAssetRef;
  volumeOnImage: ImageAssetRef;
  volumeMutedImage: ImageAssetRef;

  backgroundAudio: AudioAssetRef;
  flipBookAudio: AudioAssetRef;
  rubEyesAudio: AudioAssetRef;
  pickupPhoneAudio: AudioAssetRef;
  putDownPhoneAudio: AudioAssetRef;
}

export interface Autumn2022Assets {
  collapsedBackgroundVideo: VideoAssetRef;

  mainSceneModel: ModelAssetRef;
  character22LeftModel: ModelAssetRef;
  character22RightModel: ModelAssetRef;
  character33LeftModel: ModelAssetRef;
  character33RightModel: ModelAssetRef;
  leftSceneModel: ModelAssetRef;
  seagullModel: ModelAssetRef;
  rightSceneModel: ModelAssetRef;
  bellModel: ModelAssetRef;

  leaf01Image: ImageAssetRef;
  leaf02Image: ImageAssetRef;
  leaf03Image: ImageAssetRef;
  butterflyImage: ImageAssetRef;
  peopleImage: ImageAssetRef;
  seaImage: ImageAssetRef;
  seagullImage: ImageAssetRef;
  whaleImage: ImageAssetRef;
  waterfallImage: ImageAssetRef;

  butterflyAtlas: JsonAssetRef;
  peopleAtlas: JsonAssetRef;
  seaAtlas: JsonAssetRef;
  seagullAtlas: JsonAssetRef;
  whaleAtlas: JsonAssetRef;
  waterfallAtlas: JsonAssetRef;

  mainBackgroundAudio: AudioAssetRef;
  mainRecordingAudio: AudioAssetRef;
  mainWalkAudio: AudioAssetRef;
  leftBackgroundAudio: AudioAssetRef;
  leftPeopleAudio: AudioAssetRef;
  leftBellAudio: AudioAssetRef;
  leftWhaleAudio: AudioAssetRef;
  rightBackgroundAudio: AudioAssetRef;
  rightRainbowAudio: AudioAssetRef;
  rightBellAudio: AudioAssetRef;
  rightLeavesAudio: AudioAssetRef;
}

export interface Spring2022Config extends LogoConfig {
  type: "spring_2022";
  assets: Spring2022Assets;
  link?: string;
}

export interface Summer2022Config extends LogoConfig {
  type: "summer_2022";
  assets: Summer2022Assets;
  link?: string;
}

export interface Autumn2022Config extends LogoConfig {
  type: "autumn_2022";
  assets: Autumn2022Assets;
  link?: string;
}

export type SeasonalBannerType =
  | Spring2022Config["type"]
  | Summer2022Config["type"]
  | Autumn2022Config["type"];

/** Banner 配置联合类型（配置文件格式） */
export type BannerConfig =
  | Official2021Config
  | SimpleImageConfig
  | Spring2022Config
  | Summer2022Config
  | Autumn2022Config;

// ===============================================
// Banner Data
// ===============================================

export type BannerTag = "img" | "video" | "split-layer" | "interactive";

export interface BannerRef<T extends BannerConfig = BannerConfig> {
  id: string;
  name: string;
  tags: BannerTag[];
  /** 分区 ID */
  tid: number[];
  config: T;
}

// ===============================================
// Group Types
// ===============================================

export interface BannerEntry {
  date: string;
  refs: BannerRef[];
}
