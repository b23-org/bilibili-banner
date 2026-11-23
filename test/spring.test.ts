import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import Matter from "matter-js";
import { describe, expect, it, vi } from "vitest";
import { SpringGameRuntime } from "../src/renderer/spring/core/game-runtime";
import { SceneNode } from "../src/renderer/spring/render/scene";
import type {
  RenderMvpParams,
  WebGLRenderer,
} from "../src/renderer/spring/render/webgl-renderer";
import { WebGLRenderable } from "../src/renderer/spring/render/webgl-renderer";
import type { BannerEntry } from "../src/types";

function springSources(directory: string): string[] {
  const sources: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = resolve(directory, name);
    if (statSync(path).isDirectory()) {
      sources.push(...springSources(path));
    } else if (path.endsWith(".ts")) {
      sources.push(readFileSync(path, "utf8"));
    }
  }
  return sources;
}

class TrackedRenderable extends WebGLRenderable {
  readonly destroy = vi.fn();
  init(renderer: WebGLRenderer): void {
    void renderer;
  }
  render(params: RenderMvpParams): void {
    void params;
  }
}

describe("SpringGameRuntime 会话隔离", () => {
  it("分数、时间、速度和 Matter Engine 不跨实例共享", () => {
    const first = new SpringGameRuntime();
    const second = new SpringGameRuntime();

    first.duration = 45_000;
    first.score = 45;
    first.bonusSpeed = -0.12;
    first.updateStage();

    expect(first.engine).not.toBe(second.engine);
    expect(first.stage.time).toBe(30_000);
    expect(second.duration).toBe(0);
    expect(second.score).toBe(0);
    expect(second.bonusSpeed).toBe(0);

    first.dispose();
    second.dispose();
  });

  it("dispose 解除 Matter handler、清空 world 并保持幂等", () => {
    const runtime = new SpringGameRuntime();
    const handler = vi.fn();
    const off = vi.spyOn(Matter.Events, "off");
    const body = Matter.Bodies.circle(0, 0, 10);
    Matter.Composite.add(runtime.engine.world, body);
    runtime.onMatterEvent("collisionStart", handler);

    runtime.dispose();
    runtime.dispose();

    expect(runtime.scope.disposed).toBe(true);
    expect(off).toHaveBeenCalledWith(runtime.engine, "collisionStart", handler);
    expect(runtime.engine.world.bodies).toHaveLength(0);
  });
});

describe("Spring 场景与资产所有权", () => {
  it("SceneNode 递归销毁、重复销毁和销毁后 addChild 均安全", () => {
    const rootRenderable = new TrackedRenderable();
    const childRenderable = new TrackedRenderable();
    const lateRenderable = new TrackedRenderable();
    const root = new SceneNode(rootRenderable);
    root.addChild(new SceneNode(childRenderable));

    root.destroy();
    root.destroy();
    root.addChild(new SceneNode(lateRenderable));

    expect(rootRenderable.destroy).toHaveBeenCalledTimes(1);
    expect(childRenderable.destroy).toHaveBeenCalledTimes(1);
    expect(lateRenderable.destroy).toHaveBeenCalledTimes(1);
    expect(root.children).toHaveLength(0);
  });

  it("Manifest 声明完整 64 资源且 Spring 无旁路网络", () => {
    const manifest = JSON.parse(
      readFileSync(resolve("src/manifest/2022.json"), "utf8"),
    ) as BannerEntry[];
    const spring = manifest
      .flatMap(({ refs }) => refs)
      .find(({ config }) => config.type === "spring_2022");
    expect(spring).toBeDefined();
    if (!spring) throw new Error("Spring 2022 ref is missing");
    expect(
      Object.keys((spring.config as unknown as { assets: object }).assets),
    ).toHaveLength(64);

    const source = springSources(resolve("src/renderer/spring")).join("\n");
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/\bnew\s+Image\s*\(/);
    expect(source).not.toMatch(/resolveAssetUrl|waitForMedia|AssetManager/);
    expect(source).not.toMatch(/extensions\/spring/);
  });
});
