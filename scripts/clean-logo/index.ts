import { startReviewServer } from "./server";
import type { CleanLogoOptions } from "./types";

function parseCliArgs(args: readonly string[]): CleanLogoOptions | "help" {
  const options: CleanLogoOptions = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") return "help";
    if (arg === "--scan" || arg === "--apply") {
      throw new Error(
        "Markdown 工作流已退役。请运行 pnpm clean-logo，在浏览器中标记并点击“批量执行”。",
      );
    }
    const [flag, inline] = arg.split("=");
    if (!["--year", "-y", "--port"].includes(flag!)) {
      throw new Error(`未知参数：${arg}`);
    }
    const value = inline ?? args[++i];
    if (flag === "--port") {
      if (
        !value ||
        !/^\d+$/.test(value) ||
        Number(value) < 1 ||
        Number(value) > 65535
      ) {
        throw new Error("--port 必须为 1–65535 的整数。");
      }
      options.port = Number(value);
    } else {
      if (!value || !/^\d{4}$/.test(value)) {
        throw new Error("--year 必须为四位年份。");
      }
      options.targetYear = value;
    }
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  if (options === "help") {
    console.log(`
Logo 本地审查工具

用法：pnpm clean-logo [--year YYYY] [--port 4174]

  -y, --year YYYY   只审查指定年份，默认扫描全部年份
  --port PORT      本地服务端口，默认 4174
  -h, --help       显示帮助

打开终端给出的本地地址，对比并标记多个 Logo，然后点击“批量执行”。
标记自动保存到 .cache/，执行成功后页面自动刷新。
需要本地 public/assets/logo 素材；使用 Ctrl+C 停止服务。
`);
    return;
  }
  await startReviewServer(options);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
