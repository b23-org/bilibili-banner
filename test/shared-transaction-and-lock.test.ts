import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { processEmptyDirectories } from "../scripts/check-data/clean";
import { applyDecisions } from "../scripts/clean-logo/apply";
import { reviewRevision } from "../scripts/clean-logo/review";
import { scanLogos } from "../scripts/clean-logo/scan";
import { buildGrabConfig } from "../scripts/grab/pipeline";
import { publishStagedBundles } from "../scripts/grab/publish";
import { createSilentReporter } from "../scripts/grab/reporter";
import { convertSnapshotToBundle } from "../scripts/grab/transform";
import { removeDirectoryIfEmpty } from "../scripts/shared/files";
import { resolveWorkspacePaths } from "../scripts/shared/paths";
import {
  ArchiveTransaction,
  recoverPendingTransactions,
} from "../scripts/shared/transaction";
import {
  WriteLockTimeoutError,
  withWriteLock,
} from "../scripts/shared/write-lock";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function createTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-tx-lock-"));
  tempRoots.push(root);
  const paths = resolveWorkspacePaths(root);
  fs.mkdirSync(paths.manifestDir, { recursive: true });
  fs.mkdirSync(path.dirname(paths.logoRulesFile), { recursive: true });
  fs.mkdirSync(paths.assetsDir, { recursive: true });
  fs.mkdirSync(paths.stagingRootDir, { recursive: true });
  return paths;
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
  it("覆盖已有 Banner 时：提交点前崩溃遗留日志能完整恢复旧素材与旧清单", () => {
    const paths = createTempWorkspace();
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

    // 构造一个已执行完文件替换但尚未写入 COMMITTED 标记的“进程断电残留现场”
    const tx = new ArchiveTransaction(paths);
    tx.stagePathFromExternal(stagedBanner, bannerDir);
    tx.stageJsonWrite(manifestPath, [
      { date: "2026-12-01", refs: [{ id: "new" }] },
    ]);

    // 拦截清理逻辑：直接在提交点前手工模拟进程崩溃（手动移动并保留未提交的 tx 目录）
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
    // 此时磁盘上 bannerDir 已变成 new.png，而 manifest 尚未替换或正处于半途，且无 COMMITTED

    expect(fs.existsSync(path.join(bannerDir, "new.png"))).toBe(true);

    // 任一后续工具持锁时自动触发恢复
    withWriteLock(paths, () => {});

    expect(fs.existsSync(path.join(bannerDir, "old.png"))).toBe(true);
    expect(fs.existsSync(path.join(bannerDir, "new.png"))).toBe(false);
    expect(fs.readFileSync(manifestPath, "utf8")).toBe(originalManifest);
    expect(fs.readdirSync(paths.txRootDir)).toEqual([]);
  });

  it("越过 COMMITTED 提交点后中断：恢复流程保留新版本并清理残留事务备份", () => {
    const paths = createTempWorkspace();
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

    // 事务目录仍残留，但 COMMITTED 标记已存在
    expect(fs.readdirSync(paths.txRootDir)).toHaveLength(1);

    recoverPendingTransactions(paths);

    expect(fs.existsSync(path.join(bannerDir, "new.png"))).toBe(true);
    expect(fs.existsSync(manifestPath)).toBe(true);
    expect(fs.readdirSync(paths.txRootDir)).toEqual([]);
  });

  it("removeDirectoryIfEmpty 仅删除空目录（含 .DS_Store），目录存在有效文件时绝不误删", () => {
    const paths = createTempWorkspace();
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

describe("跨进程共用 SQLite 档案写锁一致性", () => {
  it("双进程并发 grab 发布至同一年份清单时排队合并，不丢失任何一方条目", async () => {
    const paths = createTempWorkspace();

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
      const holdMs = Number(process.env.HOLD_MS ?? "0");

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

      publishStagedBundles(
        "2026-12-01",
        [{ bundle, stagedEntries: [{ entry, stagedDir }] }],
        new Map(),
        config,
        false,
        createSilentReporter(),
        holdMs > 0
          ? {
              onBeforeCommit: () => {
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, holdMs);
              },
            }
          : undefined,
      );
    `;

    const [p1, p2] = await Promise.all([
      spawnTsxWorker(workerScript, {
        TEST_ROOT: paths.root,
        TEST_TID: "0",
        TEST_SLICE: `${"1".repeat(40)}.png`,
        HOLD_MS: "150",
      }),
      spawnTsxWorker(workerScript, {
        TEST_ROOT: paths.root,
        TEST_TID: "1008",
        TEST_SLICE: `${"2".repeat(40)}.png`,
        HOLD_MS: "50",
      }),
    ]);

    expect(p1.code).toBe(0);
    expect(p2.code).toBe(0);

    const entries = JSON.parse(
      fs.readFileSync(path.join(paths.manifestDir, "2026.json"), "utf8"),
    );
    const refIds = entries.flatMap((e: { refs: Array<{ id: string }> }) =>
      e.refs.map((r) => r.id),
    );
    expect(refIds).toEqual(["2026-12-01-h12-t0", "2026-12-01-h12-t1008"]);
  });

  it("clean-logo 打开旧草稿后并发 grab 提交新条目时：旧草稿被拦截且新条目完好；反向顺序下 grab 等待清理完成后合并", async () => {
    const paths = createTempWorkspace();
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

    // 1. clean-logo 先在锁外扫描得到草稿版本
    const staleYears = scanLogos({}, paths);
    const staleRevision = reviewRevision(paths);

    // 2. 独立 grab 发布一条同年新条目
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

    // 3. 应用过期草稿必须报版本变化，且刚入库的 1005 条目仍在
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

    // 4. 反向顺序：子进程持写锁进行 clean-logo 时，并发 grab 等待锁释放后在最新清单上合并
    const freshYears = scanLogos({}, paths);
    const freshRevision = reviewRevision(paths);

    const grabWorker = spawnTsxWorker(
      `
      import fs from "node:fs";
      import path from "node:path";
      import { buildGrabConfig } from "./scripts/grab/pipeline.ts";
      import { publishStagedBundles } from "./scripts/grab/publish.ts";
      import { createSilentReporter } from "./scripts/grab/reporter.ts";
      import { convertSnapshotToBundle } from "./scripts/grab/transform.ts";

      // 稍等主进程先进入 clean-logo 锁
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
      const root = process.env.TEST_ROOT!;
      const config = buildGrabConfig({ root });
      const slice = "${"8".repeat(40)}.png";
      const bundle = convertSnapshotToBundle(
        { tids: [1020], layers: [], preview: "https://i0.hdslb.com/bfs/archive/" + slice, name: "food" },
        "2026-12-01",
        "10",
      );
      const stagedDir = path.join(config.paths.stagingRootDir, "food");
      fs.mkdirSync(stagedDir, { recursive: true });
      fs.writeFileSync(path.join(stagedDir, slice), "food");
      publishStagedBundles("2026-12-01", [{ bundle, stagedEntries: [{ entry: bundle.entries[0]!, stagedDir }] }], new Map(), config, false, createSilentReporter());
      `,
      { TEST_ROOT: paths.root },
    );

    applyDecisions(
      [{ year: "2026", fileName: variant, action: "replace" }],
      freshYears,
      freshRevision,
      paths,
      {
        hooks: {
          onBeforeCommit: () => {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
          },
        },
      },
    );

    const workerOutcome = await grabWorker;
    expect(workerOutcome.code).toBe(0);

    const finalManifest = JSON.parse(
      fs.readFileSync(path.join(paths.manifestDir, "2026.json"), "utf8"),
    );
    expect(finalManifest).toHaveLength(3);
    expect(finalManifest[0].refs[0].config.logo.src).toBe(
      `logo/2026/${standard}`,
    );
  });

  it("check-data --clean 与 grab 并发作用于初始空月份目录时：发布成功后清单引用的素材始终存在", async () => {
    const paths = createTempWorkspace();
    // 预置初始空的 2026/12 目录与一个真正无关的空目录 2025/01
    fs.mkdirSync(path.join(paths.assetsDir, "2026/12"), { recursive: true });
    fs.mkdirSync(path.join(paths.assetsDir, "2025/01/orphan"), {
      recursive: true,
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
      const slice = "${slice}";
      const bundle = convertSnapshotToBundle(
        { tids: [0], layers: [], preview: "https://i0.hdslb.com/bfs/archive/" + slice, name: "home" },
        "2026-12-01",
        "18",
      );
      const stagedDir = path.join(config.paths.stagingRootDir, "home");
      fs.mkdirSync(stagedDir, { recursive: true });
      fs.writeFileSync(path.join(stagedDir, slice), "home-bytes");
      publishStagedBundles("2026-12-01", [{ bundle, stagedEntries: [{ entry: bundle.entries[0]!, stagedDir }] }], new Map(), config, false, createSilentReporter());
      `,
      { TEST_ROOT: paths.root },
    );

    const cleanResult = processEmptyDirectories(paths, true);
    const grabOutcome = await grabWorker;

    expect(cleanResult.errors).toEqual([]);
    expect(grabOutcome.code).toBe(0);
    expect(fs.existsSync(path.join(paths.assetsDir, "2025"))).toBe(false);
    expect(
      fs.existsSync(
        path.join(paths.assetsDir, `2026/12/2026-12-01-h18-t0/${slice}`),
      ),
    ).toBe(true);
  });

  it("锁占用超过超时时间时抛出 WriteLockTimeoutError", async () => {
    const paths = createTempWorkspace();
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
