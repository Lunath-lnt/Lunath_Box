// 自 MusicPage.tsx 拆出：动画变体、通用样式工具与播放器常量
import { lazy } from "react";
import type { PlaybackQuality } from "@/types/music";

// three.js 3D 地形场景只有「音域回响」这一种播放器样式用得到。拆成按需加载的独立 chunk，
// 避免整包 three.js 跟着主包在每次启动时被解析编译——主包实测因此瘦身约 700KB。
export const SpectrumScene = lazy(() => import("@/components/SpectrumScene"));
// ═══════════════════════════════════════════════
// 动画变体定义
// ═══════════════════════════════════════════════
export const listContainerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.04, delayChildren: 0.05 },
  },
};

export const listItemVariants = {
  hidden: { opacity: 0, y: 8 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.25, ease: "easeOut" } },
  exit: { opacity: 0, transition: { duration: 0.15 } },
};

export const dropdownVariants = {
  hidden: { opacity: 0, y: -8, scale: 0.98 },
  visible: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.2, ease: "easeOut" } },
  exit: { opacity: 0, y: -4, scale: 0.98, transition: { duration: 0.12, ease: "easeIn" } },
};

export const tabContentVariants = {
  hidden: { opacity: 0, x: 12 },
  visible: { opacity: 1, x: 0, transition: { duration: 0.2, ease: "easeOut" } },
  exit: { opacity: 0, x: -8, transition: { duration: 0.12, ease: "easeIn" } },
};

// 六个样式的预览图列表（用于点击切换而非单击循环；图片存放在 public/style-previews/）
export const STYLE_PREVIEWS: ReadonlyArray<{
  key: "glass" | "modern" | "immersive" | "spectrum" | "vinyl" | "cover";
  src: string;
  label: string;
}> = [
  { key: "cover",     src: "/style-previews/cover.webp",     label: "封面渐染" },
  { key: "vinyl",     src: "/style-previews/vinyl.webp",     label: "透明彩胶" },
  { key: "immersive", src: "/style-previews/immersive.webp", label: "沉浸" },
  { key: "spectrum",  src: "/style-previews/spectrum.webp",  label: "音域回响" },
  { key: "modern",    src: "/style-previews/modern.webp",    label: "现代" },
  { key: "glass",     src: "/style-previews/glass.webp",     label: "通透" },
];

export const scrollbarSx = (color: string) => ({
  scrollbarGutter: "stable",
  "&::-webkit-scrollbar": { width: "4px" },
  "&::-webkit-scrollbar-thumb": { background: color, borderRadius: "2px" },
  "&::-webkit-scrollbar-track": { background: "transparent" },
});

// 原生 range slider 样式：用 CSS 变量传递颜色，伪元素控制轨道和滑块外观
export const rangeSliderSx = {
  "&": {
    appearance: "none",
    WebkitAppearance: "none",
    height: "6px",
    borderRadius: "3px",
    outline: "none",
    cursor: "pointer",
  },
  "&::-webkit-slider-runnable-track": {
    height: "6px",
    borderRadius: "3px",
  },
  "&::-webkit-slider-thumb": {
    WebkitAppearance: "none",
    width: "12px",
    height: "12px",
    borderRadius: "50%",
    marginTop: "-3px",
    border: "none",
  },
  "&::-moz-range-track": {
    height: "6px",
    borderRadius: "3px",
  },
  "&::-moz-range-thumb": {
    width: "12px",
    height: "12px",
    borderRadius: "50%",
    border: "none",
  },
};

/**
 * 生成滑块进度背景的 inline style。
 * 必须用 style 而非 sx 传递动态 background，否则 Emotion 会为
 * 每个唯一百分比值生成一条新 CSS 规则，播放越久 <style> 标签越大，
 * 浏览器样式重计算越慢 —— 这是"播放越久越卡"的根因。
 */
export function sliderBgStyle(activeColor: string, pct: number, trackBg: string) {
  return {
    background: `linear-gradient(to right, ${activeColor} 0%, ${activeColor} ${pct}%, ${trackBg} ${pct}%, ${trackBg} 100%)`,
  };
}
// ═══════════════════════════════════════════════
// 音质选项配置
// ═══════════════════════════════════════════════
export const QUALITY_OPTIONS: { value: PlaybackQuality; label: string; desc: string; svip: boolean }[] = [
  { value: "jymaster", label: "超清母带", desc: "SVIP 专属", svip: true },
  { value: "hires",    label: "高清臻音", desc: "1999k", svip: false },
  { value: "lossless", label: "无损",     desc: "1411k", svip: false },
  { value: "exhigh",   label: "极高",     desc: "999k", svip: false },
  { value: "standard", label: "标准",     desc: "128k", svip: false },
];

export const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];
export const SLEEP_OPTIONS = [15, 30, 45, 60, 90];

export function formatSleepLeft(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
