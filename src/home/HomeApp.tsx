import type { JSX } from "preact";
import { HomeHeader } from "./components/HomeHeader";
import { HomeHero } from "./components/HomeHero";
import { SkewedShowcaseStrip } from "./components/SkewedShowcaseStrip";
import "./HomeApp.css";

/**
 * 首页展示页根组件 (/)
 * - 底层单张预合成 -12° 海报墙背景图 + 清爽浅雾遮罩（对齐详情页 B 站亮色令牌）
 * - 顶栏：品牌标识、外链与版权/鸣谢弹窗
 * - 中部：网站介绍与唯一主入口按钮 (/archive)
 * - 底部：6 / 8 / 10 宽屏自适应斜切精选画廊与悬浮简介窗
 */
export function HomeApp(): JSX.Element {
  return (
    <div className="home-stage">
      <div className="home-stage__poster-wall" aria-hidden="true" />
      <div className="home-stage__scrim" aria-hidden="true" />
      <div className="home-stage__taper" aria-hidden="true" />

      <HomeHeader />
      <HomeHero />
      <SkewedShowcaseStrip />
    </div>
  );
}

export default HomeApp;
