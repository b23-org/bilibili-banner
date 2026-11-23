import type { BannerExtensionKey, Official2021Config } from "../../types";

export type { BannerExtensionKey };

export interface BannerExtensionContext {
  readonly bannerEl: HTMLElement;
  readonly config: Official2021Config;
  readonly signal: AbortSignal;
}

export interface BannerExtension {
  prepare(context: BannerExtensionContext): Promise<boolean>;
  mount(context: BannerExtensionContext): Promise<void> | void;
  dispose(): void;
}

type BannerExtensionModule = {
  default: new () => BannerExtension;
};

export const bannerExtensionRegistry: Record<
  BannerExtensionKey,
  () => Promise<BannerExtensionModule>
> = {
  snow: () => import("./snow"),
  petals: () => import("./petals"),
};

/** OfficialRenderer 的非阻断叠加扩展宿主。 */
export class ExtensionHost {
  private readonly enabledKeys: BannerExtensionKey[];
  private readonly controller = new AbortController();
  private readonly sourceSignal: AbortSignal;
  private readonly context: BannerExtensionContext;
  private readonly preparing = new Set<BannerExtension>();
  private readonly ready = new Set<BannerExtension>();
  private readonly mounted = new Set<BannerExtension>();
  private readonly disposedInstances = new Set<BannerExtension>();
  private disposed = false;

  private constructor(sourceContext: BannerExtensionContext) {
    this.sourceSignal = sourceContext.signal;
    this.enabledKeys = Object.keys(
      sourceContext.config.extensions ?? {},
    ) as BannerExtensionKey[];
    this.context = {
      ...sourceContext,
      signal: this.controller.signal,
    };

    if (sourceContext.signal.aborted) {
      this.controller.abort(sourceContext.signal.reason);
      this.disposed = true;
    } else {
      sourceContext.signal.addEventListener("abort", this.handleSourceAbort, {
        once: true,
      });
    }
  }

  public static fromConfig(
    context: BannerExtensionContext,
  ): ExtensionHost | null {
    const extensions = context.config.extensions;
    if (!extensions || Object.keys(extensions).length === 0) return null;
    return new ExtensionHost(context);
  }

  public async prepare(): Promise<void> {
    for (const key of this.enabledKeys) {
      if (this.disposed) return;
      const loadExtension = bannerExtensionRegistry[key];

      try {
        const module = await loadExtension();
        if (this.disposed) return;

        // 构造完成即归 Host 所有，覆盖 prepare 期间的 Abort 与异常。
        const instance = new module.default();
        this.preparing.add(instance);

        let prepared = false;
        try {
          prepared = await instance.prepare(this.context);
        } catch (error) {
          if (!this.controller.signal.aborted) {
            console.error(`[ExtensionHost] prepare failed: ${key}`, error);
          }
        }

        if (!prepared || this.disposed || this.controller.signal.aborted) {
          this.disposeInstance(instance);
          if (this.disposed) return;
          continue;
        }

        this.preparing.delete(instance);
        this.ready.add(instance);
      } catch (error) {
        if (!this.controller.signal.aborted) {
          console.error(`[ExtensionHost] import failed: ${key}`, error);
        }
      }
    }
  }

  public async mount(): Promise<void> {
    if (this.disposed) return;

    for (const instance of Array.from(this.ready)) {
      if (this.disposed) return;
      try {
        await instance.mount(this.context);
        if (this.disposed || this.controller.signal.aborted) {
          this.disposeInstance(instance);
          return;
        }
        this.ready.delete(instance);
        this.mounted.add(instance);
      } catch (error) {
        if (!this.controller.signal.aborted) {
          console.error("[ExtensionHost] mount failed", error);
        }
        this.disposeInstance(instance);
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sourceSignal.removeEventListener("abort", this.handleSourceAbort);
    if (!this.controller.signal.aborted) {
      this.controller.abort(
        new DOMException("Extension host disposed", "AbortError"),
      );
    }

    const instances = new Set([
      ...this.preparing,
      ...this.ready,
      ...this.mounted,
    ]);
    for (const instance of instances) this.disposeInstance(instance);
  }

  private readonly handleSourceAbort = (): void => {
    if (!this.controller.signal.aborted) {
      this.controller.abort(
        this.sourceSignal.reason ??
          new DOMException("Extension host aborted", "AbortError"),
      );
    }
    this.dispose();
  };

  private disposeInstance(instance: BannerExtension): void {
    this.preparing.delete(instance);
    this.ready.delete(instance);
    this.mounted.delete(instance);
    if (this.disposedInstances.has(instance)) return;
    this.disposedInstances.add(instance);
    try {
      instance.dispose();
    } catch (error) {
      console.error("[ExtensionHost] dispose failed", error);
    }
  }
}
