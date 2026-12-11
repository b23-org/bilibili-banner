import type { JSX } from "preact";
import { Popover } from "../../ui/components/Popover";

/**
 * 首页顶部导航栏
 * - 左侧：B 站小电视品牌图标与站点标题
 * - 右侧：哔哩哔哩官网、GitHub 源码仓库、版权声明与鸣谢浮层（复用详情页 Popover）
 * - 不放置重复的进入档案馆按钮，保持中部主行动按钮唯一视觉重心
 */
export function HomeHeader(): JSX.Element {
  return (
    <header className="home-header">
      <a
        href="/"
        className="home-header__brand"
        aria-label="Bilibili Banner 档案馆"
      >
        <svg
          className="home-header__tv-icon"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="currentColor"
          fillRule="evenodd"
          aria-hidden="true"
        >
          <path
            clipRule="evenodd"
            d="M4.977 3.561a1.31 1.31 0 111.818-1.884l2.828 2.728c.08.078.149.163.205.254h4.277a1.32 1.32 0 01.205-.254l2.828-2.728a1.31 1.31 0 011.818 1.884L17.82 4.66h.848A5.333 5.333 0 0124 9.992v7.34a5.333 5.333 0 01-5.333 5.334H5.333A5.333 5.333 0 010 17.333V9.992a5.333 5.333 0 015.333-5.333h.781L4.977 3.56zm.356 3.67a2.667 2.667 0 00-2.666 2.667v7.529a2.667 2.667 0 002.666 2.666h13.334a2.667 2.667 0 002.666-2.666v-7.53a2.667 2.667 0 00-2.666-2.666H5.333zm1.334 5.192a1.333 1.333 0 112.666 0v1.192a1.333 1.333 0 11-2.666 0v-1.192zM16 11.09c-.736 0-1.333.597-1.333 1.333v1.192a1.333 1.333 0 102.666 0v-1.192c0-.736-.597-1.333-1.333-1.333z"
          />
        </svg>
        <span className="home-header__wordmark">Bilibili Banner 档案馆</span>
      </a>

      <nav className="home-header__actions" aria-label="外部链接与站点声明">
        <a
          href="https://www.bilibili.com/"
          target="_blank"
          rel="noopener noreferrer"
          className="home-header__icon-btn"
          title="哔哩哔哩官网"
          aria-label="哔哩哔哩官网"
        >
          <span className="sr-only">哔哩哔哩官网</span>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="currentColor"
            fillRule="evenodd"
            aria-hidden="true"
          >
            <path
              clipRule="evenodd"
              d="M4.977 3.561a1.31 1.31 0 111.818-1.884l2.828 2.728c.08.078.149.163.205.254h4.277a1.32 1.32 0 01.205-.254l2.828-2.728a1.31 1.31 0 011.818 1.884L17.82 4.66h.848A5.333 5.333 0 0124 9.992v7.34a5.333 5.333 0 01-5.333 5.334H5.333A5.333 5.333 0 010 17.333V9.992a5.333 5.333 0 015.333-5.333h.781L4.977 3.56zm.356 3.67a2.667 2.667 0 00-2.666 2.667v7.529a2.667 2.667 0 002.666 2.666h13.334a2.667 2.667 0 002.666-2.666v-7.53a2.667 2.667 0 00-2.666-2.666H5.333zm1.334 5.192a1.333 1.333 0 112.666 0v1.192a1.333 1.333 0 11-2.666 0v-1.192zM16 11.09c-.736 0-1.333.597-1.333 1.333v1.192a1.333 1.333 0 102.666 0v-1.192c0-.736-.597-1.333-1.333-1.333z"
            />
          </svg>
        </a>

        <a
          href="https://github.com/b23-org/bilibili-banner"
          target="_blank"
          rel="noopener noreferrer"
          className="home-header__icon-btn"
          title="GitHub 源码仓库"
          aria-label="GitHub 源码仓库"
        >
          <span className="sr-only">GitHub 源码仓库</span>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M12 1C5.923 1 1 5.923 1 12c0 4.867 3.149 8.979 7.521 10.436.55.096.756-.233.756-.522 0-.262-.013-1.128-.013-2.049-2.764.509-3.479-.674-3.699-1.292-.124-.317-.66-1.293-1.127-1.554-.385-.207-.936-.715-.014-.729.866-.014 1.485.797 1.691 1.128.99 1.663 2.571 1.196 3.204.907.096-.715.385-1.196.701-1.471-2.448-.275-5.005-1.224-5.005-5.432 0-1.196.426-2.186 1.128-2.956-.111-.275-.496-1.402.11-2.915 0 0 .921-.288 3.024 1.128a10.193 10.193 0 0 1 2.75-.371c.936 0 1.871.123 2.75.371 2.104-1.43 3.025-1.128 3.025-1.128.605 1.513.221 2.64.111 2.915.701.77 1.127 1.747 1.127 2.956 0 4.222-2.571 5.157-5.019 5.432.399.344.743 1.004.743 2.035 0 1.471-.014 2.654-.014 3.025 0 .289.206.632.756.522C19.851 20.979 23 16.854 23 12c0-6.077-4.922-11-11-11Z" />
          </svg>
        </a>

        <Popover
          placement="bottom-end"
          trigger={(isOpen) => (
            <button
              type="button"
              className={`home-header__icon-btn ${isOpen ? "is-active" : ""}`}
              aria-label="版权声明与鸣谢"
              aria-expanded={isOpen}
              aria-haspopup="dialog"
            >
              <span className="sr-only">版权声明与鸣谢</span>
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
            </button>
          )}
        >
          <div
            className="home-disclaimer"
            role="dialog"
            aria-label="版权声明与鸣谢"
          >
            <section className="home-disclaimer__section">
              <h3 className="home-disclaimer__title">版权与协议声明</h3>
              <p className="home-disclaimer__text">
                本站为非官方、非营利性的历史视觉归档与技术还原项目，与哔哩哔哩官方无隶属关系。
              </p>
              <p className="home-disclaimer__text">
                项目工程代码采用{" "}
                <a
                  href="https://github.com/b23-org/bilibili-banner/blob/main/LICENSE"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="home-disclaimer__link"
                >
                  MIT License
                </a>{" "}
                开源；站内收录的图片、视频及原始横幅设计版权均归{" "}
                <a
                  href="https://www.bilibili.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="home-disclaimer__link"
                >
                  Bilibili
                </a>{" "}
                所有。
              </p>
            </section>

            <div className="home-disclaimer__divider" />

            <section className="home-disclaimer__section">
              <h3 className="home-disclaimer__title">特别鸣谢</h3>
              <ul className="home-disclaimer__list">
                <li>
                  感谢{" "}
                  <a
                    href="https://www.bilibili.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="home-disclaimer__link"
                  >
                    Bilibili
                  </a>{" "}
                  设计师与工程师团队创作的历年精美顶栏作品。
                </li>
                <li>
                  感谢{" "}
                  <a
                    href="https://web.archive.org/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="home-disclaimer__link"
                  >
                    Wayback Machine
                  </a>{" "}
                  留存的历史网页快照，使早期顶栏考据与还原成为可能。
                </li>
              </ul>
            </section>
          </div>
        </Popover>
      </nav>
    </header>
  );
}
