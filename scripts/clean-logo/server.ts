import fs from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "../shared/files";
import {
  DEFAULT_PROJECT_ROOT,
  resolveWorkspacePaths,
  type WorkspacePaths,
} from "../shared/paths";
import { withWriteLock } from "../shared/write-lock";
import { applyDecisions } from "./apply";
import {
  parseDecisions,
  reviewRevision,
  seedKnownVariantDecisions,
  validateCandidates,
} from "./review";
import { scanLogos } from "./scan";
import type { CleanLogoOptions, ReviewDraft, ReviewState } from "./types";

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * 获取审查服务单实例锁；若检测到遗留锁对应的 PID 已不存在，自动清理过期锁并接管启动
 */
export function acquireSingleInstanceLock(lockFile: string): () => void {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });

  const tryCreate = () => {
    fs.writeFileSync(lockFile, `${process.pid}\n`, { flag: "wx" });
  };

  try {
    tryCreate();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }

    let existingPid = NaN;
    try {
      existingPid = Number.parseInt(
        fs.readFileSync(lockFile, "utf8").trim(),
        10,
      );
    } catch {
      existingPid = NaN;
    }

    if (existingPid !== process.pid && isProcessAlive(existingPid)) {
      throw new Error(
        `已有正在运行的 Logo 审查服务 (PID: ${existingPid})，请先关闭旧服务后再启动。`,
      );
    }

    // 旧进程已异常退出，自动清理遗留锁文件并重新获取
    fs.rmSync(lockFile, { force: true });
    try {
      tryCreate();
    } catch {
      throw new Error("已有正在运行的 Logo 审查服务，请先关闭旧服务后再启动。");
    }
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      const current = Number.parseInt(
        fs.readFileSync(lockFile, "utf8").trim(),
        10,
      );
      if (current === process.pid) {
        fs.rmSync(lockFile, { force: true });
      }
    } catch {
      // 忽略退出清理异常
    }
  };
}

async function readBody(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 2 * 1024 * 1024) throw new Error("提交内容过大。");
    chunks.push(buffer);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("无效请求。");
  }
  return body as Record<string, unknown>;
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(value));
}

export async function startReviewServer(
  options: CleanLogoOptions,
  rootOrPaths: string | WorkspacePaths = DEFAULT_PROJECT_ROOT,
): Promise<void> {
  const paths =
    typeof rootOrPaths === "string"
      ? resolveWorkspacePaths(rootOrPaths)
      : rootOrPaths;

  const release = acquireSingleInstanceLock(paths.cleanLogoLockFile);
  process.once("exit", release);

  try {
    // 扫描前短暂获取一次写锁以自动恢复任何中断遗留事务，随后立即释放锁
    withWriteLock(paths, () => {});

    let revision = reviewRevision(paths);
    let years = scanLogos(options, paths);
    if (reviewRevision(paths) !== revision) {
      throw new Error("扫描期间数据发生变化，请重新启动。");
    }

    const draftFile = path.join(
      paths.cacheDir,
      `logo-review-${options.targetYear ?? "all"}.json`,
    );
    let draft: ReviewDraft = { revision, decisions: [] };
    if (fs.existsSync(draftFile)) {
      const saved = JSON.parse(
        fs.readFileSync(draftFile, "utf8"),
      ) as ReviewDraft;
      if (typeof saved.revision !== "string") {
        throw new Error(`草稿无效：${path.basename(draftFile)}`);
      }
      draft = {
        revision: saved.revision,
        decisions: parseDecisions(saved.decisions),
      };
    }
    if (draft.revision === revision || draft.decisions.length === 0) {
      draft = {
        revision,
        decisions: seedKnownVariantDecisions(draft.decisions, years),
      };
      writeJsonAtomic(draftFile, draft);
    }

    let version = Date.now();
    let busy = false;
    let origin = "";
    let scanError = "";
    const uiDir = fileURLToPath(new URL("./ui/", import.meta.url));

    const server = createServer(async (request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      );
      if (!origin || request.headers.host !== new URL(origin).host) {
        json(response, 403, { error: "仅允许通过启动时显示的本机地址访问。" });
        return;
      }

      let ownsBusy = false;
      try {
        const url = new URL(request.url ?? "/", origin);
        if (request.method === "GET") {
          if (url.pathname === "/api/state") {
            json(response, 200, {
              revision,
              version,
              draft,
              stale: draft.decisions.length > 0 && draft.revision !== revision,
              scanError,
              years: years.map((year) => ({
                year: year.year,
                standardSrc: year.standardSrc,
                standardDetails: year.standardDetails,
                totalLogos: year.totalLogos,
                candidates: year.candidates.map((item) => ({
                  fileName: item.fileName,
                  width: item.analysis.width,
                  height: item.analysis.height,
                  bbox: item.bboxStr,
                  centered: item.isCentered,
                  center: item.centerTag.replace(/[*🎯]/gu, "").trim(),
                  similarity: item.similarityToStandard,
                  knownVariant: item.knownVariant,
                  bannerId: item.representativeBannerId,
                  group:
                    year.clusterGroups?.find((group) =>
                      group.members.some(
                        (member) => member.fileName === item.fileName,
                      ),
                    )?.groupId ?? null,
                })),
              })),
            } satisfies ReviewState);
            return;
          }

          const staticFiles: Record<string, [string, string]> = {
            "/": ["index.html", "text/html; charset=utf-8"],
            "/app.js": ["app.ts", "text/javascript; charset=utf-8"],
            "/style.css": ["style.css", "text/css; charset=utf-8"],
          };
          const asset = staticFiles[url.pathname];
          if (asset) {
            response.setHeader("Content-Type", asset[1]);
            const content = fs.readFileSync(path.join(uiDir, asset[0]), "utf8");
            response.end(
              asset[0].endsWith(".ts")
                ? stripTypeScriptTypes(content)
                : content,
            );
            return;
          }

          const image = url.pathname.match(
            /^\/logos\/(\d{4})\/([a-f0-9]{40}\.png)$/,
          );
          if (image) {
            const year = years.find((y) => y.year === image[1]);
            const allowed =
              year &&
              (year.standardSrc === `logo/${image[1]}/${image[2]}` ||
                year.candidates.some((item) => item.fileName === image[2]));
            if (allowed) {
              response.setHeader("Content-Type", "image/png");
              response.end(
                fs.readFileSync(path.join(paths.logoDir, image[1]!, image[2]!)),
              );
              return;
            }
          }

          json(response, 404, { error: "未找到该页面或资源。" });
          return;
        }

        if (
          request.method !== "POST" ||
          !["/api/draft", "/api/apply"].includes(url.pathname)
        ) {
          json(response, 405, { error: "不支持的操作。" });
          return;
        }
        if (
          request.headers.origin !== origin ||
          request.headers["content-type"] !== "application/json"
        ) {
          json(response, 403, { error: "写入操作必须来自本地审查页面。" });
          return;
        }
        if (busy) {
          json(response, 409, { error: "正在保存或执行，请稍后重试。" });
          return;
        }
        busy = true;
        ownsBusy = true;

        const body = await readBody(request);
        if (body.version !== version || body.revision !== revision) {
          json(response, 409, {
            error: "其他页面已更新标记，请刷新后重新核对。",
          });
          return;
        }

        if (url.pathname === "/api/draft") {
          const decisions = parseDecisions(body.decisions);
          validateCandidates(decisions, years);
          if (
            draft.revision !== revision &&
            draft.decisions.length &&
            decisions.some((item) => item.action !== "pending")
          ) {
            throw new Error("草稿基于旧数据，请先清空标记再重新审查。");
          }
          const next = { revision, decisions };
          writeJsonAtomic(draftFile, next);
          draft = next;
          version++;
          json(response, 200, { version });
        } else {
          if (scanError) throw new Error(scanError);
          if (draft.revision !== revision) {
            throw new Error("草稿已过期，请清空标记并重新审查。");
          }
          const deferred = draft.decisions.filter(
            (item) => item.action === "pending",
          );
          const result = applyDecisions(
            draft.decisions,
            years,
            revision,
            paths,
          );
          // 此后失败属于刷新/草稿保存失败，不能误报为替换失败或允许重复提交
          draft = { revision: "", decisions: [] };
          version++;
          const warnings: string[] = [];
          try {
            revision = reviewRevision(paths);
            const nextYears = scanLogos(options, paths);
            if (reviewRevision(paths) !== revision) {
              throw new Error("刷新期间数据发生变化");
            }
            years = nextYears;
          } catch (error) {
            scanError = `执行已完成，但重新扫描失败，请重启工具：${error instanceof Error ? error.message : String(error)}`;
            warnings.push(scanError);
            years = [];
          }
          const candidateKeys = new Set(
            years.flatMap((year) =>
              year.candidates.map((item) => `${year.year}/${item.fileName}`),
            ),
          );
          draft = {
            revision,
            decisions: seedKnownVariantDecisions(
              deferred.filter((item) =>
                candidateKeys.has(`${item.year}/${item.fileName}`),
              ),
              years,
            ),
          };
          try {
            writeJsonAtomic(draftFile, draft);
          } catch {
            warnings.push(
              "执行已完成，但无法清空磁盘草稿；重启后请丢弃旧标记。",
            );
          }
          json(response, 200, { result, warning: warnings.join("；") });
        }
      } catch (error) {
        json(response, 400, {
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        if (ownsBusy) busy = false;
      }
    });

    server.requestTimeout = 15000;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? 4174, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("无法获取服务端口。");
    }
    origin = `http://127.0.0.1:${address.port}`;
    const stop = () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    console.log(
      `\nLogo 审查页面：${origin}\n标记自动保存，点击“批量执行”后应用并刷新。按 Ctrl+C 停止服务。\n`,
    );
  } catch (error) {
    release();
    process.removeListener("exit", release);
    throw error;
  }
}
