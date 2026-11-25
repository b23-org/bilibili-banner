import { describe, expect, it } from "vitest";
import { parseDecisions } from "../scripts/clean-logo/review";
import {
  evaluateBBoxCentering,
  loadLogoRules,
} from "../scripts/clean-logo/scan";
import { loadKnownAssetIndex } from "../scripts/grab/core/dedup";
import { buildGrabConfig } from "../scripts/grab/support/config";

describe("纯内存判重与已知资产索引 loadKnownAssetIndex", () => {
  it("能快速从 Manifest 与 logo-rules 中投影出已知切图集合", () => {
    const config = buildGrabConfig();
    const t0 = performance.now();
    const assetIndex = loadKnownAssetIndex(config);
    const duration = performance.now() - t0;

    // 耗时应在 100ms 级别内（实测约 20ms）
    expect(duration).toBeLessThan(300);
    // 包含历史 variants 和 manifest 中的资源，总数应大于 2000 个
    expect(assetIndex.size).toBeGreaterThan(2000);

    // 检查 2026 年已知标杆与最新切片是否命中
    expect(assetIndex.has("cc7076d2639f877181621311ded1d425d29a89bd.png")).toBe(
      true,
    );

    // 检查 logo-rules.json.variants 中的变种切片是否命中
    const rules = loadLogoRules(config.logoRulesFilePath);
    for (const variant of rules.variants) {
      expect(assetIndex.has(variant)).toBe(true);
    }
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
    // 宽 220，bbox 180 (minX: 20, maxX: 199 -> left: 20, right: 220-1-199 = 20)
    // 高 100，bbox 50 (minY: 25, maxY: 74 -> top: 25, bottom: 100-1-74 = 25)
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
    // 宽 220，minX: 30, maxX: 209 -> left: 30, right: 10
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
