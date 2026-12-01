import fs from "node:fs";

export interface LogoRules {
  readonly standards: Record<string, string>;
  readonly preserve: readonly string[];
  readonly variants: readonly string[];
}

const SHA1_PNG_PATTERN = /^[a-f0-9]{40}\.png$/;

/**
 * 严格校验 Logo 规则结构与哈希文件名合法性
 */
export function validateLogoRules(value: unknown): LogoRules {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Logo 规则格式无效，请检查 scripts/data/logo-rules.json。");
  }

  const parsed = value as Partial<LogoRules>;
  if (
    !parsed.standards ||
    typeof parsed.standards !== "object" ||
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
      (name) => typeof name === "string" && SHA1_PNG_PATTERN.test(name),
    )
  ) {
    throw new Error("Logo 规则格式无效，请检查 scripts/data/logo-rules.json。");
  }

  return {
    standards: { ...parsed.standards },
    preserve: [...parsed.preserve],
    variants: [...parsed.variants],
  };
}

/**
 * 读取并严格校验 Logo 规则文件
 * 当文件尚不存在且 allowMissing !== false 时返回空规则；文件存在但损坏时立即抛错
 */
export function loadLogoRules(
  rulesFilePath: string,
  options?: { allowMissing?: boolean },
): LogoRules {
  if (!fs.existsSync(rulesFilePath)) {
    if (options?.allowMissing === false) {
      throw new Error(`未找到 Logo 规则文件: ${rulesFilePath}`);
    }
    return { standards: {}, preserve: [], variants: [] };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(rulesFilePath, "utf8"));
  } catch (error) {
    throw new Error(
      `解析 Logo 规则文件失败 (${rulesFilePath}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  return validateLogoRules(raw);
}

/**
 * 生成按键与字母序稳定排序的 LogoRules 对象以便持久化
 */
export function normalizeLogoRulesForWrite(rules: LogoRules): LogoRules {
  const sortedStandards: Record<string, string> = {};
  for (const year of Object.keys(rules.standards).sort()) {
    sortedStandards[year] = rules.standards[year]!;
  }
  return validateLogoRules({
    standards: sortedStandards,
    preserve: Array.from(new Set(rules.preserve)).sort(),
    variants: Array.from(new Set(rules.variants)).sort(),
  });
}
