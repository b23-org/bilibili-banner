import { RuntimeScope } from "../../runtime-scope";
import type { SpringGameRuntime } from "../core/game-runtime";
import type { SpringAssets } from "../core/spring-assets";

const GUIDE_PAGES = [
  "guidePage01",
  "guidePage02",
  "guidePage03",
  "guidePage04",
  "guidePage05",
  "guidePage06",
  "guidePage07",
  "guidePage08",
  "guidePage09",
  "guidePage10",
  "guidePage11",
] as const;

export function showGuide(
  shadowRoot: ShadowRoot,
  scaleFactor: number,
  onComplete: () => void,
  assets: SpringAssets,
  runtime: SpringGameRuntime,
  isReviewMode = false,
): void {
  let currentPageIndex = 0;
  const guideScope = new RuntimeScope();
  const unregisterFromGame = runtime.scope.addCleanup(() =>
    guideScope.dispose(),
  );
  const closeGuide = (): void => {
    guideScope.dispose();
    unregisterFromGame();
  };

  const overlay = document.createElement("div");
  overlay.classList.add("full");
  Object.assign(overlay.style, { overflow: "hidden", zIndex: "1" });
  shadowRoot.appendChild(overlay);
  guideScope.addCleanup(() => overlay.remove());

  const container = document.createElement("div");
  container.classList.add("guide-container");
  Object.assign(container.style, {
    position: "absolute",
    width: "1920px",
    height: "360px",
    top: "0",
    left: "0",
    background: "rgba(0, 0, 0, 0.1)",
    transformOrigin: "top left",
    transform: `scale(${scaleFactor || 1})`,
  });

  const style = document.createElement("style");
  style.textContent = `
.guide-close { position:absolute; width:58px; height:58px; top:28px; left:1132px; cursor:pointer; }
.guide-arrow { position:absolute; width:40px; height:30px; top:24px; left:160px; }
@keyframes arrow_floating { from { transform:translateX(0); } to { transform:translateX(5px); } }
@keyframes arrow_floating_r { from { transform:scaleX(-1) translateX(0); } to { transform:scaleX(-1) translateX(-5px); } }
`;
  container.appendChild(style);

  const bubble = document.createElement("div");
  bubble.classList.add("content-bubble");
  appendFillImage(bubble, assets.takeImage("guideBubble"));
  container.appendChild(bubble);

  const closeButton = document.createElement("div");
  closeButton.classList.add("guide-close");
  appendFillImage(closeButton, assets.takeImage("guideClose"));
  container.appendChild(closeButton);

  const pageContainer = document.createElement("div");
  Object.assign(pageContainer.style, {
    position: "absolute",
    width: "460px",
    height: "200px",
    top: "86px",
    left: "712px",
    display: "flex",
    alignItems: "center",
  });
  const pageImages = GUIDE_PAGES.map((key, index) => {
    const image = assets.takeImage(key);
    image.alt = "";
    Object.assign(image.style, {
      maxWidth: "100%",
      maxHeight: "100%",
      objectFit: "contain",
      display: index === 0 ? "block" : "none",
    });
    pageContainer.appendChild(image);
    return image;
  });
  container.appendChild(pageContainer);

  const nextOption = createOptionBubble(
    assets,
    "158px",
    "1185px",
    "怎么办",
    false,
  );
  const previousOption = createOptionBubble(
    assets,
    "245px",
    "1186px",
    "没听清...",
    true,
  );
  previousOption.root.style.display = "none";
  container.appendChild(nextOption.root);
  container.appendChild(previousOption.root);

  const switchPage = (target: number): void => {
    if (target < 0 || target > pageImages.length) return;
    if (target === pageImages.length) {
      overlay.remove();
      closeGuide();
      onComplete();
      return;
    }

    pageImages[currentPageIndex].style.display = "none";
    currentPageIndex = target;
    pageImages[currentPageIndex].style.display = "block";
    if (target === 0) {
      nextOption.label.textContent = "怎么办";
      previousOption.root.style.display = "none";
    } else if (target === 1) {
      previousOption.root.style.display = "block";
      nextOption.label.textContent = "嗯嗯";
    } else if (target === pageImages.length - 2) {
      nextOption.label.textContent = "嗯嗯";
    } else if (target === pageImages.length - 1) {
      nextOption.label.textContent = "OK，来吧";
    }
  };

  guideScope.listen(nextOption.root, "click", () => {
    switchPage(currentPageIndex + 1);
  });
  guideScope.listen(previousOption.root, "click", () => {
    switchPage(currentPageIndex - 1);
  });
  guideScope.listen(closeButton, "click", () => {
    overlay.remove();
    closeGuide();
    if (!isReviewMode) onComplete();
  });

  overlay.appendChild(container);
}

function createOptionBubble(
  assets: SpringAssets,
  top: string,
  left: string,
  text: string,
  reverseArrow: boolean,
): { root: HTMLDivElement; label: HTMLSpanElement } {
  const root = document.createElement("div");
  root.classList.add("option-bubble");
  Object.assign(root.style, { position: "absolute", top, left });
  appendFillImage(root, assets.takeImage("guideBubbleOption"));

  const label = document.createElement("span");
  label.textContent = text;
  Object.assign(label.style, { position: "relative", zIndex: "1" });
  root.appendChild(label);
  const arrow = assets.takeImage("guideArrow");
  arrow.classList.add("guide-arrow");
  arrow.alt = "";
  arrow.style.zIndex = "1";
  arrow.style.animation = reverseArrow
    ? "0.5s linear infinite alternate arrow_floating_r"
    : "0.5s linear infinite alternate arrow_floating";
  if (reverseArrow) arrow.style.transform = "scaleX(-1)";
  root.appendChild(arrow);
  return { root, label };
}

function appendFillImage(parent: HTMLElement, image: HTMLImageElement): void {
  parent.style.isolation = "isolate";
  image.alt = "";
  image.draggable = false;
  Object.assign(image.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    objectFit: "fill",
    pointerEvents: "none",
    zIndex: "-1",
  });
  parent.appendChild(image);
}
