export type RuntimeCleanup = () => void;

export interface RuntimeWaiter<T> {
  readonly promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
  cancel(reason?: unknown): void;
}

/**
 * Renderer 运行期的可取消副作用作用域。dispose 后 generation 永久失效，
 * 所有由本作用域登记的 timer、RAF、listener、waiter 与自定义资源统一回收。
 */
export class RuntimeScope {
  private cleanups = new Set<RuntimeCleanup>();
  private timeoutIds = new Set<ReturnType<typeof globalThis.setTimeout>>();
  private intervalIds = new Set<ReturnType<typeof globalThis.setInterval>>();
  private animationFrameIds = new Set<number>();
  private currentGeneration = 0;
  private isDisposed = false;

  public get disposed(): boolean {
    return this.isDisposed;
  }

  public get generation(): number {
    return this.currentGeneration;
  }

  public captureGeneration(): number {
    return this.currentGeneration;
  }

  public isCurrent(generation = this.currentGeneration): boolean {
    return !this.isDisposed && generation === this.currentGeneration;
  }

  public throwIfInvalid(generation = this.currentGeneration): void {
    if (this.isCurrent(generation)) return;
    throw new DOMException(
      "Renderer runtime is no longer active",
      "AbortError",
    );
  }

  /** 返回的函数只解除登记，不执行 cleanup。 */
  public addCleanup(cleanup: RuntimeCleanup): () => void {
    if (this.isDisposed) {
      cleanup();
      return () => {};
    }
    this.cleanups.add(cleanup);
    return () => this.cleanups.delete(cleanup);
  }

  public listen(
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): () => void {
    this.throwIfInvalid();
    target.addEventListener(type, listener, options);
    let active = true;
    const remove = () => {
      if (!active) return;
      active = false;
      target.removeEventListener(type, listener, options);
    };
    const unregister = this.addCleanup(remove);
    return () => {
      remove();
      unregister();
    };
  }

  public setTimeout(
    callback: () => void,
    delayMs: number,
  ): ReturnType<typeof globalThis.setTimeout> {
    this.throwIfInvalid();
    const generation = this.currentGeneration;
    const id = globalThis.setTimeout(() => {
      this.timeoutIds.delete(id);
      if (this.isCurrent(generation)) callback();
    }, delayMs);
    this.timeoutIds.add(id);
    return id;
  }

  public clearTimeout(id: ReturnType<typeof globalThis.setTimeout>): void {
    globalThis.clearTimeout(id);
    this.timeoutIds.delete(id);
  }

  public setInterval(
    callback: () => void,
    delayMs: number,
  ): ReturnType<typeof globalThis.setInterval> {
    this.throwIfInvalid();
    const generation = this.currentGeneration;
    const id = globalThis.setInterval(() => {
      if (this.isCurrent(generation)) callback();
    }, delayMs);
    this.intervalIds.add(id);
    return id;
  }

  public clearInterval(id: ReturnType<typeof globalThis.setInterval>): void {
    globalThis.clearInterval(id);
    this.intervalIds.delete(id);
  }

  public requestAnimationFrame(callback: FrameRequestCallback): number {
    this.throwIfInvalid();
    const generation = this.currentGeneration;
    const id = globalThis.requestAnimationFrame((time) => {
      this.animationFrameIds.delete(id);
      if (this.isCurrent(generation)) callback(time);
    });
    this.animationFrameIds.add(id);
    return id;
  }

  public cancelAnimationFrame(id: number): void {
    globalThis.cancelAnimationFrame(id);
    this.animationFrameIds.delete(id);
  }

  public createWaiter<T>(): RuntimeWaiter<T> {
    this.throwIfInvalid();
    let settled = false;
    let resolvePromise!: (value: T | PromiseLike<T>) => void;
    let rejectPromise!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });

    let unregister = () => {};
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      unregister();
      action();
    };
    const waiter: RuntimeWaiter<T> = {
      promise,
      resolve: (value) => settle(() => resolvePromise(value)),
      reject: (reason) => settle(() => rejectPromise(reason)),
      cancel: (reason) =>
        settle(() =>
          rejectPromise(
            reason ??
              new DOMException("Renderer runtime disposed", "AbortError"),
          ),
        ),
    };
    unregister = this.addCleanup(() => waiter.cancel());
    return waiter;
  }

  public dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.currentGeneration += 1;

    for (const id of this.timeoutIds) globalThis.clearTimeout(id);
    for (const id of this.intervalIds) globalThis.clearInterval(id);
    for (const id of this.animationFrameIds) {
      globalThis.cancelAnimationFrame(id);
    }
    this.timeoutIds.clear();
    this.intervalIds.clear();
    this.animationFrameIds.clear();

    const cleanups = Array.from(this.cleanups).reverse();
    this.cleanups.clear();
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch (error) {
        console.warn("[RuntimeScope] Cleanup failed:", error);
      }
    }
  }
}
