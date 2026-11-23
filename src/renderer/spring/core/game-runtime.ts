import Matter from "matter-js";
import { RuntimeScope } from "../../runtime-scope";
import { type StageConfigItem, stageConfig } from "./game-config";

export class SpringGameRuntime {
  public readonly scope = new RuntimeScope();
  public readonly engine = Matter.Engine.create();

  public duration = 0;
  public luckyDuration = 10_000;
  public baseSpeed: number = stageConfig[0].speed;
  public bonusSpeed = 0;
  public translateSpeed = 0;
  public stage: StageConfigItem = stageConfig[0];

  public time = 0;
  public lastT = 0;
  public deltaT = 0;
  public rawLastT = performance.now();
  public readonly interval = 1000 / 61;
  public rawDeltaT = 0;

  private scoreValue = 0;
  private stageIndex = 0;
  private scoreSink: ((score: number) => void) | null = null;
  private disposed = false;

  public constructor() {
    this.engine.gravity.y = -1.25;
  }

  public get score(): number {
    return this.scoreValue;
  }

  public set score(value: number) {
    this.scoreValue = value;
    this.scoreSink?.(value);
  }

  public setScoreSink(sink: ((score: number) => void) | null): void {
    this.scoreSink = sink;
    if (sink) sink(this.scoreValue);
  }

  public reset(): void {
    this.duration = 0;
    this.score = 0;
    this.baseSpeed = stageConfig[0].speed;
    this.bonusSpeed = 0;
    this.translateSpeed = 0;
    this.stageIndex = 0;
    this.stage = stageConfig[0];
    this.time = 0;
    this.deltaT = 0;
    this.lastT = 0;
    this.rawDeltaT = 0;
    this.rawLastT = performance.now();
  }

  public updateStage(): void {
    let nextIndex = 0;
    for (let index = 0; index < stageConfig.length; index += 1) {
      if (this.duration >= stageConfig[index].time) nextIndex = index;
    }
    if (nextIndex === this.stageIndex) return;
    this.stageIndex = nextIndex;
    this.stage = stageConfig[nextIndex];
    this.baseSpeed = this.stage.speed;
  }

  public onMatterEvent(
    eventName: "collisionStart" | "collisionEnd",
    handler: (event: Matter.IEventCollision<Matter.Engine>) => void,
  ): void {
    if (eventName === "collisionStart") {
      Matter.Events.on(this.engine, "collisionStart", handler);
    } else {
      Matter.Events.on(this.engine, "collisionEnd", handler);
    }
    this.scope.addCleanup(() => {
      Matter.Events.off(this.engine, eventName, handler);
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scoreSink = null;
    this.scope.dispose();
    Matter.Engine.clear(this.engine);
    Matter.Composite.clear(this.engine.world, false, true);
  }
}

type HookStage = "enter" | "leave" | "update";
type Hook = (arg?: string) => void;

export class StateMachine {
  public currentState: string;
  private readonly hooks = new Map<
    string,
    Partial<Record<HookStage, Hook[]>>
  >();
  private readonly conditions = new Map<
    string,
    Array<{ next: string; when: () => boolean }>
  >();

  constructor(states: string[], initialState = states[0]) {
    this.currentState = initialState;
    for (const state of states) {
      this.hooks.set(state, {});
      this.conditions.set(state, []);
    }
  }

  addHook(state: string, stage: HookStage, cb: Hook): void {
    const stateHooks = this.hooks.get(state) ?? {};
    const list = stateHooks[stage] ?? [];
    list.push(cb);
    stateHooks[stage] = list;
    this.hooks.set(state, stateHooks);
  }

  addCondition(
    state: string,
    nextState: string,
    condition: () => boolean,
  ): void {
    const list = this.conditions.get(state) ?? [];
    list.push({ next: nextState, when: condition });
    this.conditions.set(state, list);
  }

  changeState(nextState: string): void {
    if (nextState === this.currentState) return;
    const prev = this.currentState;
    for (const cb of this.hooks.get(prev)?.leave ?? []) cb(nextState);
    this.currentState = nextState;
    for (const cb of this.hooks.get(nextState)?.enter ?? []) cb(prev);
  }

  update(): void {
    for (const condition of this.conditions.get(this.currentState) ?? []) {
      if (condition.when()) {
        this.changeState(condition.next);
        break;
      }
    }
    for (const cb of this.hooks.get(this.currentState)?.update ?? []) cb();
  }
}

export class KeyboardInput {
  readonly keys: Record<string, boolean> = {};
  private readonly keyDownHandlers = new Set<(event: KeyboardEvent) => void>();
  private readonly keyUpHandlers = new Set<(event: KeyboardEvent) => void>();

  constructor(
    private readonly element: HTMLElement,
    runtime: SpringGameRuntime,
  ) {
    this.element.tabIndex =
      this.element.tabIndex >= 0 ? this.element.tabIndex : 0;
    this.element.style.outline = "none";

    runtime.scope.listen(
      this.element,
      "keydown",
      (event) => {
        const keyboardEvent = event as KeyboardEvent;
        if (
          !(
            keyboardEvent.metaKey ||
            keyboardEvent.ctrlKey ||
            keyboardEvent.altKey
          )
        ) {
          keyboardEvent.preventDefault();
          keyboardEvent.stopPropagation();
        }
        this.keys[keyboardEvent.key] = true;
        for (const handler of this.keyDownHandlers) {
          handler(keyboardEvent);
        }
      },
      { capture: true },
    );

    runtime.scope.listen(
      this.element,
      "keyup",
      (event) => {
        const keyboardEvent = event as KeyboardEvent;
        if (
          !(
            keyboardEvent.metaKey ||
            keyboardEvent.ctrlKey ||
            keyboardEvent.altKey
          )
        ) {
          keyboardEvent.preventDefault();
          keyboardEvent.stopPropagation();
        }
        this.keys[keyboardEvent.key] = false;
        for (const handler of this.keyUpHandlers) {
          handler(keyboardEvent);
        }
      },
      { capture: true },
    );
  }

  onKeyDown(cb: (event: KeyboardEvent) => void): () => void {
    this.keyDownHandlers.add(cb);
    return () => this.keyDownHandlers.delete(cb);
  }

  onKeyUp(cb: (event: KeyboardEvent) => void): () => void {
    this.keyUpHandlers.add(cb);
    return () => this.keyUpHandlers.delete(cb);
  }
}
