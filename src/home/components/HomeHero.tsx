import type { JSX } from "preact";

/**
 * 首页中部主视觉介绍区
 * - 直接以主标题切入，阐述档案馆作用与收录规模
 * - 提供全页唯一的醒目品牌蓝主行动按钮进入 /archive 详情页
 */
export function HomeHero(): JSX.Element {
  return (
    <main className="home-hero">
      <div className="home-hero__copy">
        <h1 className="home-hero__headline">
          重逢每一次打开 B 站时的
          <span className="home-hero__nowrap">第一眼风景</span>
        </h1>

        <p className="home-hero__desc">
          樱花树下野餐的 2233
          娘、雨夜房间里的白噪音，或是某次周年庆的干杯，那些曾在首页匆匆擦肩而过的插画与小彩蛋，串联起了十余年的四季时光。我们收集并复原了
          2013 年以来的历期 B
          站横幅，让你随时翻开这本动态画册，再次拨动画面里的微风、落叶与光影。
        </p>

        <p className="home-hero__stats">
          <span>
            <strong className="home-hero__stat-num">2013 至今</strong>
          </span>
          <span className="home-hero__stat-dot" aria-hidden="true">
            ·
          </span>
          <span>
            收录 <strong className="home-hero__stat-num">1,600+</strong> 期
          </span>
          <span className="home-hero__stat-dot" aria-hidden="true">
            ·
          </span>
          <span>
            主站与 <strong className="home-hero__stat-num">31</strong> 个分区
          </span>
        </p>

        <div className="home-hero__actions">
          <a href="/archive" className="home-hero__cta">
            <span>开始浏览</span>
            <svg
              className="home-hero__cta-arrow"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="5" y1="12" x2="19" y2="12" />
              <polyline points="12 5 19 12 12 19" />
            </svg>
          </a>
        </div>
      </div>
    </main>
  );
}
