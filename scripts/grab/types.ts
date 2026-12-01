import type {
  BannerConfig,
  BannerEntry,
  BannerRef,
  BannerTag,
  LayersOfficial2021,
  Official2021Config,
  SimpleImageConfig,
} from "../../src/types";
import type { WorkspacePathOverrides, WorkspacePaths } from "../shared/paths";
import type { TransactionHooks } from "../shared/transaction";

/** 经过剥离 CDN 处理后缀并提取本地文件名后的规范化远程资源 */
export interface ResolvedResource {
  readonly rawUrl: string;
  readonly downloadUrl: string;
  readonly fileName: string;
}

/** 从 API 抓取并解析后的 Banner 原始快照 */
export interface BannerSnapshot {
  readonly tids: readonly number[];
  readonly layers: readonly LayersOfficial2021[];
  readonly logo?: string;
  readonly preview?: string;
  readonly name?: string;
  readonly link?: string;
  readonly extensions?: Readonly<Record<string, unknown>>;
}

/** 经模型转换后、待下载和发布的单个清单条目（preview 或动画项） */
export interface GrabEntry {
  readonly tids: readonly number[];
  readonly dirName: string;
  readonly ref: BannerRef;
  readonly config: BannerConfig;
  readonly resources: readonly ResolvedResource[];
  readonly logo?: {
    readonly resource: ResolvedResource;
    readonly year: string;
  };
}

/**
 * 同源快照派生捆绑单元（同一次抓取中派生的 preview 与 official_2021 共同进退，防止跨小时撕裂）
 */
export interface SnapshotBundle {
  readonly primaryBannerId: string;
  readonly snapshot: BannerSnapshot;
  readonly entries: readonly GrabEntry[];
}

export interface StagedEntry {
  readonly entry: GrabEntry;
  readonly stagedDir: string;
}

export interface StagedBundle {
  readonly bundle: SnapshotBundle;
  readonly stagedEntries: readonly StagedEntry[];
}

export interface DownloadItem {
  readonly sourceUrl: string;
  readonly fileName: string;
  readonly filePath: string;
}

export interface GrabConfig {
  readonly paths: WorkspacePaths;
  readonly fetchTimeoutMs: number;
  readonly downloadTimeoutMs: number;
  readonly downloadConcurrency: number;
  readonly lockTimeoutMs: number;
  readonly userAgent: string;
}

export interface GrabConfigOverrides extends WorkspacePathOverrides {
  readonly paths?: WorkspacePaths;
  readonly fetchTimeoutMs?: number;
  readonly downloadTimeoutMs?: number;
  readonly downloadConcurrency?: number;
  readonly lockTimeoutMs?: number;
  readonly userAgent?: string;
}

export interface GrabOptions {
  readonly tids: readonly number[];
  readonly force: boolean;
  readonly now?: Date;
  readonly config?: GrabConfigOverrides;
  readonly report?: Reporter;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly transactionHooks?: TransactionHooks;
}

export interface GrabResult {
  readonly fetchedCount: number;
  readonly newCount: number;
  readonly downloadedCount: number;
  readonly publishedCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
}

export type GrabEvent =
  | { readonly type: "fetch:start"; readonly regionName: string }
  | { readonly type: "fetch:done"; readonly regionName: string }
  | {
      readonly type: "fetch:skip";
      readonly regionName: string;
      readonly reason: string;
    }
  | {
      readonly type: "fetch:error";
      readonly regionName: string;
      readonly error: Error;
    }
  | {
      readonly type: "download:start";
      readonly displayName: string;
      readonly totalFiles: number;
    }
  | {
      readonly type: "download:progress";
      readonly displayName: string;
      readonly doneFiles: number;
      readonly totalFiles: number;
    }
  | { readonly type: "download:done"; readonly displayName: string }
  | {
      readonly type: "download:error";
      readonly displayName: string;
      readonly error: Error;
    }
  | { readonly type: "publish:start"; readonly displayName: string }
  | { readonly type: "publish:done"; readonly displayName: string }
  | { readonly type: "pipeline:stage-separator" }
  | {
      readonly type: "extensions:detected";
      readonly bannerIds: readonly string[];
      readonly keys: readonly string[];
    }
  | { readonly type: "pipeline:summary"; readonly result: GrabResult };

export type Reporter = (event: GrabEvent) => void;

export interface RawBannerData {
  readonly litpic?: string;
  readonly pic?: string;
  readonly name?: string;
  readonly url?: string;
  readonly is_split_layer?: number | boolean;
  readonly split_layer?:
    | string
    | {
        layers?: LayersOfficial2021[];
        extensions?: Record<string, unknown>;
      }
    | Record<string, unknown>;
}

/** 所有 grab 流程错误的基类 */
export class GrabError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GrabError";
  }
}

export class FetchError extends GrabError {
  constructor(
    readonly regionName: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`抓取 [${regionName}] 出错: ${message}`, options);
    this.name = "FetchError";
  }
}

export class DownloadError extends GrabError {
  constructor(
    readonly sourceUrl: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`下载资源失败 [${sourceUrl}]: ${message}`, options);
    this.name = "DownloadError";
  }
}

export class PublishError extends GrabError {
  constructor(
    readonly target: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`发布资源 [${target}] 失败: ${message}`, options);
    this.name = "PublishError";
  }
}

export type {
  BannerConfig,
  BannerEntry,
  BannerRef,
  BannerTag,
  LayersOfficial2021,
  Official2021Config,
  SimpleImageConfig,
};
