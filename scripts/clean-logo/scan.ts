import fs from "node:fs";
import path from "node:path";
import {
  analyzeLogoImage,
  calculateLogoSimilarity,
} from "../grab/core/logo-matcher";
import type { LogoRules } from "../grab/support/types";
import type {
  CandidateLogoItem,
  CleanLogoOptions,
  ClusterGroup,
  YearScanResult,
} from "./types";

/**
 * 遍历 manifest 收集每个 Logo 对应的代表 Banner ID
 */
export function collectManifestLogoBanners(
  manifestDir: string,
): Map<string, string> {
  const bannerMap = new Map<string, string>();
  if (!fs.existsSync(manifestDir)) return bannerMap;

  const files = fs
    .readdirSync(manifestDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const file of files) {
    try {
      const content = fs.readFileSync(path.join(manifestDir, file), "utf8");
      const list = JSON.parse(content) as {
        refs?: { id?: string; config?: { logo?: { src?: string } } }[];
      }[];

      for (const group of list) {
        for (const ref of group.refs ?? []) {
          const logoSrc = ref.config?.logo?.src;
          if (logoSrc && ref.id) {
            const fileName = path.basename(logoSrc);
            if (!bannerMap.has(fileName)) {
              bannerMap.set(fileName, ref.id);
            }
          }
        }
      }
    } catch {
      // 忽略无法解析的 manifest
    }
  }

  return bannerMap;
}

/**
 * 读取 Logo 规则知识库
 */
export function loadLogoRules(rulesPath: string): LogoRules {
  if (!fs.existsSync(rulesPath)) {
    return { standards: {}, preserve: [], variants: [] };
  }
  const parsed = JSON.parse(fs.readFileSync(rulesPath, "utf8")) as LogoRules;
  if (
    !parsed ||
    typeof parsed.standards !== "object" ||
    !parsed.standards ||
    Array.isArray(parsed.standards) ||
    !Array.isArray(parsed.preserve) ||
    !Array.isArray(parsed.variants) ||
    !Object.entries(parsed.standards).every(
      ([year, src]) =>
        /^\d{4}$/.test(year) &&
        typeof src === "string" &&
        new RegExp(`^logo/${year}/[a-f0-9]{40}\\.png$`).test(src),
    ) ||
    ![...parsed.preserve, ...parsed.variants].every(
      (name) => typeof name === "string" && /^[a-f0-9]{40}\.png$/.test(name),
    )
  ) {
    throw new Error("Logo 规则格式无效，请检查 scripts/data/logo-rules.json。");
  }
  return parsed;
}

/**
 * 计算 Logo 有效 BBox 在画布中的居中状态
 * 允许离散像素网格引起的 1px 奇偶差值 (diffX <= 1 && diffY <= 1 视为正中心)
 */
export function evaluateBBoxCentering(
  width: number,
  height: number,
  bbox: { minX: number; maxX: number; minY: number; maxY: number } | null,
): { isCentered: boolean; centerTag: string } {
  if (!bbox) return { isCentered: false, centerTag: "" };

  const left = bbox.minX;
  const right = width - 1 - bbox.maxX;
  const top = bbox.minY;
  const bottom = height - 1 - bbox.maxY;
  const diffX = Math.abs(left - right);
  const diffY = Math.abs(top - bottom);

  if (diffX <= 1 && diffY <= 1) {
    return { isCentered: true, centerTag: "🎯 **正中心**" };
  }

  const parts: string[] = [];
  if (diffX > 1) {
    const ox = Math.round(diffX / 2);
    parts.push(left < right ? `偏左 ${ox}px` : `偏右 ${ox}px`);
  }
  if (diffY > 1) {
    const oy = Math.round(diffY / 2);
    parts.push(top < bottom ? `偏上 ${oy}px` : `偏下 ${oy}px`);
  }
  return { isCentered: false, centerTag: `*(${parts.join(", ")})*` };
}

/**
 * 层次聚类（完全链接法 Complete Linkage）
 * 用于新年份冷启动或无标杆年份时的全量无监督分组
 */
export function clusterWithCompleteLinkage(
  items: CandidateLogoItem[],
  threshold = 0.8,
): CandidateLogoItem[][] {
  const clusters: CandidateLogoItem[][] = items.map((it) => [it]);

  while (true) {
    let bestPair: [number, number] | null = null;
    let bestMinSim = -1;

    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const clusterA = clusters[i]!;
        const clusterB = clusters[j]!;
        let minSim = 1;

        for (const a of clusterA) {
          for (const b of clusterB) {
            const s = calculateLogoSimilarity(a.analysis, b.analysis);
            if (s < minSim) minSim = s;
          }
        }

        if (minSim >= threshold && minSim > bestMinSim) {
          bestMinSim = minSim;
          bestPair = [i, j];
        }
      }
    }

    if (!bestPair) break;

    const [c1, c2] = bestPair;
    clusters[c1] = clusters[c1]!.concat(clusters[c2]!);
    clusters.splice(c2, 1);
  }

  return clusters;
}

/**
 * 扫描候选；展示与执行由调用方负责
 */
export function scanLogos(
  options: CleanLogoOptions,
  projectRoot = process.cwd(),
): YearScanResult[] {
  const baseLogoDir = path.resolve(projectRoot, "public/assets/logo");
  const manifestDir = path.resolve(projectRoot, "src/manifest");
  const rulesPath = path.resolve(projectRoot, "scripts/data/logo-rules.json");

  if (!fs.existsSync(baseLogoDir)) {
    throw new Error("未找到 public/assets/logo 目录，请先准备本地 Logo 素材。");
  }

  const logoRules = loadLogoRules(rulesPath);
  const manifestBannerMap = collectManifestLogoBanners(manifestDir);
  const preserveSet = new Set(logoRules.preserve);
  const variantsSet = new Set(logoRules.variants);

  const availableYears = fs
    .readdirSync(baseLogoDir)
    .filter((y) => {
      try {
        return (
          /^\d{4}$/.test(y) &&
          fs.statSync(path.join(baseLogoDir, y)).isDirectory()
        );
      } catch {
        return false;
      }
    })
    .sort();

  let yearsToProcess: string[];
  if (options.targetYear) {
    if (!availableYears.includes(options.targetYear)) {
      throw new Error(
        `未找到 ${options.targetYear} 年资源，可用年份：${availableYears.join(", ")}`,
      );
    }
    yearsToProcess = [options.targetYear];
    console.log(`[单年模式] 正在扫描 ${options.targetYear} 年的 Logo...`);
  } else {
    yearsToProcess = availableYears;
    console.log(
      `[全量模式] 正在扫描全量年份 (${availableYears.length} 个年份)...`,
    );
  }

  const scanResults: YearScanResult[] = [];

  for (const year of yearsToProcess) {
    const yearDir = path.join(baseLogoDir, year);
    const standardLogoSrc = logoRules.standards[year] ?? null;
    const standardFileName = standardLogoSrc
      ? path.basename(standardLogoSrc)
      : null;
    const standardFullPath = standardLogoSrc
      ? path.resolve(projectRoot, "public/assets", standardLogoSrc)
      : null;

    let standardAnalysis = null;
    const hasStandard = Boolean(
      standardFullPath && fs.existsSync(standardFullPath),
    );
    if (hasStandard && standardFullPath) {
      try {
        const stdBuf = fs.readFileSync(standardFullPath);
        standardAnalysis = analyzeLogoImage(stdBuf);
      } catch {
        // 忽略
      }
    }

    const fileNames = fs
      .readdirSync(yearDir)
      .filter((f) => /^[a-f0-9]{40}\.png$/.test(f))
      .sort();

    const whiteItems: CandidateLogoItem[] = [];
    const knownItems: CandidateLogoItem[] = [];

    for (const fileName of fileNames) {
      // 已知变种仍需审查；只有免检项跳过。
      if (preserveSet.has(fileName)) {
        continue;
      }

      const filePath = path.join(yearDir, fileName);
      try {
        const buf = fs.readFileSync(filePath);
        const analysis = analyzeLogoImage(buf);

        const knownVariant = variantsSet.has(fileName);
        if (analysis.isWhiteOrGrayscale || knownVariant) {
          const centerStatus = evaluateBBoxCentering(
            analysis.width,
            analysis.height,
            analysis.bbox,
          );
          const bboxStr = analysis.bbox
            ? `${analysis.bbox.width}x${analysis.bbox.height} (x:${analysis.bbox.minX}, y:${analysis.bbox.minY})`
            : "N/A";

          const item: CandidateLogoItem = {
            year,
            fileName,
            relativePublicPath: `public/assets/logo/${year}/${fileName}`,
            absolutePath: filePath,
            representativeBannerId: manifestBannerMap.get(fileName) ?? null,
            analysis,
            similarityToStandard: null,
            knownVariant,
            isCentered: centerStatus.isCentered,
            centerTag: centerStatus.centerTag,
            bboxStr,
          };
          if (analysis.isWhiteOrGrayscale) whiteItems.push(item);
          if (knownVariant) knownItems.push(item);
        }
      } catch (err: unknown) {
        console.warn(
          `[跳过] 解析失败: ${fileName} (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }

    if (hasStandard && standardAnalysis) {
      // ── 模式 A：已有标杆基准模式 ──
      const candidates: CandidateLogoItem[] = [];
      const comparisonItems = [...new Set([...knownItems, ...whiteItems])];
      for (const item of comparisonItems) {
        if (item.fileName === standardFileName) {
          continue;
        }
        const sim = calculateLogoSimilarity(item.analysis, standardAnalysis);
        if (item.knownVariant || sim >= 0.8) {
          item.similarityToStandard = Number((sim * 100).toFixed(1));
          candidates.push(item);
        }
      }
      candidates.sort(
        (a, b) =>
          Number(b.knownVariant) - Number(a.knownVariant) ||
          (b.similarityToStandard ?? 0) - (a.similarityToStandard ?? 0),
      );

      scanResults.push({
        year,
        standardSrc: standardLogoSrc,
        standardFileName,
        standardDetails: {
          width: standardAnalysis.width,
          height: standardAnalysis.height,
          bbox: standardAnalysis.bbox
            ? `${standardAnalysis.bbox.width}x${standardAnalysis.bbox.height} (x:${standardAnalysis.bbox.minX}, y:${standardAnalysis.bbox.minY})`
            : "N/A",
          center: evaluateBBoxCentering(
            standardAnalysis.width,
            standardAnalysis.height,
            standardAnalysis.bbox,
          )
            .centerTag.replace(/[*🎯]/gu, "")
            .trim(),
        },
        totalLogos: fileNames.length,
        whiteLogos: whiteItems.length,
        candidates,
      });
    } else {
      // ── 模式 B：新年份/无标杆冷启动聚类模式 ──
      const clusters = clusterWithCompleteLinkage(
        whiteItems.filter((item) => !item.knownVariant),
        0.8,
      );
      // 仅保留成员数 >= 2 的相似组（单个独立 Logo 不存在重复变种，不予成组）
      const duplicateClusters = clusters.filter((c) => c.length > 1);

      // 对每个群组排序：优先有效 BBox 正中心、有效面积大、有代表 Banner ID
      const clusterGroups: ClusterGroup[] = duplicateClusters.map((c, idx) => {
        c.sort((a, b) => {
          if (a.isCentered && !b.isCentered) return -1;
          if (!a.isCentered && b.isCentered) return 1;
          const areaA =
            (a.analysis.bbox?.width ?? 0) * (a.analysis.bbox?.height ?? 0);
          const areaB =
            (b.analysis.bbox?.width ?? 0) * (b.analysis.bbox?.height ?? 0);
          if (areaA !== areaB) return areaB - areaA;
          return a.fileName.localeCompare(b.fileName);
        });

        // 计算组内所有成员与组内第 1 个元素的相似度
        const leader = c[0]!;
        for (const member of c) {
          if (member === leader) {
            member.similarityToStandard = 100;
          } else {
            const s = calculateLogoSimilarity(leader.analysis, member.analysis);
            member.similarityToStandard = Number((s * 100).toFixed(1));
          }
        }

        return {
          groupId: idx + 1,
          members: c,
        };
      });

      // 组间排序：成员多的群组排在前面
      clusterGroups.sort((a, b) => b.members.length - a.members.length);
      const clusterMemberFiles = clusterGroups.flatMap((g) => g.members);

      scanResults.push({
        year,
        standardSrc: null,
        standardFileName: null,
        totalLogos: fileNames.length,
        whiteLogos: whiteItems.length,
        candidates: [...knownItems, ...clusterMemberFiles],
        clusterGroups,
      });
    }
  }

  return scanResults;
}
