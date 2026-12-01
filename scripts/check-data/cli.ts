import type { CheckDataOptions } from "./types";

export type ParseArgumentsResult =
  | { readonly type: "options"; readonly options: CheckDataOptions }
  | { readonly type: "help" };

export function printHelp(): void {
  console.log(`
元数据与物理资产一致性校验工具

Usage:
  pnpm check-data [options]

Options:
  --clean          持写锁安全清理空资源目录并执行完整数据校验
  --manifest-only  仅执行元数据 JSON Schema 与路径契约校验（跳过磁盘扫描，供 CI 使用）
  -h, --help       显示此帮助信息
`);
}

const USAGE = "用法: pnpm check-data [--clean] [--manifest-only] [-h|--help]";

export function parseArguments(args: readonly string[]): ParseArgumentsResult {
  if (args.includes("-h") || args.includes("--help")) {
    return { type: "help" };
  }

  const allowedArguments = new Set(["--clean", "--manifest-only"]);
  const unknownArguments = args.filter(
    (argument) => !allowedArguments.has(argument),
  );

  if (unknownArguments.length > 0) {
    throw new Error(`未知参数: ${unknownArguments.join(", ")}\n${USAGE}`);
  }

  if (args.includes("--clean") && args.includes("--manifest-only")) {
    throw new Error(
      `参数冲突: --clean 与 --manifest-only 不能同时使用\n${USAGE}`,
    );
  }

  return {
    type: "options",
    options: {
      clean: args.includes("--clean"),
      manifestOnly: args.includes("--manifest-only"),
    },
  };
}
