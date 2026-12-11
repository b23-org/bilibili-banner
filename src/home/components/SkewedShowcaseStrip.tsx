import type { JSX } from "preact";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import { resolveAssetUrl } from "../../core/preload";
import { TAG_ORDER, TagBadge } from "../../ui/components/TagBadge";
import {
  computeVisibleFeaturedCount,
  FEATURED_BANNERS,
  type FeaturedBannerRef,
  STRIP_MAX_COLLAPSED_WIDTH,
  shuffleFeaturedBanners,
} from "../featuredBanners";

/** 斜切倾角（与 CSS skewX(-14deg) 严格对应，用于计算顶边中心水平偏移） */
const SKEW_RAD = (14 * Math.PI) / 180;
export const POPOVER_WIDTH = 344;
export const POPOVER_EDGE_MARGIN = 12;

/** 与 HomeApp.css 中 .home-strip__card / .is-active 的 flex-grow 权重严格一致 */
export const REST_CARD_FLEX = 1;
export const ACTIVE_CARD_FLEX = 2.65;

/** 对齐 src/ui/components/Popover.tsx 的延迟与动画时序 */
const POPOVER_SHOW_DELAY_MS = 200;
const POPOVER_HIDE_DELAY_MS = 150;
const POPOVER_UNMOUNT_MS = 300;

export interface StripMetrics {
  stripWidth: number;
  stripHeight: number;
  paddingLeft: number;
  paddingRight: number;
  gap: number;
}

/**
 * 一步预计算第 idx 张斜切卡在完全展开终态下的悬浮窗与小箭头水平坐标：
 * - 不读取 flex 过渡期间的中间态 DOM 矩形，从根源消除“先移向窄卡旧位置、再随撑开二次重定位”的两段位移
 */
export function computeTargetPopoverCoords(
  idx: number,
  count: number,
  metrics: StripMetrics,
): { left: number; arrowLeft: number } {
  const { stripWidth, stripHeight, paddingLeft, paddingRight, gap } = metrics;
  const totalFlex = (count - 1) * REST_CARD_FLEX + ACTIVE_CARD_FLEX;
  const cardsWidth = Math.max(
    0,
    stripWidth - paddingLeft - paddingRight - (count - 1) * gap,
  );

  const restCardWidth = (cardsWidth * REST_CARD_FLEX) / totalFlex;
  const activeCardWidth = (cardsWidth * ACTIVE_CARD_FLEX) / totalFlex;
  const finalCardLeft = paddingLeft + idx * (restCardWidth + gap);

  // skewX(-14deg) 使顶边中心相较盒模型几何中心向右偏移 +(H/2) * tan(14°)
  const topEdgeShift = stripHeight * 0.5 * Math.tan(SKEW_RAD);
  const anchorX = finalCardLeft + activeCardWidth * 0.5 + topEdgeShift;

  const maxLeft = Math.max(
    POPOVER_EDGE_MARGIN,
    stripWidth - POPOVER_WIDTH - POPOVER_EDGE_MARGIN,
  );
  const clampedLeft = Math.min(
    maxLeft,
    Math.max(POPOVER_EDGE_MARGIN, anchorX - POPOVER_WIDTH * 0.5),
  );
  const arrowLeft = Math.min(
    POPOVER_WIDTH - 24,
    Math.max(24, anchorX - clampedLeft),
  );

  return { left: clampedLeft, arrowLeft };
}

export function getArchiveHref(id: string): string {
  return `/archive?id=${encodeURIComponent(id)}&locate=1`;
}

/**
 * 底部 /x/x/x/x/x/x 宽屏自适应斜切精选画廊
 * - 每次进入首页随机排布精选列表，再按视口宽度分档挂载 6 / 8 / 10 张卡片，未显示项不渲染 DOM、不发图片请求
 * - 预计算展开终态坐标 + 与卡片同曲线 (0.36s) 单次横向滑行，彻底消除两段式位移
 * - 显式维护 isPopoverOpen 意图状态（对齐 Popover.tsx），确保移出后任意时刻重入均可正常弹出
 */
export function SkewedShowcaseStrip(): JSX.Element {
  const [orderedBanners, setOrderedBanners] = useState<
    readonly FeaturedBannerRef[]
  >(() => shuffleFeaturedBanners(FEATURED_BANNERS));
  const [visibleCount, setVisibleCount] = useState<6 | 8 | 10>(() =>
    typeof window !== "undefined"
      ? computeVisibleFeaturedCount(window.innerWidth)
      : 6,
  );
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [popoverIndex, setPopoverIndex] = useState<number | null>(null);
  const [isPopoverOpen, setIsPopoverOpen] = useState(false);
  const [isPopoverMounted, setIsPopoverMounted] = useState(false);
  const [isPopoverVisible, setIsPopoverVisible] = useState(false);
  const [canGlide, setCanGlide] = useState(false);
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [popoverCoords, setPopoverCoords] = useState<{
    left: number;
    arrowLeft: number;
  }>({
    left: 24,
    arrowLeft: POPOVER_WIDTH / 2,
  });

  const stripRef = useRef<HTMLDivElement>(null);
  const popoverElRef = useRef<HTMLAnchorElement>(null);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const unmountTimerRef = useRef<number | null>(null);
  const glideTimerRef = useRef<number | null>(null);

  const visibleItems = useMemo<readonly FeaturedBannerRef[]>(
    () => orderedBanners.slice(0, visibleCount),
    [orderedBanners, visibleCount],
  );

  const safeHoveredIndex =
    hoveredIndex !== null && hoveredIndex < visibleItems.length
      ? hoveredIndex
      : null;
  const safePopoverIndex =
    popoverIndex !== null && popoverIndex < visibleItems.length
      ? popoverIndex
      : null;
  const popoverItem =
    safePopoverIndex !== null ? visibleItems[safePopoverIndex] : null;

  const clearShowTimer = useCallback(() => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
  }, []);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const clearUnmountTimer = useCallback(() => {
    if (unmountTimerRef.current !== null) {
      window.clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
  }, []);

  const clearGlideTimer = useCallback(() => {
    if (glideTimerRef.current !== null) {
      window.clearTimeout(glideTimerRef.current);
      glideTimerRef.current = null;
    }
  }, []);

  // 监听视口宽度分档更新 6 / 8 / 10；若从浏览器往返缓存 (bfcache) 重新进入首页，同样刷新一次随机排序
  useEffect(() => {
    const handleResize = () => {
      const next = computeVisibleFeaturedCount(window.innerWidth);
      setVisibleCount((prev) => (prev === next ? prev : next));
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        return;
      }
      clearShowTimer();
      clearHideTimer();
      clearUnmountTimer();
      clearGlideTimer();
      setHoveredIndex(null);
      setPopoverIndex(null);
      setIsPopoverOpen(false);
      setIsPopoverMounted(false);
      setIsPopoverVisible(false);
      setCanGlide(false);
      setOrderedBanners(shuffleFeaturedBanners(FEATURED_BANNERS));
    };
    window.addEventListener("resize", handleResize, { passive: true });
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [clearShowTimer, clearHideTimer, clearUnmountTimer, clearGlideTimer]);

  // 基于外层条带固定几何尺寸一步算出第 idx 张卡展开终态下的浮层坐标
  const updatePopoverPosition = useCallback(
    (idx: number | null) => {
      if (idx === null || !stripRef.current || typeof window === "undefined") {
        return;
      }
      const stripEl = stripRef.current;
      const stripWidth = stripEl.clientWidth;
      const stripHeight = stripEl.clientHeight;
      if (stripWidth <= 0) {
        return;
      }

      const style = window.getComputedStyle(stripEl);
      const paddingLeft = Number.parseFloat(style.paddingLeft) || 0;
      const paddingRight = Number.parseFloat(style.paddingRight) || 0;
      const gap =
        Number.parseFloat(style.columnGap) || Number.parseFloat(style.gap) || 0;

      setPopoverCoords(
        computeTargetPopoverCoords(idx, visibleItems.length, {
          stripWidth,
          stripHeight,
          paddingLeft,
          paddingRight,
          gap,
        }),
      );
    },
    [visibleItems.length],
  );

  // 严格仅在 isPopoverOpen === true 且未进入可见态时触发 0.3s 展开动画（避免关闭时反向误触发）
  useEffect(() => {
    if (
      isPopoverMounted &&
      isPopoverOpen &&
      safePopoverIndex !== null &&
      !isPopoverVisible
    ) {
      updatePopoverPosition(safePopoverIndex);
      if (popoverElRef.current) {
        void popoverElRef.current.offsetHeight;
      }
      const raf = requestAnimationFrame(() => {
        setIsPopoverVisible(true);
        clearGlideTimer();
        glideTimerRef.current = window.setTimeout(() => {
          glideTimerRef.current = null;
          setCanGlide(true);
        }, 40);
      });
      return () => {
        cancelAnimationFrame(raf);
      };
    }
    return undefined;
  }, [
    isPopoverMounted,
    isPopoverOpen,
    safePopoverIndex,
    isPopoverVisible,
    updatePopoverPosition,
    clearGlideTimer,
  ]);

  // 仅监听外层 .home-strip 自身尺寸（浏览器窗口缩放），不监听单卡展开动画，杜绝中途打断滑行过渡
  useEffect(() => {
    if (!isPopoverOpen || safePopoverIndex === null || !stripRef.current) {
      return;
    }
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const stripEl = stripRef.current;
    const observer = new ResizeObserver(() => {
      updatePopoverPosition(safePopoverIndex);
    });
    observer.observe(stripEl);
    return () => {
      observer.disconnect();
    };
  }, [isPopoverOpen, safePopoverIndex, updatePopoverPosition]);

  useEffect(() => {
    return () => {
      clearShowTimer();
      clearHideTimer();
      clearUnmountTimer();
      clearGlideTimer();
    };
  }, [clearShowTimer, clearHideTimer, clearUnmountTimer, clearGlideTimer]);

  const handleCardEnter = (idx: number) => {
    clearHideTimer();
    clearUnmountTimer();
    setHoveredIndex(idx);

    // 浮层已处于激活打开状态：一次性锁定新卡片展开终态坐标，执行单段同频滑行
    if (isPopoverOpen) {
      clearShowTimer();
      clearGlideTimer();
      setCanGlide(true);
      setIsPopoverVisible(true);
      setPopoverIndex(idx);
      updatePopoverPosition(idx);
      return;
    }

    // 浮层未打开（含首次进入，或移出关闭/淡出期间重新进入）：经 200ms hover-intent 延迟后在终态中心原地弹出
    clearShowTimer();
    showTimerRef.current = window.setTimeout(() => {
      showTimerRef.current = null;
      clearGlideTimer();
      setCanGlide(false);
      updatePopoverPosition(idx);
      setPopoverIndex(idx);
      setIsPopoverMounted(true);
      setIsPopoverOpen(true);
    }, POPOVER_SHOW_DELAY_MS);
  };

  const scheduleDeactivate = () => {
    clearShowTimer();
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      clearGlideTimer();
      setHoveredIndex(null);
      setIsPopoverOpen(false);
      setIsPopoverVisible(false);
      setCanGlide(false);
      clearUnmountTimer();
      unmountTimerRef.current = window.setTimeout(() => {
        unmountTimerRef.current = null;
        setIsPopoverMounted(false);
        setPopoverIndex(null);
      }, POPOVER_UNMOUNT_MS);
    }, POPOVER_HIDE_DELAY_MS);
  };

  const handlePopoverEnter = () => {
    if (!isPopoverOpen) {
      return;
    }
    clearShowTimer();
    clearHideTimer();
    clearUnmountTimer();
    if (safePopoverIndex !== null) {
      setHoveredIndex(safePopoverIndex);
      setIsPopoverVisible(true);
    }
  };

  const markImgFailed = (id: string) => {
    setFailedIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  const stageMaxWidth = visibleCount * STRIP_MAX_COLLAPSED_WIDTH;
  const activeTags = popoverItem
    ? TAG_ORDER.filter((t) => popoverItem.tags.includes(t))
    : [];
  const activeDate = popoverItem ? popoverItem.id.slice(0, 10) : "";

  return (
    <section
      className={`home-showcase ${isPopoverOpen ? "has-popover" : ""}`}
      aria-label="精选历史 Banner 预览"
    >
      <div
        className="home-showcase__stage"
        style={{ maxWidth: `${stageMaxWidth}px` }}
      >
        <div className="home-showcase__header">
          <h2 className="home-showcase__heading">精选 Banner 导览</h2>
        </div>

        <div className="home-showcase__strip-wrap">
          {/* 正坐标系悬浮简介窗（置于斜切 overflow:hidden 容器外部，对齐 Popover 0.3s 展开与 0.36s 同曲线单段滑行） */}
          <div className="home-showcase__popover-layer">
            {isPopoverMounted && popoverItem && (
              <a
                ref={popoverElRef}
                href={getArchiveHref(popoverItem.id)}
                className={[
                  "home-popover",
                  isPopoverVisible ? "is-visible" : "is-hidden",
                  canGlide ? "can-glide" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={{ left: `${popoverCoords.left}px` }}
                onMouseEnter={handlePopoverEnter}
                onMouseLeave={scheduleDeactivate}
              >
                <div className="home-popover__top">
                  <span className="home-popover__title">
                    {popoverItem.name}
                  </span>
                  <div className="home-popover__tags">
                    {activeTags.map((t) => (
                      <TagBadge key={t} tag={t} />
                    ))}
                  </div>
                </div>
                <div className="home-popover__date">{activeDate}</div>
                <p className="home-popover__desc">{popoverItem.description}</p>
                <div className="home-popover__cta">
                  <span>点击前往详情页体验</span>
                  <span aria-hidden="true">→</span>
                </div>
                <span
                  className="home-popover__arrow"
                  style={{ left: `${popoverCoords.arrowLeft}px` }}
                  aria-hidden="true"
                />
              </a>
            )}
          </div>

          {/* 底部 /x/x/x/x/x/x 斜切手风琴条带 */}
          <div ref={stripRef} className="home-strip">
            {visibleItems.map((item, index) => {
              const isActive = safeHoveredIndex === index;
              const isDimmed = safeHoveredIndex !== null && !isActive;
              const isFailed = failedIds.has(item.id);
              const restX = item.restFocalX ?? "50%";
              const activeX = item.activeFocalX ?? restX;
              const focalX = isActive ? activeX : restX;
              const year = item.id.slice(0, 4);

              return (
                <a
                  key={item.id}
                  href={getArchiveHref(item.id)}
                  className={[
                    "home-strip__card",
                    isActive ? "is-active" : "",
                    isDimmed ? "is-dimmed" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onMouseEnter={() => handleCardEnter(index)}
                  onMouseLeave={scheduleDeactivate}
                  onFocus={() => handleCardEnter(index)}
                  onBlur={scheduleDeactivate}
                  aria-label={`${item.name} (${year}) - ${item.description}`}
                >
                  <div className="home-strip__bleed">
                    {!isFailed ? (
                      <img
                        className="home-strip__img"
                        src={resolveAssetUrl(item.config.layer.src)}
                        alt={item.name}
                        style={{ objectPosition: `${focalX} 50%` }}
                        onError={() => markImgFailed(item.id)}
                      />
                    ) : (
                      <div className="home-strip__fallback">
                        <span className="home-strip__fallback-year">
                          {year}
                        </span>
                        <span className="home-strip__fallback-name">
                          {item.name}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="home-strip__caption" aria-hidden="true">
                    <span className="home-strip__year">{year}</span>
                    <span className="home-strip__name">{item.name}</span>
                  </div>
                </a>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
