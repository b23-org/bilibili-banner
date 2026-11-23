export type PreparationCleanup = () => void;

/**
 * prepare 阶段的事务所有权容器。Abort 会立即回滚现有对象；不可取消任务的
 * 晚到结果再调用 own() 时会被当场释放并拒绝提交。
 */
export class PreparationScope {
  private cleanups: PreparationCleanup[] = [];
  private isCommitted = false;
  private isDisposed = false;

  constructor(
    private readonly signal: AbortSignal,
    private readonly isOwnerDisposed: () => boolean = () => false,
  ) {
    signal.addEventListener("abort", this.handleAbort, { once: true });
    if (signal.aborted) this.rollback();
  }

  public get committed(): boolean {
    return this.isCommitted;
  }

  public get disposed(): boolean {
    return this.isDisposed;
  }

  public throwIfInvalid(): void {
    if (!this.signal.aborted && !this.isDisposed && !this.isOwnerDisposed()) {
      return;
    }
    throw this.abortReason();
  }

  public own<T>(value: T, cleanup: (value: T) => void): T {
    if (this.isCommitted) {
      cleanup(value);
      throw new Error("[PreparationScope] Cannot own resources after commit");
    }
    if (this.signal.aborted || this.isDisposed || this.isOwnerDisposed()) {
      cleanup(value);
      throw this.abortReason();
    }
    this.cleanups.push(() => cleanup(value));
    return value;
  }

  public addCleanup(cleanup: PreparationCleanup): void {
    if (this.isCommitted) {
      cleanup();
      throw new Error("[PreparationScope] Cannot register after commit");
    }
    if (this.signal.aborted || this.isDisposed || this.isOwnerDisposed()) {
      cleanup();
      throw this.abortReason();
    }
    this.cleanups.push(cleanup);
  }

  /** 原子提交后清除回滚表；资源所有权由 Renderer runtime 接管。 */
  public commit(): void {
    if (this.isCommitted) {
      throw new Error("[PreparationScope] Already committed");
    }
    this.throwIfInvalid();
    this.isCommitted = true;
    this.cleanups.length = 0;
    this.signal.removeEventListener("abort", this.handleAbort);
  }

  public rollback(): void {
    if (this.isDisposed || this.isCommitted) return;
    this.isDisposed = true;
    this.signal.removeEventListener("abort", this.handleAbort);

    for (let index = this.cleanups.length - 1; index >= 0; index--) {
      try {
        this.cleanups[index]?.();
      } catch (error) {
        console.warn("[PreparationScope] Rollback failed:", error);
      }
    }
    this.cleanups.length = 0;
  }

  public dispose(): void {
    this.rollback();
  }

  private readonly handleAbort = (): void => {
    this.rollback();
  };

  private abortReason(): unknown {
    return (
      this.signal.reason ??
      new DOMException("Renderer preparation is no longer active", "AbortError")
    );
  }
}
