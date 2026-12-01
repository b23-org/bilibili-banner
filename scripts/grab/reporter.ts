import type { GrabEvent, Reporter } from "./types";

export function createTerminalReporter(): Reporter {
  return (event: GrabEvent) => {
    switch (event.type) {
      case "fetch:start": {
        process.stdout.write(`\x1b[K正在请求 [${event.regionName}] 数据...\r`);
        break;
      }
      case "fetch:done": {
        break;
      }
      case "fetch:skip": {
        process.stdout.write("\x1b[K");
        console.log(
          `\x1b[90m- [${event.regionName}] 跳过: ${event.reason}\x1b[0m`,
        );
        break;
      }
      case "fetch:error": {
        process.stdout.write("\x1b[K");
        console.warn(
          `\x1b[33m⚠️ 请求 [${event.regionName}] 失败: ${event.error.message}\x1b[0m`,
        );
        break;
      }
      case "download:start": {
        console.log(
          `\x1b[36m▶ 开始下载:\x1b[0m ${event.displayName} (共 ${event.totalFiles} 个资源)`,
        );
        break;
      }
      case "download:progress": {
        process.stdout.write(
          `\x1b[K  正在下载 ${event.displayName}: [${event.doneFiles}/${event.totalFiles}]\r`,
        );
        break;
      }
      case "download:done": {
        process.stdout.write("\x1b[K");
        console.log(`\x1b[32m✔ 下载完成:\x1b[0m ${event.displayName}`);
        break;
      }
      case "download:error": {
        process.stdout.write("\x1b[K");
        console.error(
          `\x1b[31m✖ 下载出错 [${event.displayName}]: ${event.error.message}\x1b[0m`,
        );
        break;
      }
      case "publish:start": {
        console.log(`\x1b[34m⇪ 正在发布:\x1b[0m ${event.displayName}`);
        break;
      }
      case "publish:done": {
        console.log(`\x1b[32m✔ 发布成功:\x1b[0m ${event.displayName}`);
        break;
      }
      case "pipeline:stage-separator": {
        console.log("=====================");
        break;
      }
      case "extensions:detected": {
        const files = event.bannerIds.map((id) => `${id}.json`).join(", ");
        console.log(
          `\x07\x1b[33m\n================================\n⚠️ 检测到扩展字段 extensions: [${event.keys.join(", ")}]\n原始快照已保存到 .cache/extensions/ (${files})\n请手动检查是否需要特殊代码适配\n================================\x1b[0m`,
        );
        break;
      }
      case "pipeline:summary": {
        process.stdout.write("\x1b[K");
        const { result } = event;
        const failedText =
          result.failedCount > 0 ? `，失败 ${result.failedCount} 个` : "";
        console.log("\n----------------------------------------");
        console.log(
          `抓取完成统计: 获取到 ${result.fetchedCount} 个 Banner 快照，其中新数据 ${result.newCount} 个，跳过重复 ${result.skippedCount} 个，成功发布 ${result.publishedCount} 个${failedText}。`,
        );
        console.log("----------------------------------------\n");
        break;
      }
    }
  };
}

export function createSilentReporter(): Reporter {
  return () => {};
}
