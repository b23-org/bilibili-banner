import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyDecisions } from "../scripts/clean-logo/apply";
import {
  parseDecisions,
  reviewRevision,
  seedKnownVariantDecisions,
} from "../scripts/clean-logo/review";
import { scanLogos } from "../scripts/clean-logo/scan";
import { acquireSingleInstanceLock } from "../scripts/clean-logo/server";
import type { ReviewDecision } from "../scripts/clean-logo/types";
import * as matcher from "../scripts/shared/logo-image";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "logo-review-"));
  roots.push(root);
  const standard = `${"a".repeat(40)}.png`;
  const variant = `${"b".repeat(40)}.png`;
  const independent = `${"c".repeat(40)}.png`;
  const image = fs.readFileSync(
    new URL("./fixtures/interlaced-white-logo.png", import.meta.url),
  );
  const logoDir = path.join(root, "public/assets/logo/2026");
  const manifest = path.join(root, "src/manifest/2026.json");
  const rules = path.join(root, "scripts/data/logo-rules.json");
  fs.mkdirSync(logoDir, { recursive: true });
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.mkdirSync(path.dirname(rules), { recursive: true });
  for (const name of [standard, variant, independent]) {
    fs.writeFileSync(path.join(logoDir, name), image);
  }
  fs.writeFileSync(
    rules,
    JSON.stringify({
      standards: { "2026": `logo/2026/${standard}` },
      preserve: [],
      variants: [],
    }),
  );
  fs.writeFileSync(
    manifest,
    JSON.stringify([
      {
        date: "2026-11-29",
        refs: [variant, independent].map((name, index) => ({
          id: `2026-11-29-h00-t${index}`,
          name: `banner-${index}`,
          tags: ["img"],
          tid: [index],
          config: {
            type: "simple-image",
            layer: { src: `2026-11-29-h00-t${index}/bg.png` },
            logo: { src: `logo/2026/${name}` },
          },
        })),
      },
    ]),
  );
  const decisions: ReviewDecision[] = [
    { year: "2026", fileName: variant, action: "replace" },
    { year: "2026", fileName: independent, action: "preserve" },
  ];
  return {
    root,
    image,
    logoDir,
    manifest,
    rules,
    standard,
    variant,
    independent,
    decisions,
    years: scanLogos({}, root),
    revision: reviewRevision(root),
  };
}

describe("Logo 批量执行与恢复", () => {
  it("批量修改引用、保存免检规则并归档零引用素材，保留原始数据备份", () => {
    const f = fixture();
    const original = fs.readFileSync(f.manifest, "utf8");
    const result = applyDecisions(f.decisions, f.years, f.revision, f.root);
    expect(result.references).toBe(1);
    expect(result.archived).toBe(1);
    expect(fs.readFileSync(f.manifest, "utf8")).toContain(f.standard);
    expect(fs.readFileSync(f.manifest, "utf8")).not.toContain(f.variant);
    expect(JSON.parse(fs.readFileSync(f.rules, "utf8")).preserve).toContain(
      f.independent,
    );
    expect(fs.existsSync(path.join(f.logoDir, f.variant))).toBe(false);
    expect(
      fs.existsSync(path.join(f.root, ".cache/variants-logo/2026", f.variant)),
    ).toBe(true);
    expect(
      fs.readFileSync(
        path.join(f.root, result.backup, "src/manifest/2026.json"),
        "utf8",
      ),
    ).toBe(original);
    expect(() =>
      applyDecisions(f.decisions, f.years, f.revision, f.root),
    ).toThrow("已变化");
  });

  it("已归档变种再次出现（同内容复用与异内容哈希备份）均可与其他决定同批提交，回滚可恢复原引用和原图", () => {
    const f = fixture();
    const variantDiff = `${"d".repeat(40)}.png`;
    fs.writeFileSync(path.join(f.logoDir, variantDiff), f.image);

    // 预置已有归档：variant 为完全相同字节，variantDiff 为不同历史字节
    const archiveDir = path.join(f.root, ".cache/variants-logo/2026");
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(archiveDir, f.variant), f.image);
    const oldDifferentBytes = Buffer.from("historical-different-archive-bytes");
    fs.writeFileSync(path.join(archiveDir, variantDiff), oldDifferentBytes);

    fs.writeFileSync(
      f.rules,
      JSON.stringify({
        standards: { "2026": `logo/2026/${f.standard}` },
        preserve: [],
        variants: [f.variant, variantDiff],
      }),
    );
    fs.writeFileSync(
      f.manifest,
      JSON.stringify([
        {
          date: "2026-11-29",
          refs: [f.variant, variantDiff, f.independent].map((name, index) => ({
            id: `2026-11-29-h00-t${index}`,
            name: `banner-${index}`,
            tags: ["img"],
            tid: [index],
            config: {
              type: "simple-image",
              layer: { src: `2026-11-29-h00-t${index}/bg.png` },
              logo: { src: `logo/2026/${name}` },
            },
          })),
        },
      ]),
    );

    const years = scanLogos({}, f.root);
    const revision = reviewRevision(f.root);
    const batchDecisions: ReviewDecision[] = [
      { year: "2026", fileName: f.variant, action: "replace" },
      { year: "2026", fileName: variantDiff, action: "replace" },
      { year: "2026", fileName: f.independent, action: "preserve" },
    ];

    // 1. 先验证后续步骤异常回滚时：原引用、原图与预先存在的归档均完好恢复
    const beforeManifest = fs.readFileSync(f.manifest, "utf8");
    expect(() =>
      applyDecisions(batchDecisions, years, revision, f.root, {
        hooks: {
          onBeforeCommit: () => {
            throw new Error("模拟提交前中断");
          },
        },
      }),
    ).toThrow("已回滚");

    expect(fs.readFileSync(f.manifest, "utf8")).toBe(beforeManifest);
    expect(fs.readFileSync(path.join(f.logoDir, f.variant))).toEqual(f.image);
    expect(fs.readFileSync(path.join(f.logoDir, variantDiff))).toEqual(f.image);
    expect(fs.readFileSync(path.join(archiveDir, f.variant))).toEqual(f.image);
    expect(fs.readFileSync(path.join(archiveDir, variantDiff))).toEqual(
      oldDifferentBytes,
    );

    // 2. 再验证正常提交：三项决定同时生效，同内容归档复用，异内容归档生成独立哈希文件
    const summary = applyDecisions(batchDecisions, years, revision, f.root);
    expect(summary.references).toBe(2);
    expect(summary.archived).toBe(2);
    expect(summary.preserved).toBe(1);
    expect(fs.existsSync(path.join(f.logoDir, f.variant))).toBe(false);
    expect(fs.existsSync(path.join(f.logoDir, variantDiff))).toBe(false);
    expect(fs.readFileSync(path.join(archiveDir, f.variant))).toEqual(f.image);
    expect(fs.readFileSync(path.join(archiveDir, variantDiff))).toEqual(
      oldDifferentBytes,
    );

    const archivedFiles = fs.readdirSync(archiveDir);
    const hashedCopy = archivedFiles.find((name) =>
      name.startsWith(`${"d".repeat(40)}.`),
    );
    expect(hashedCopy).toBeDefined();
    expect(fs.readFileSync(path.join(archiveDir, hashedCopy!))).toEqual(
      f.image,
    );
  });

  it("扫描后数据变化时拒绝写入", () => {
    const f = fixture();
    fs.appendFileSync(f.manifest, "\n");
    const before = fs.readFileSync(f.manifest, "utf8");
    expect(() =>
      applyDecisions(f.decisions, f.years, f.revision, f.root),
    ).toThrow("已变化");
    expect(fs.readFileSync(f.manifest, "utf8")).toBe(before);
    expect(fs.existsSync(path.join(f.logoDir, f.variant))).toBe(true);
    expect(fs.existsSync(path.join(f.root, ".cache/logo-backups"))).toBe(false);
  });

  it("归档失败时恢复已经修改的 Manifest 和规则，保留素材和恢复记录", () => {
    const f = fixture();
    const beforeManifest = fs.readFileSync(f.manifest, "utf8");
    const beforeRules = fs.readFileSync(f.rules, "utf8");
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to).includes("variants-logo")) throw new Error("模拟归档失败");
      rename(from, to);
    });
    expect(() =>
      applyDecisions(f.decisions, f.years, f.revision, f.root),
    ).toThrow("已回滚");
    expect(fs.readFileSync(f.manifest, "utf8")).toBe(beforeManifest);
    expect(fs.readFileSync(f.rules, "utf8")).toBe(beforeRules);
    expect(fs.existsSync(path.join(f.logoDir, f.variant))).toBe(true);
    expect(
      fs.readdirSync(path.join(f.root, ".cache/logo-backups")),
    ).toHaveLength(1);
  });

  it("新年份尚未选标杆时不写入任何变更", () => {
    const f = fixture();
    fs.writeFileSync(
      f.rules,
      JSON.stringify({ standards: {}, preserve: [], variants: [] }),
    );
    const years = scanLogos({}, f.root);
    const revision = reviewRevision(f.root);
    expect(() => applyDecisions(f.decisions, years, revision, f.root)).toThrow(
      "选择标杆",
    );
    expect(fs.existsSync(path.join(f.root, ".cache/logo-backups"))).toBe(false);
  });

  it("单实例锁自动清理已退出进程的过期 PID 锁，但拦截仍存活的进程锁", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "logo-lock-"));
    roots.push(root);
    const lockFile = path.join(root, ".cache/clean-logo.lock");
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    // 写入一个必然不存在的无效超大 PID 模拟上次异常退出残留锁
    fs.writeFileSync(lockFile, "99999999\n");

    const release = acquireSingleInstanceLock(lockFile);
    expect(fs.readFileSync(lockFile, "utf8").trim()).toBe(String(process.pid));

    // 将锁改为父进程 PID（存活且不等于当前 PID）验证拒绝重复启动
    fs.writeFileSync(lockFile, `${process.ppid}\n`);
    expect(() => acquireSingleInstanceLock(lockFile)).toThrow("已有正在运行");

    fs.writeFileSync(lockFile, `${process.pid}\n`);
    release();
    expect(fs.existsSync(lockFile)).toBe(false);
  });
});

describe("已知变种候选与默认决定", () => {
  function knownFixture() {
    const f = fixture();
    const rules = JSON.parse(fs.readFileSync(f.rules, "utf8"));
    rules.variants = [f.variant];
    fs.writeFileSync(f.rules, JSON.stringify(rules));
    return f;
  }

  it("已知变种绕过白色和相似度筛选，但不会伪造相似度分数", () => {
    const f = knownFixture();
    const analyze = matcher.analyzeLogoImage;
    vi.spyOn(matcher, "analyzeLogoImage").mockImplementation((...args) => ({
      ...analyze(...args),
      isWhiteOrGrayscale: false,
    }));
    const years = scanLogos({}, f.root);
    expect(years[0]!.candidates.map((item) => item.fileName)).toEqual([
      f.variant,
    ]);
    expect(years[0]!.candidates[0]!.similarityToStandard).toBe(0);
    const seeded = seedKnownVariantDecisions([], years);
    expect(seeded).toEqual([
      { year: "2026", fileName: f.variant, action: "replace", source: "rule" },
    ]);
    expect(parseDecisions(seeded)[0]!.source).toBe("rule");
  });

  it("没有标杆时也展示单个已知变种，但不预选替换", () => {
    const f = knownFixture();
    fs.writeFileSync(
      f.rules,
      JSON.stringify({
        standards: {},
        preserve: [f.standard, f.independent],
        variants: [f.variant],
      }),
    );
    const years = scanLogos({}, f.root);
    expect(years[0]!.candidates.map((item) => item.fileName)).toEqual([
      f.variant,
    ]);
    expect(years[0]!.candidates[0]!.similarityToStandard).toBeNull();
    expect(seedKnownVariantDecisions([], years)).toEqual([]);
  });

  it("刷新和重新载入草稿时，人工暂不处理或保留优先于自动预选", () => {
    const f = knownFixture();
    const years = scanLogos({}, f.root);
    for (const action of ["pending", "preserve"] as const) {
      const manual: ReviewDecision[] = [
        { year: "2026", fileName: f.variant, action },
      ];
      const restored = parseDecisions(JSON.parse(JSON.stringify(manual)));
      expect(seedKnownVariantDecisions(restored, years)).toEqual(manual);
    }
  });

  it("执行其他标记时不修改已取消预选的变种", () => {
    const f = knownFixture();
    const years = scanLogos({}, f.root);
    const revision = reviewRevision(f.root);
    const result = applyDecisions(
      [
        { year: "2026", fileName: f.variant, action: "pending" },
        { year: "2026", fileName: f.independent, action: "preserve" },
      ],
      years,
      revision,
      f.root,
    );
    expect(result.archived).toBe(0);
    expect(result.references).toBe(0);
    expect(fs.readFileSync(f.manifest, "utf8")).toContain(f.variant);
    expect(fs.existsSync(path.join(f.logoDir, f.variant))).toBe(true);
    const deferred: ReviewDecision[] = [
      { year: "2026", fileName: f.variant, action: "pending" },
    ];
    expect(seedKnownVariantDecisions(deferred, scanLogos({}, f.root))).toEqual(
      deferred,
    );
  });

  it("全部暂不处理时拒绝执行且不生成备份", () => {
    const f = knownFixture();
    const years = scanLogos({}, f.root);
    expect(() =>
      applyDecisions(
        [{ year: "2026", fileName: f.variant, action: "pending" }],
        years,
        reviewRevision(f.root),
        f.root,
      ),
    ).toThrow("请先标记");
    expect(fs.existsSync(path.join(f.root, ".cache/logo-backups"))).toBe(false);
  });
});
