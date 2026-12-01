import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseDecisions } from "../scripts/clean-logo/review";
import { evaluateBBoxCentering } from "../scripts/clean-logo/scan";
import { loadKnownAssetIndex } from "../scripts/grab/dedup";
import { resolveWorkspacePaths } from "../scripts/shared/paths";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("纯内存判重与已知资产索引 loadKnownAssetIndex", () => {
  it("从自包含 Manifest 与 logo-rules.variants 中准确投影已知文件名集合，并在元数据损坏时立即抛错", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dedup-index-"));
    tempRoots.push(root);
    const paths = resolveWorkspacePaths(root);
    fs.mkdirSync(paths.manifestDir, { recursive: true });
    fs.mkdirSync(path.dirname(paths.logoRulesFile), { recursive: true });

    const standardLogo = `${"a".repeat(40)}.png`;
    const variantLogo = `${"b".repeat(40)}.png`;
    const slice1 = `${"1".repeat(40)}.png`;
    const slice2 = `${"2".repeat(40)}.webm`;

    fs.writeFileSync(
      paths.logoRulesFile,
      JSON.stringify({
        standards: { "2026": `logo/2026/${standardLogo}` },
        preserve: [],
        variants: [variantLogo],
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
              name: "sample",
              tags: ["video"],
              tid: [0],
              config: {
                type: "official_2021",
                layers: [
                  {
                    resources: [
                      { src: `2026-12-01-h00-t0/${slice1}` },
                      { src: `2026-12-01-h00-t0/${slice2}` },
                    ],
                  },
                ],
                logo: { src: `logo/2026/${standardLogo}` },
              },
            },
          ],
        },
      ]),
    );

    const index = loadKnownAssetIndex(paths);
    expect([...index].sort()).toEqual(
      [slice1, slice2, standardLogo, variantLogo].sort(),
    );

    // 清单损坏时严禁静默降级返回残缺集合
    fs.writeFileSync(path.join(paths.manifestDir, "2025.json"), "{bad json");
    expect(() => loadKnownAssetIndex(paths)).toThrow("Manifest");
  });
});

describe("Logo 审查结构化决策", () => {
  const fileName = `${"a".repeat(40)}.png`;
  it("接收明确选择的标记，不自动生成待替换项", () => {
    expect(parseDecisions([])).toEqual([]);
    expect(
      parseDecisions([{ year: "2026", fileName, action: "preserve" }]),
    ).toEqual([{ year: "2026", fileName, action: "preserve" }]);
  });
  it("拒绝路径穿越、重复操作与每年多个标杆", () => {
    expect(() =>
      parseDecisions([
        { year: "2026", fileName: "../logo.png", action: "replace" },
      ]),
    ).toThrow();
    const decision = { year: "2026", fileName, action: "standard" };
    expect(() => parseDecisions([decision, decision])).toThrow("多个标记");
    expect(() =>
      parseDecisions([
        decision,
        { ...decision, fileName: `${"b".repeat(40)}.png` },
      ]),
    ).toThrow("只能选择一个标杆");
  });
  it("拒绝跨年份对同一图片提交冲突决定", () => {
    expect(() =>
      parseDecisions([
        { year: "2025", fileName, action: "preserve" },
        { year: "2026", fileName, action: "replace" },
      ]),
    ).toThrow("不同年份");
  });
});

describe("evaluateBBoxCentering 居中度评估", () => {
  it("微小奇偶差值 (<= 1px) 判定为正中心", () => {
    const result = evaluateBBoxCentering(220, 100, {
      minX: 20,
      maxX: 199,
      minY: 25,
      maxY: 74,
    });
    expect(result.isCentered).toBe(true);
    expect(result.centerTag).toContain("正中心");
  });

  it("偏离中心时计算偏移像素与方向描述", () => {
    const result = evaluateBBoxCentering(220, 100, {
      minX: 30,
      maxX: 209,
      minY: 25,
      maxY: 74,
    });
    expect(result.isCentered).toBe(false);
    expect(result.centerTag).toContain("偏右 10px");
  });
});
