import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import Ajv, { type ErrorObject } from "ajv";
import * as TJS from "ts-json-schema-generator";
import type { BannerEntry } from "../../src/types";
import {
  type AssetRefType,
  canonicalizeAssetSource,
  getAssetPathViolation,
} from "../shared/asset-path";
import {
  collectConfigSources,
  collectStructuredAssetRefs,
  listManifestFiles,
} from "../shared/manifest";
import { DEFAULT_PROJECT_ROOT, type WorkspacePaths } from "../shared/paths";
import type { ManifestContext, StepResult, ValidationIssue } from "./types";

const ID_PATTERN = /^(\d{4})-(\d{2})-\d{2}/;

const ALLOWED_EXTENSIONS: Record<AssetRefType, ReadonlySet<string>> = {
  image: new Set(["png", "jpg", "jpeg", "webp", "gif"]),
  video: new Set(["mp4", "webm"]),
  json: new Set(["json"]),
  audio: new Set(["mp3", "ogg", "wav", "m4a"]),
  model: new Set(["glb"]),
  font: new Set(["ttf", "otf", "woff", "woff2"]),
};

function describeSchemaError(error: ErrorObject): string {
  const location = error.instancePath || "/";
  return `${location} ${error.message ?? "不符合 Schema"}`;
}

function getExtension(src: string): string {
  const name = src.slice(src.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function describeOwner(
  manifestFile: string,
  refId: string,
  semanticKeys: readonly string[],
): string {
  const semantic =
    semanticKeys.length > 0 ? ` (${semanticKeys.join(", ")})` : "";
  return `${manifestFile}:${refId}${semantic}`;
}

const validatorCache = new Map<string, ReturnType<Ajv["compile"]>>();

function getBannerEntryValidator(
  typesPath: string,
  tsconfigPath: string,
): ReturnType<Ajv["compile"]> {
  const mtimeMs = statSync(typesPath).mtimeMs;
  const cacheKey = `${typesPath}\0${tsconfigPath}\0${mtimeMs}`;
  const cached = validatorCache.get(cacheKey);
  if (cached) return cached;

  const generator = TJS.createGenerator({
    path: typesPath,
    tsconfig: tsconfigPath,
    expose: "all",
    topRef: true,
    jsDoc: "extended",
    sortProps: true,
    skipTypeCheck: true,
  });
  const schema = generator.createSchema("BannerEntry");
  const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
  validatorCache.set(cacheKey, validate);
  return validate;
}

/**
 * 校验全部年度清单的 JSON Schema 与纯元数据语义契约（不访问本地 `public/assets`）
 */
export function validateManifests(paths: WorkspacePaths): {
  context: ManifestContext | null;
  result: StepResult;
} {
  const startedAt = performance.now();
  const issues: ValidationIssue[] = [];
  const manifests: ManifestContext["manifests"] = [];

  if (!existsSync(paths.manifestDir)) {
    issues.push({
      kind: "manifest-root-missing",
      path: "src/manifest",
      message: "Manifest 目录不存在",
    });
    return {
      context: null,
      result: {
        name: "Manifest Schema 与契约校验",
        checked: 0,
        issues,
        durationMs: performance.now() - startedAt,
      },
    };
  }

  let validate: ReturnType<Ajv["compile"]>;
  try {
    // 始终基于项目源码中的 src/types.ts 生成最新 Schema，保证测试临时工作区也能复用
    const typesPath = existsSync(path.join(paths.root, "src/types.ts"))
      ? path.join(paths.root, "src/types.ts")
      : path.join(DEFAULT_PROJECT_ROOT, "src/types.ts");
    const tsconfigPath = existsSync(path.join(paths.root, "tsconfig.json"))
      ? path.join(paths.root, "tsconfig.json")
      : path.join(DEFAULT_PROJECT_ROOT, "tsconfig.json");

    validate = getBannerEntryValidator(typesPath, tsconfigPath);
  } catch (error) {
    issues.push({
      kind: "schema-generation-failed",
      path: "src/types.ts",
      message: error instanceof Error ? error.message : String(error),
    });
    return {
      context: null,
      result: {
        name: "Manifest Schema 与契约校验",
        checked: 0,
        issues,
        durationMs: performance.now() - startedAt,
      },
    };
  }

  const manifestFiles = listManifestFiles(paths.manifestDir);
  let checked = 0;

  for (const file of manifestFiles) {
    const relativePath = `src/manifest/${file}`;
    let value: unknown;

    try {
      value = JSON.parse(
        readFileSync(path.join(paths.manifestDir, file), "utf8"),
      );
    } catch (error) {
      issues.push({
        kind: "json-parse-error",
        path: relativePath,
        manifestFile: file,
        message: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    if (!Array.isArray(value)) {
      issues.push({
        kind: "manifest-shape-error",
        path: relativePath,
        manifestFile: file,
        message: "Manifest 顶层必须是数组",
      });
      continue;
    }

    const entries: BannerEntry[] = [];
    value.forEach((entry, index) => {
      checked++;
      if (!validate(entry)) {
        for (const error of validate.errors ?? []) {
          issues.push({
            kind: "schema-validation-error",
            path: `${relativePath}[${index}]${error.instancePath}`,
            manifestFile: file,
            message: describeSchemaError(error),
          });
        }
        return;
      }
      entries.push(entry as BannerEntry);
    });

    if (entries.length === value.length) {
      manifests.push({ file, entries });
    }
  }

  if (issues.length > 0) {
    return {
      context: null,
      result: {
        name: "Manifest Schema 与契约校验",
        checked,
        issues,
        durationMs: performance.now() - startedAt,
      },
    };
  }

  const refs = manifests.flatMap(({ file, entries }) =>
    entries.flatMap((entry) =>
      entry.refs.map((ref) => ({
        manifestFile: file,
        entryDate: entry.date,
        ref,
      })),
    ),
  );

  // 纯元数据级路径规范、类型冲突、命名空间与年月一致性检查（CI 亦可覆盖）
  const typesBySource = new Map<
    string,
    Map<
      AssetRefType,
      Array<{ manifestFile: string; refId: string; semanticKey: string }>
    >
  >();

  for (const { manifestFile, entryDate, ref } of refs) {
    const idMatch = ref.id.match(ID_PATTERN);
    if (!idMatch) {
      issues.push({
        kind: "invalid-ref-id",
        path: `src/manifest/${manifestFile}`,
        manifestFile,
        refId: ref.id,
        message: "ref.id 无法映射为 YYYY/MM 资源目录",
      });
    } else {
      const [, year, month] = idMatch;
      if (`${year}-${month}` !== entryDate.slice(0, 7)) {
        issues.push({
          kind: "date-path-mismatch",
          path: `${year}/${month}/${ref.id}`,
          manifestFile,
          refId: ref.id,
          message: `ref.id 年月与 entry.date ${entryDate} 不一致`,
        });
      }
    }

    const structured = collectStructuredAssetRefs(ref.config);
    const semanticsBySource = new Map<string, string[]>();
    for (const asset of structured) {
      const keys = semanticsBySource.get(asset.rawSrc) ?? [];
      keys.push(asset.semanticKey);
      semanticsBySource.set(asset.rawSrc, keys);

      const extension = getExtension(asset.canonicalSrc);
      if (!ALLOWED_EXTENSIONS[asset.type].has(extension)) {
        issues.push({
          kind: "asset-type-extension-mismatch",
          path: asset.rawSrc,
          manifestFile,
          refId: ref.id,
          message: `${asset.semanticKey} 声明为 ${asset.type}，但文件扩展名为 ${extension || "<none>"}`,
        });
      }

      if (
        asset.scope === "seasonal" &&
        !asset.canonicalSrc.startsWith(`${ref.id}/`)
      ) {
        issues.push({
          kind: "seasonal-asset-owner-mismatch",
          path: asset.rawSrc,
          manifestFile,
          refId: ref.id,
          message: `${asset.semanticKey} 必须位于 ${ref.id}/ 命名空间`,
        });
      }

      if (asset.scope === "extension" && asset.extensionKey) {
        const expectedPrefix = `extensions/${asset.extensionKey}/`;
        if (!asset.canonicalSrc.startsWith(expectedPrefix)) {
          issues.push({
            kind: "extension-asset-owner-mismatch",
            path: asset.rawSrc,
            manifestFile,
            refId: ref.id,
            message: `${asset.semanticKey} 必须位于 ${expectedPrefix} 命名空间`,
          });
        }
      }

      const typeOwners = typesBySource.get(asset.canonicalSrc) ?? new Map();
      const owners = typeOwners.get(asset.type) ?? [];
      owners.push({
        manifestFile,
        refId: ref.id,
        semanticKey: asset.semanticKey,
      });
      typeOwners.set(asset.type, owners);
      typesBySource.set(asset.canonicalSrc, typeOwners);
    }

    const manifestYear = manifestFile.replace(/\.json$/, "");
    for (const rawSrc of collectConfigSources(ref.config)) {
      const semanticKeys = semanticsBySource.get(rawSrc) ?? [];
      const violation = getAssetPathViolation(rawSrc);
      if (violation) {
        issues.push({
          kind: "invalid-asset-path",
          path: rawSrc,
          manifestFile,
          refId: ref.id,
          message: `${violation}; owner: ${describeOwner(manifestFile, ref.id, semanticKeys)}`,
        });
      }

      const canonicalSrc = canonicalizeAssetSource(rawSrc);
      const logoMatch = canonicalSrc.match(/^(?:assets\/)?logo\/(\d{4})\//);
      if (logoMatch && logoMatch[1] !== manifestYear) {
        issues.push({
          kind: "logo-year-mismatch",
          path: canonicalSrc,
          manifestFile,
          refId: ref.id,
          message: `Banner 所属年份 (${manifestYear}) 与引用的 Logo 年份 (${logoMatch[1]}) 不一致`,
        });
      }
    }
  }

  for (const [src, typeOwners] of typesBySource) {
    if (typeOwners.size <= 1) continue;
    const owners = [...typeOwners.entries()].flatMap(([type, entries]) =>
      entries.map(
        (entry) =>
          `${type}: ${describeOwner(entry.manifestFile, entry.refId, [entry.semanticKey])}`,
      ),
    );
    const firstOwner = [...typeOwners.values()][0]?.[0];
    issues.push({
      kind: "asset-type-conflict",
      path: src,
      manifestFile: firstOwner?.manifestFile,
      refId: firstOwner?.refId,
      message: `同一资源路径声明了多种类型: ${owners.join("; ")}`,
    });
  }

  const context: ManifestContext = { manifests, refs };
  return {
    context,
    result: {
      name: "Manifest Schema 与契约校验",
      checked,
      issues,
      durationMs: performance.now() - startedAt,
    },
  };
}
