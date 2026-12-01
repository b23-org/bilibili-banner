import fs from "node:fs";
import path from "node:path";
import {
  analyzeLogoImage,
  calculateLogoSimilarity,
  evaluateBBoxCentering,
} from "../shared/logo-image";
import { loadLogoRules } from "../shared/logo-rules";
import { readAllManifests } from "../shared/manifest";
import {
  DEFAULT_PROJECT_ROOT,
  resolveWorkspacePaths,
  type WorkspacePaths,
} from "../shared/paths";
import type {
  CandidateLogoItem,
  CleanLogoOptions,
  ClusterGroup,
  YearScanResult,
} from "./types";

export { evaluateBBoxCentering, loadLogoRules };

/**
 * 遍历全部年度清单，收集每个 Logo 文件名首次出现的代表 Banner ID
 */
export function collectManifestLogoBanners(
  manifestDir: string,
): Map<string, string> {
  const bannerMap = new Map<string, string>();
  if (!fs.existsSync(manifestDir)) return bannerMap;

  for (const { entries } of readAllManifests(manifestDir)) {
    for (const group of entries) {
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
  }

  return bannerMap;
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
 * 扫描待审查白色 Logo 与已知变种候选
 */
export function scanLogos(
  options: CleanLogoOptions,
  rootOrPaths: string | WorkspacePaths = DEFAULT_PROJECT_ROOT,
): YearScanResult[] {
  const paths =
    typeof rootOrPaths === "string"
      ? resolveWorkspacePaths(rootOrPaths)
      : rootOrPaths;

  if (!fs.existsSync(paths.logoDir)) {
    throw new Error("未找到 public/assets/logo 目录，请先准备本地 Logo 素材。");
  }

  const logoRules = loadLogoRules(paths.logoRulesFile);
  const manifestBannerMap = collectManifestLogoBanners(paths.manifestDir);
  const preserveSet = new Set(logoRules.preserve);
  const variantsSet = new Set(logoRules.variants);

  const availableYears = fs
    .readdirSync(paths.logoDir)
    .filter((y) => {
      try {
        return (
          /^\d{4}$/.test(y) &&
          fs.statSync(path.join(paths.logoDir, y)).isDirectory()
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
    const yearDir = path.join(paths.logoDir, year);
    const standardLogoSrc = logoRules.standards[year] ?? null;
    const standardFileName = standardLogoSrc
      ? path.basename(standardLogoSrc)
      : null;
    const standardFullPath = standardLogoSrc
      ? path.resolve(paths.assetsDir, standardLogoSrc)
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
        // 标杆损坏将在应用阶段拦截
      }
    }

    const fileNames = fs
      .readdirSync(yearDir)
      .filter((f) => /^[a-f0-9]{40}\.png$/.test(f))
      .sort();

    const whiteItems: CandidateLogoItem[] = [];
    const knownItems: CandidateLogoItem[] = [];

    for (const fileName of fileNames) {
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
      const clusters = clusterWithCompleteLinkage(
        whiteItems.filter((item) => !item.knownVariant),
        0.8,
      );
      const duplicateClusters = clusters.filter((c) => c.length > 1);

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
