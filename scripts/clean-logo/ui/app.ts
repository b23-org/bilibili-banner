import type {
  ApplySummary,
  ReviewAction,
  ReviewDecision,
  ReviewState,
  ReviewYear,
} from "../types";

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`缺少页面元素：${id}`);
  return node as T;
}
const notice = element("notice");
const navigation = element("years");
const candidates = element("candidates");
const standard = element("standard");
const applyButton = element<HTMLButtonElement>("apply");
const clearButton = element<HTMLButtonElement>("clear");
const background = element<HTMLSelectElement>("background");
let state: ReviewState;
let activeYear = "";
const decisions = new Map<string, ReviewDecision>();
let saveQueue = Promise.resolve();
let saving = 0;
let saveError = false;
let applying = false;

function stored(key: string, value?: string): string | null {
  try {
    if (value !== undefined)
      sessionStorage.setItem(`logo-review:${key}`, value);
    return sessionStorage.getItem(`logo-review:${key}`);
  } catch {
    return null;
  }
}

function showNotice(message: string, error = false): void {
  notice.textContent = message;
  notice.classList.toggle("error", error);
}

async function request<T>(url: string, payload?: unknown): Promise<T> {
  const response = await fetch(
    url,
    payload === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
  );
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error ?? `请求失败：${response.status}`);
  return data as T;
}

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
}

function logoPreview(year: string, fileName: string): HTMLAnchorElement {
  const link = node("a", undefined, "preview");
  link.href = `/logos/${year}/${fileName}`;
  link.target = "_blank";
  link.rel = "noopener";
  link.title = "在新标签页查看原图";
  const image = node("img");
  image.src = link.href;
  image.alt = `${year} 年 Logo ${fileName}`;
  image.loading = "lazy";
  link.append(image);
  return link;
}

function targetFor(year: ReviewYear | undefined): string | null {
  if (!year) return null;
  return (
    [...decisions.values()].find(
      (item) => item.year === year.year && item.action === "standard",
    )?.fileName ??
    year.standardSrc?.split("/").at(-1) ??
    null
  );
}

function updateTarget(): void {
  standard.replaceChildren();
  const year = state.years.find((year) => year.year === activeYear);
  if (!year) return;
  const target = targetFor(year);
  const info = node("div", undefined, "standard-info");
  info.append(node("strong", target ? "本年替换目标" : "本年尚未选择标杆"));
  if (target) {
    standard.append(logoPreview(year.year, target));
    info.append(node("small", target));
    const details =
      year.candidates.find((item) => item.fileName === target) ??
      year.standardDetails;
    if (details) {
      info.append(
        node(
          "small",
          `${details.width} × ${details.height} px · 有效边界 ${details.bbox} · ${details.center}`,
        ),
      );
    }
    info.append(
      node(
        "small",
        target === year.standardSrc?.split("/").at(-1)
          ? "当前标杆"
          : "新标杆 · 批量执行后生效",
      ),
    );
  } else {
    info.append(
      node("small", "先将一个候选标记为“设为标杆”，再标记需要替换的 Logo。"),
    );
  }
  standard.append(info);
}

function updateControls(): void {
  const items = [...decisions.values()].filter(
    (item) => item.action !== "pending",
  );
  const count = (action: ReviewAction) =>
    items.filter((item) => item.action === action).length;
  element("selection-count").textContent = items.length
    ? `已标记 ${items.length} 项 · 标杆 ${count("standard")} / 保留 ${count("preserve")} / 替换 ${count("replace")}`
    : "尚未标记";
  element("save-state").textContent = applying
    ? "正在执行，请勿关闭服务…"
    : saving
      ? "正在保存草稿…"
      : saveError
        ? "草稿未保存，请重试标记；若有冲突，请刷新核对。"
        : state.stale
          ? "旧草稿已过期，请清空标记后重新审查。"
          : "草稿已保存 · 标记不会立即修改素材";
  const missingTarget = items.some(
    (item) =>
      item.action === "replace" &&
      !targetFor(state.years.find((year) => year.year === item.year)),
  );
  applyButton.disabled =
    !items.length ||
    !!saving ||
    applying ||
    saveError ||
    state.stale ||
    !!state.scanError ||
    missingTarget;
  applyButton.textContent = applying ? "执行中…" : "批量执行";
  applyButton.title = missingTarget
    ? "部分年份尚未选择标杆"
    : "执行全部年份的标记";
  clearButton.disabled =
    (!items.length && !state.stale) || applying || !!saving;
  for (const select of candidates.querySelectorAll<HTMLSelectElement>(
    "select",
  )) {
    select.disabled = applying || state.stale || !!state.scanError;
    const value = decisions.get(select.dataset.key!)?.action ?? "pending";
    select.value = value;
    const automatic =
      value === "replace" &&
      decisions.get(select.dataset.key!)?.source === "rule";
    select.classList.toggle("automatic-selection", automatic);
    const badge = select.closest(".logo-card")?.querySelector(".variant-badge");
    if (badge)
      badge.textContent = automatic ? "已知变种 · 自动预选" : "已知变种";
    select
      .closest(".logo-card")
      ?.classList.toggle("marked", value !== "pending");
  }
}

function saveDraft(): void {
  const snapshot = [...decisions.values()];
  saving++;
  updateControls();
  saveQueue = saveQueue.then(async () => {
    try {
      const result = await request<{ version: number }>("/api/draft", {
        revision: state.revision,
        version: state.version,
        decisions: snapshot,
      });
      if (state.stale) showNotice("旧草稿已清空，请重新核对并标记候选。");
      state.version = result.version;
      state.draft = { revision: state.revision, decisions: snapshot };
      state.stale = false;
      saveError = false;
    } catch (error) {
      saveError = true;
      showNotice(error instanceof Error ? error.message : String(error), true);
    } finally {
      saving--;
      updateControls();
    }
  });
}

function renderYear(): void {
  const year = state.years.find((year) => year.year === activeYear);
  candidates.replaceChildren();
  for (const button of navigation.querySelectorAll("button")) {
    button.setAttribute(
      "aria-current",
      String(button.dataset.year === activeYear),
    );
  }
  if (!year) {
    element("year-count").textContent = "";
    standard.replaceChildren();
    candidates.append(
      node("p", "没有可审查的年份，请检查本地 Logo 素材。", "empty"),
    );
    return;
  }
  element("year-title").textContent = `${year.year} 年`;
  element("year-count").textContent =
    `${year.totalLogos} 个 Logo · ${year.candidates.length} 个待审查`;
  element("hint").textContent = year.standardSrc
    ? "与当前标杆比较。尺寸和有效边界可帮助区分留白变化；相似度仅作参考。点击图片可查看原图。"
    : "相似组仅用于对比，百分比以各组首图为参照。每年仍只有一个替换标杆，请核对不同组的替换目标。";
  updateTarget();
  for (const item of year.candidates) {
    const key = `${year.year}/${item.fileName}`;
    const card = node("article", undefined, "logo-card");
    const heading = node("div", undefined, "card-heading");
    heading.append(
      node(
        "span",
        item.group === null
          ? year.standardSrc
            ? "与当前标杆比较"
            : "待选择年度标杆"
          : `相似组 ${item.group}`,
      ),
    );
    heading.append(
      node(
        "span",
        item.similarity === null
          ? "相似度未计算"
          : `相似度 ${item.similarity}%`,
      ),
    );
    if (item.knownVariant)
      heading.prepend(node("span", "已知变种", "variant-badge"));
    card.append(heading, logoPreview(year.year, item.fileName));
    const metrics = node("p", undefined, "metrics");
    metrics.append(
      node("span", `${item.width} × ${item.height} px`),
      node("br"),
      node("span", `有效边界 ${item.bbox}`),
      node("br"),
      node("span", item.center || "无有效边界"),
    );
    card.append(metrics, node("code", item.fileName, "filename"));
    if (item.bannerId) {
      const link = node("a", `查看 Banner：${item.bannerId}`, "banner-link");
      link.href = `http://localhost:5173/?id=${encodeURIComponent(item.bannerId)}`;
      link.target = "_blank";
      link.rel = "noopener";
      link.title = "需另行启动 pnpm dev（默认端口 5173）";
      card.append(link);
    }
    const label = node("label", undefined, "decision");
    label.append(node("span", "处理方式"));
    const select = node("select");
    select.dataset.key = key;
    for (const [value, title] of [
      ["pending", "暂不处理"],
      ["standard", "设为标杆"],
      ["preserve", "保留，后续免检"],
      ["replace", "替换为标杆"],
    ]) {
      const option = node("option", title);
      option.value = value!;
      select.append(option);
    }
    select.addEventListener("change", () => {
      const action = select.value;
      if (action === "standard" || action === "preserve") {
        for (const [otherKey, decision] of decisions) {
          if (
            otherKey !== key &&
            decision.fileName === item.fileName &&
            decision.source === "rule"
          ) {
            decisions.set(otherKey, {
              ...decision,
              action: "pending",
              source: undefined,
            });
          }
        }
      }
      if (action === "standard") {
        for (const [otherKey, decision] of decisions) {
          if (decision.year === year.year && decision.action === "standard")
            decisions.set(otherKey, {
              ...decision,
              action: "pending",
              source: undefined,
            });
        }
      }
      decisions.set(key, {
        year: year.year,
        fileName: item.fileName,
        action: action as ReviewAction,
      });
      updateTarget();
      saveDraft();
    });
    label.append(select);
    card.append(label);
    candidates.append(card);
  }
  if (!year.candidates.length)
    candidates.append(
      node(
        "p",
        "本年没有待审查候选。已保留、归档及不满足相似度条件的 Logo 不在此列。",
        "empty",
      ),
    );
  updateControls();
}

clearButton.addEventListener("click", () => {
  decisions.clear();
  for (const year of state.years) {
    for (const item of year.candidates) {
      decisions.set(`${year.year}/${item.fileName}`, {
        year: year.year,
        fileName: item.fileName,
        action: "pending",
      });
    }
  }
  updateTarget();
  saveDraft();
});

applyButton.addEventListener("click", async () => {
  applying = true;
  updateControls();
  showNotice("正在应用标记、更新引用并归档素材…");
  try {
    const { result, warning } = await request<{
      result: ApplySummary;
      warning: string;
    }>("/api/apply", {
      revision: state.revision,
      version: state.version,
    });
    stored(
      "result",
      `已执行：改写 ${result.references} 处引用，归档 ${result.archived} 张图片，保留 ${result.preserved} 项，设置 ${result.standards} 个标杆。备份：${result.backup}${warning ? `。${warning}` : ""}`,
    );
    stored("year", activeYear);
    stored("scroll", String(window.scrollY));
    window.location.reload();
  } catch (error) {
    // 响应丢失时执行可能已经完成，不自动重试写入请求。
    showNotice(
      `${error instanceof Error ? error.message : String(error)}。若连接中断，请刷新核对实际结果后再操作。`,
      true,
    );
    applying = false;
    updateControls();
  }
});

background.addEventListener("change", () => {
  document.body.classList.toggle("checker", background.value === "checker");
  stored("background", background.value);
});
window.addEventListener("beforeunload", (event) => {
  if (saving) {
    event.preventDefault();
    event.returnValue = "";
  }
});
window.addEventListener("pagehide", () => {
  stored("year", activeYear);
  stored("scroll", String(window.scrollY));
});

async function initialize(): Promise<void> {
  state = await request<ReviewState>("/api/state");
  for (const decision of state.draft.decisions)
    decisions.set(`${decision.year}/${decision.fileName}`, decision);
  const selected = stored("year");
  activeYear =
    state.years.find((year) => year.year === selected)?.year ??
    state.years.find((year) => year.candidates.length)?.year ??
    state.years[0]?.year ??
    "";
  background.value = stored("background") === "checker" ? "checker" : "dark";
  document.body.classList.toggle("checker", background.value === "checker");
  for (const year of state.years) {
    const button = node("button");
    button.type = "button";
    button.dataset.year = year.year;
    button.append(
      node("span", year.year),
      node("span", String(year.candidates.length)),
    );
    button.addEventListener("click", () => {
      activeYear = year.year;
      stored("year", activeYear);
      renderYear();
      window.scrollTo(0, 0);
    });
    navigation.append(button);
  }
  renderYear();
  updateControls();
  const result = stored("result");
  stored("result", "");
  showNotice(
    state.scanError ||
      (state.stale
        ? "素材或规则已变化，旧草稿不能直接执行。请先清空标记，再重新审查。"
        : result ||
          "已知变种以琥珀色预选替换，可修改或取消。核对后点击“批量执行”，标记可跨年份累计。"),
    !!state.scanError || state.stale,
  );
  const scroll = Number(stored("scroll") ?? 0);
  requestAnimationFrame(() =>
    window.scrollTo(0, Number.isFinite(scroll) ? scroll : 0),
  );
}

void initialize().catch((error) =>
  showNotice(
    `无法加载审查页面：${error instanceof Error ? error.message : String(error)}`,
    true,
  ),
);
