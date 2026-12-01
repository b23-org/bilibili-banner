import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyDecisions } from "../scripts/clean-logo/apply";
import { reviewRevision } from "../scripts/clean-logo/review";
import { scanLogos } from "../scripts/clean-logo/scan";
import { buildGrabConfig } from "../scripts/grab/pipeline";
import { publishStagedBundles } from "../scripts/grab/publish";
import { createSilentReporter } from "../scripts/grab/reporter";
import { convertSnapshotToBundle } from "../scripts/grab/transform";
import { removeDirectoryIfEmpty } from "../scripts/shared/files";
import type { WorkspacePaths } from "../scripts/shared/paths";
import { resolveWorkspacePaths } from "../scripts/shared/paths";
import {
  ArchiveTransaction,
  recoverPendingTransactions,
} from "../scripts/shared/transaction";
import {
  WriteLockTimeoutError,
  withWriteLock,
} from "../scripts/shared/write-lock";

function createTempWorkspace(): WorkspacePaths {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-tx-lock-"));
  const paths = resolveWorkspacePaths(root);
  fs.mkdirSync(paths.manifestDir, { recursive: true });
  fs.mkdirSync(path.dirname(paths.logoRulesFile), { recursive: true });
  fs.mkdirSync(paths.assetsDir, { recursive: true });
  fs.mkdirSync(paths.stagingRootDir, { recursive: true });
  return paths;
}

async function withTempWorkspace(
  work: (paths: WorkspacePaths) => void | Promise<void>,
): Promise<void> {
  const paths = createTempWorkspace();
  try {
    await work(paths);
  } finally {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
}

const TSX_CLI = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");

function spawnTsxWorker(
  inlineCode: string,
  env: Record<string, string>,
  onStdout?: (accumulated: string) => void,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", TSX_CLI, "-e", inlineCode],
      {
        cwd: process.cwd(),
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      onStdout?.(stdout);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("ArchiveTransaction 故障注入与崩溃恢复", () => {
  it("覆盖已有 Banner 时：提交点前崩溃遗留日志能完整恢复旧素材与旧清单", async () => {
    await withTempWorkspace((paths) => {
      const bannerDir = path.join(paths.assetsDir, "2026/12/2026-12-01-h00-t0");
      fs.mkdirSync(bannerDir, { recursive: true });
      fs.writeFileSync(path.join(bannerDir, "old.png"), "old-asset");

      const manifestPath = path.join(paths.manifestDir, "2026.json");
      const originalManifest =
        '[\n  {\n    "date": "2026-12-01",\n    "refs": []\n  }\n]\n';
      fs.writeFileSync(manifestPath, originalManifest);

      const stagedBanner = path.join(paths.stagingRootDir, "new-banner");
      fs.mkdirSync(stagedBanner, { recursive: true });
      fs.writeFileSync(path.join(stagedBanner, "new.png"), "new-asset");

      const tx = new ArchiveTransaction(paths);
      tx.stagePathFromExternal(stagedBanner, bannerDir);
      tx.stageJsonWrite(manifestPath, [
        { date: "2026-12-01", refs: [{ id: "new" }] },
      ]);

      const journalPath = path.join(tx.txDir, "journal.json");
      fs.writeFileSync(
        journalPath,
        JSON.stringify({
          txId: tx.txId,
          createdAt: new Date().toISOString(),
          operations: [
            {
              kind: "place",
              id: "0001",
              stagedRel: "staged/0001",
              targetRel: "public/assets/2026/12/2026-12-01-h00-t0",
              backupRel: "backup/0001",
              hadOriginal: true,
            },
            {
              kind: "place",
              id: "0002",
              stagedRel: "staged/0002.json",
              targetRel: "src/manifest/2026.json",
              backupRel: "backup/0002.json",
              hadOriginal: true,
            },
          ],
        }),
      );
      fs.mkdirSync(path.join(tx.txDir, "backup"), { recursive: true });
      fs.renameSync(bannerDir, path.join(tx.txDir, "backup/0001"));
      fs.renameSync(path.join(tx.txDir, "staged/0001"), bannerDir);

      expect(fs.existsSync(path.join(bannerDir, "new.png"))).toBe(true);

      withWriteLock(paths, () => {});

      expect(fs.existsSync(path.join(bannerDir, "old.png"))).toBe(true);
      expect(fs.existsSync(path.join(bannerDir, "new.png"))).toBe(false);
      expect(fs.readFileSync(manifestPath, "utf8")).toBe(originalManifest);
      expect(fs.readdirSync(paths.txRootDir)).toEqual([]);
    });
  });

  it("越过 COMMITTED 提交点后中断：恢复流程保留新版本并清理残留事务备份", async () => {
    await withTempWorkspace((paths) => {
      const bannerDir = path.join(paths.assetsDir, "2026/12/2026-12-01-h00-t0");
      fs.mkdirSync(bannerDir, { recursive: true });
      fs.writeFileSync(path.join(bannerDir, "old.png"), "old-asset");

      const stagedBanner = path.join(paths.stagingRootDir, "new-banner");
      fs.mkdirSync(stagedBanner, { recursive: true });
      fs.writeFileSync(path.join(stagedBanner, "new.png"), "new-asset");

      const manifestPath = path.join(paths.manifestDir, "2026.json");

      expect(() => {
        const tx = new ArchiveTransaction(paths);
        tx.stagePathFromExternal(stagedBanner, bannerDir);
        tx.stageJsonWrite(manifestPath, [{ date: "2026-12-01", refs: [] }]);
        tx.commit({
          onAfterCommitBeforeCleanup: () => {
            throw new Error("模拟提交后清理前进程退出");
          },
        });
      }).toThrow("模拟提交后清理前进程退出");

      expect(fs.readdirSync(paths.txRootDir)).toHaveLength(1);

      recoverPendingTransactions(paths);

      expect(fs.existsSync(path.join(bannerDir, "new.png"))).toBe(true);
      expect(fs.existsSync(manifestPath)).toBe(true);
      expect(fs.readdirSync(paths.txRootDir)).toEqual([]);
    });
  });

  it("removeDirectoryIfEmpty 仅删除空目录（含 .DS_Store），目录存在有效文件时绝不误删", async () => {
    await withTempWorkspace((paths) => {
      const emptyWithDsStore = path.join(paths.assetsDir, "2026/01/empty-dir");
      fs.mkdirSync(emptyWithDsStore, { recursive: true });
      fs.writeFileSync(path.join(emptyWithDsStore, ".DS_Store"), "");

      const nonEmpty = path.join(paths.assetsDir, "2026/01/non-empty");
      fs.mkdirSync(nonEmpty, { recursive: true });
      fs.writeFileSync(path.join(nonEmpty, "slice.png"), "data");

      expect(removeDirectoryIfEmpty(emptyWithDsStore)).toBe(true);
      expect(fs.existsSync(emptyWithDsStore)).toBe(false);

      expect(removeDirectoryIfEmpty(nonEmpty)).toBe(false);
      expect(fs.existsSync(path.join(nonEmpty, "slice.png"))).toBe(true);
    });
  });
});

describe.concurrent("跨进程共用 SQLite 档案写锁一致性", () => {
  it("双进程并发 grab 发布至同一年份清单时真实排队合并，不丢失任何一方条目", async () => {
    await withTempWorkspace(async (paths) => {
      const releaseFirst = path.join(paths.cacheDir, "release-p1");

      let markP1InLock!: () => void;
      const p1InLock = new Promise<void>((resolve) => {
        markP1InLock = resolve;
      });

      let markP2ReadyToAcquire!: () => void;
      const p2ReadyToAcquire = new Promise<void>((resolve) => {
        markP2ReadyToAcquire = resolve;
      });

      const workerScript = `
      import fs from "node:fs";
      import path from "node:path";
      import { buildGrabConfig } from "./scripts/grab/pipeline.ts";
      import { publishStagedBundles } from "./scripts/grab/publish.ts";
      import { createSilentReporter } from "./scripts/grab/reporter.ts";
      import { convertSnapshotToBundle } from "./scripts/grab/transform.ts";

      const root = process.env.TEST_ROOT!;
      const tid = Number(process.env.TEST_TID!);
      const sliceName = process.env.TEST_SLICE!;
      const releaseFile = process.env.RELEASE_FILE ?? "";

      const config = buildGrabConfig({ root });
      const bundle = convertSnapshotToBundle(
        {
          tids: [tid],
          layers: [],
          preview: "https://i0.hdslb.com/bfs/archive/" + sliceName,
          name: "region-" + tid,
        },
        "2026-12-01",
        "12",
      );
      const entry = bundle.entries[0]!;
      const stagedDir = path.join(config.paths.stagingRootDir, "worker-" + tid);
      fs.mkdirSync(stagedDir, { recursive: true });
      fs.writeFileSync(path.join(stagedDir, sliceName), "data-" + tid);

      process.stdout.write("READY\\n");

      publishStagedBundles(
        "2026-12-01",
        [{ bundle, stagedEntries: [{ entry, stagedDir }] }],
        new Map(),
        config,
        false,
        createSilentReporter(),
        releaseFile
          ? {
              onBeforeCommit: () => {
                process.stdout.write("IN_LOCK\\n");
                const deadline = Date.now() + 5000;
                while (!fs.existsSync(releaseFile) && Date.now() < deadline) {
                  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
                }
              },
            }
          : undefined,
      );
    `;

      // 先启动进程 1 并确定性等待其进入写锁临界区
      const p1 = spawnTsxWorker(
        workerScript,
        {
          TEST_ROOT: paths.root,
          TEST_TID: "0",
          TEST_SLICE: `${"1".repeat(40)}.png`,
          RELEASE_FILE: releaseFirst,
        },
        (out) => {
          if (out.includes("IN_LOCK")) markP1InLock();
        },
      );

      await p1InLock;

      // 进程 1 仍持有锁时启动进程 2，待进程 2 完成启动进入抢锁状态后再放行进程 1
      const p2 = spawnTsxWorker(
        workerScript,
        {
          TEST_ROOT: paths.root,
          TEST_TID: "1008",
          TEST_SLICE: `${"2".repeat(40)}.png`,
        },
        (out) => {
          if (out.includes("READY")) markP2ReadyToAcquire();
        },
      );

      await p2ReadyToAcquire;
      fs.writeFileSync(releaseFirst, "1");

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.code).toBe(0);
      expect(r2.code).toBe(0);

      const entries = JSON.parse(
        fs.readFileSync(path.join(paths.manifestDir, "2026.json"), "utf8"),
      );
      const refIds = entries.flatMap((e: { refs: Array<{ id: string }> }) =>
        e.refs.map((r) => r.id),
      );
      expect(refIds).toEqual(["2026-12-01-h12-t0", "2026-12-01-h12-t1008"]);
    });
  });

  it("clean-logo 打开旧草稿后并发 grab 提交新条目时：旧草稿被拦截且新条目完好；反向顺序下 grab 等待清理完成后合并", async () => {
    await withTempWorkspace(async (paths) => {
      const image = fs.readFileSync(
        new URL("./fixtures/interlaced-white-logo.png", import.meta.url),
      );
      const standard = `${"a".repeat(40)}.png`;
      const variant = `${"b".repeat(40)}.png`;
      const logo2026 = path.join(paths.logoDir, "2026");
      fs.mkdirSync(logo2026, { recursive: true });
      fs.writeFileSync(path.join(logo2026, standard), image);
      fs.writeFileSync(path.join(logo2026, variant), image);

      fs.writeFileSync(
        paths.logoRulesFile,
        JSON.stringify({
          standards: { "2026": `logo/2026/${standard}` },
          preserve: [],
          variants: [],
        }),
      );
      fs.writeFileSync(
        path.join(paths.manifestDir, "2026.json"),
        JSON.stringify([
          {
            date: "2026-12-01",
            refs: [
              {
                id: "2026-12-01-h00-t0",
                name: "old",
                tags: ["img"],
                tid: [0],
                config: {
                  type: "simple-image",
                  layer: { src: "2026-12-01-h00-t0/bg.png" },
                  logo: { src: `logo/2026/${variant}` },
                },
              },
            ],
          },
        ]),
      );

      // 1. clean-logo 锁外扫描获得草稿版本后，grab 先提交新条目 -> 旧草稿必须被拒绝
      const staleYears = scanLogos({}, paths);
      const staleRevision = reviewRevision(paths);

      const config = buildGrabConfig({ paths });
      const newSlice = `${"9".repeat(40)}.png`;
      const bundle = convertSnapshotToBundle(
        {
          tids: [1005],
          layers: [],
          preview: `https://i0.hdslb.com/bfs/archive/${newSlice}`,
          name: "new-entry",
        },
        "2026-12-01",
        "08",
      );
      const stagedDir = path.join(paths.stagingRootDir, "new-1005");
      fs.mkdirSync(stagedDir, { recursive: true });
      fs.writeFileSync(path.join(stagedDir, newSlice), "slice");
      publishStagedBundles(
        "2026-12-01",
        [{ bundle, stagedEntries: [{ entry: bundle.entries[0]!, stagedDir }] }],
        new Map(),
        config,
        false,
        createSilentReporter(),
      );

      expect(() =>
        applyDecisions(
          [{ year: "2026", fileName: variant, action: "replace" }],
          staleYears,
          staleRevision,
          paths,
        ),
      ).toThrow("已变化");

      const afterReject = JSON.parse(
        fs.readFileSync(path.join(paths.manifestDir, "2026.json"), "utf8"),
      );
      expect(afterReject).toHaveLength(2);

      // 2. 反向顺序：确定性让子进程 1 先持锁执行 clean-logo，子进程 2 grab 真实抢锁等待释放后合并
      const releaseClean = path.join(paths.cacheDir, "release-clean-logo");
      let markCleanInLock!: () => void;
      const cleanInLock = new Promise<void>((resolve) => {
        markCleanInLock = resolve;
      });
      let markGrabReady!: () => void;
      const grabReady = new Promise<void>((resolve) => {
        markGrabReady = resolve;
      });

      const cleanWorker = spawnTsxWorker(
        `
      import fs from "node:fs";
      import { applyDecisions } from "./scripts/clean-logo/apply.ts";
      import { reviewRevision } from "./scripts/clean-logo/review.ts";
      import { scanLogos } from "./scripts/clean-logo/scan.ts";
      import { resolveWorkspacePaths } from "./scripts/shared/paths.ts";

      const paths = resolveWorkspacePaths(process.env.TEST_ROOT!);
      const releaseFile = process.env.RELEASE_FILE!;
      const variant = process.env.VARIANT!;
      const years = scanLogos({}, paths);
      const rev = reviewRevision(paths);

      applyDecisions(
        [{ year: "2026", fileName: variant, action: "replace" }],
        years,
        rev,
        paths,
        {
          hooks: {
            onBeforeCommit: () => {
              process.stdout.write("CLEAN_IN_LOCK\\n");
              const deadline = Date.now() + 5000;
              while (!fs.existsSync(releaseFile) && Date.now() < deadline) {
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
              }
            },
          },
        },
      );
      `,
        {
          TEST_ROOT: paths.root,
          RELEASE_FILE: releaseClean,
          VARIANT: variant,
        },
        (out) => {
          if (out.includes("CLEAN_IN_LOCK")) markCleanInLock();
        },
      );

      await cleanInLock;

      const grabContender = spawnTsxWorker(
        `
      import fs from "node:fs";
      import path from "node:path";
      import { buildGrabConfig } from "./scripts/grab/pipeline.ts";
      import { publishStagedBundles } from "./scripts/grab/publish.ts";
      import { createSilentReporter } from "./scripts/grab/reporter.ts";
      import { convertSnapshotToBundle } from "./scripts/grab/transform.ts";

      const config = buildGrabConfig({ root: process.env.TEST_ROOT! });
      const foodSlice = "${"8".repeat(40)}.png";
      const foodBundle = convertSnapshotToBundle(
        {
          tids: [1020],
          layers: [],
          preview: "https://i0.hdslb.com/bfs/archive/" + foodSlice,
          name: "food",
        },
        "2026-12-01",
        "10",
      );
      const foodStagedDir = path.join(config.paths.stagingRootDir, "food");
      fs.mkdirSync(foodStagedDir, { recursive: true });
      fs.writeFileSync(path.join(foodStagedDir, foodSlice), "food");

      process.stdout.write("GRAB_READY\\n");
      publishStagedBundles(
        "2026-12-01",
        [{ bundle: foodBundle, stagedEntries: [{ entry: foodBundle.entries[0]!, stagedDir: foodStagedDir }] }],
        new Map(),
        config,
        false,
        createSilentReporter(),
      );
      `,
        { TEST_ROOT: paths.root },
        (out) => {
          if (out.includes("GRAB_READY")) markGrabReady();
        },
      );

      await grabReady;
      await new Promise((r) => setTimeout(r, 20));
      fs.writeFileSync(releaseClean, "1");

      const [cleanOutcome, grabOutcome] = await Promise.all([
        cleanWorker,
        grabContender,
      ]);
      expect(cleanOutcome.code).toBe(0);
      expect(grabOutcome.code).toBe(0);

      const finalManifest = JSON.parse(
        fs.readFileSync(path.join(paths.manifestDir, "2026.json"), "utf8"),
      );
      expect(finalManifest).toHaveLength(3);
      expect(finalManifest[0].refs[0].config.logo.src).toBe(
        `logo/2026/${standard}`,
      );
    });
  });

  it("check-data --clean 与 grab 并发作用于初始空月份目录时：发布成功后清单引用的素材始终存在", async () => {
    await withTempWorkspace(async (paths) => {
      fs.mkdirSync(path.join(paths.assetsDir, "2026/12"), { recursive: true });
      fs.mkdirSync(path.join(paths.assetsDir, "2025/01/orphan"), {
        recursive: true,
      });

      const releaseGrab = path.join(paths.cacheDir, "release-grab");
      let markGrabInLock!: () => void;
      const grabInLock = new Promise<void>((resolve) => {
        markGrabInLock = resolve;
      });
      let markCleanReady!: () => void;
      const cleanReady = new Promise<void>((resolve) => {
        markCleanReady = resolve;
      });

      const slice = `${"7".repeat(40)}.png`;
      const grabWorker = spawnTsxWorker(
        `
      import fs from "node:fs";
      import path from "node:path";
      import { buildGrabConfig } from "./scripts/grab/pipeline.ts";
      import { publishStagedBundles } from "./scripts/grab/publish.ts";
      import { createSilentReporter } from "./scripts/grab/reporter.ts";
      import { convertSnapshotToBundle } from "./scripts/grab/transform.ts";

      const config = buildGrabConfig({ root: process.env.TEST_ROOT! });
      const releaseFile = process.env.RELEASE_FILE!;
      const slice = "${slice}";
      const bundle = convertSnapshotToBundle(
        { tids: [0], layers: [], preview: "https://i0.hdslb.com/bfs/archive/" + slice, name: "home" },
        "2026-12-01",
        "18",
      );
      const stagedDir = path.join(config.paths.stagingRootDir, "home");
      fs.mkdirSync(stagedDir, { recursive: true });
      fs.writeFileSync(path.join(stagedDir, slice), "home-bytes");
      publishStagedBundles(
        "2026-12-01",
        [{ bundle, stagedEntries: [{ entry: bundle.entries[0]!, stagedDir }] }],
        new Map(),
        config,
        false,
        createSilentReporter(),
        {
          onBeforeCommit: () => {
            process.stdout.write("GRAB_IN_LOCK\\n");
            const deadline = Date.now() + 5000;
            while (!fs.existsSync(releaseFile) && Date.now() < deadline) {
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
            }
          },
        },
      );
      `,
        { TEST_ROOT: paths.root, RELEASE_FILE: releaseGrab },
        (out) => {
          if (out.includes("GRAB_IN_LOCK")) markGrabInLock();
        },
      );

      await grabInLock;

      const cleanWorker = spawnTsxWorker(
        `
      import { processEmptyDirectories } from "./scripts/check-data/clean.ts";
      import { resolveWorkspacePaths } from "./scripts/shared/paths.ts";

      const paths = resolveWorkspacePaths(process.env.TEST_ROOT!);
      process.stdout.write("CLEAN_READY\\n");
      const res = processEmptyDirectories(paths, true);
      if (res.errors.length > 0) process.exit(2);
      `,
        { TEST_ROOT: paths.root },
        (out) => {
          if (out.includes("CLEAN_READY")) markCleanReady();
        },
      );

      await cleanReady;
      await new Promise((r) => setTimeout(r, 20));
      fs.writeFileSync(releaseGrab, "1");

      const [grabOutcome, cleanOutcome] = await Promise.all([
        grabWorker,
        cleanWorker,
      ]);

      expect(grabOutcome.code).toBe(0);
      expect(cleanOutcome.code).toBe(0);
      expect(fs.existsSync(path.join(paths.assetsDir, "2025"))).toBe(false);
      expect(
        fs.existsSync(
          path.join(paths.assetsDir, `2026/12/2026-12-01-h18-t0/${slice}`),
        ),
      ).toBe(true);
    });
  });

  it("锁占用超过超时时间时抛出 WriteLockTimeoutError", async () => {
    await withTempWorkspace(async (paths) => {
      const releaseSignal = path.join(paths.cacheDir, "release-holder");
      let markLocked!: () => void;
      const locked = new Promise<void>((resolve) => {
        markLocked = resolve;
      });

      const holder = spawnTsxWorker(
        `
      import fs from "node:fs";
      import { resolveWorkspacePaths } from "./scripts/shared/paths.ts";
      import { withWriteLock } from "./scripts/shared/write-lock.ts";
      const paths = resolveWorkspacePaths(process.env.TEST_ROOT!);
      const signalFile = process.env.RELEASE_SIGNAL!;
      withWriteLock(paths, () => {
        process.stdout.write("LOCKED\\n");
        const deadline = Date.now() + 3000;
        while (!fs.existsSync(signalFile) && Date.now() < deadline) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
      });
      `,
        { TEST_ROOT: paths.root, RELEASE_SIGNAL: releaseSignal },
        (out) => {
          if (out.includes("LOCKED")) markLocked();
        },
      );

      await locked;
      try {
        expect(() => withWriteLock(paths, () => {}, 30)).toThrow(
          WriteLockTimeoutError,
        );
      } finally {
        fs.writeFileSync(releaseSignal, "1");
        await holder;
      }
    });
  });
});
