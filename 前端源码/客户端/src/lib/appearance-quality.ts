"use client";

/**
 * 界面质感：动效等级 + 阴影强度。
 *
 * 为什么做成设置项而不是写死：这两样是最"各花入各眼"的东西 ——
 * 有人嫌果冻弹跳晃眼，有人嫌卡片没影子像没贴牢。与其替所有人定一个值，
 * 不如把档位交出去，默认保持现在的观感（standard），一档都不动就是原来的样子。
 *
 * 这里只管"把档位写到 <html> 的属性上"，长什么样全在 index.css，
 * 组件不掺和样式；启动时读一次存档，避免进设置页之前属性是空的。
 */

export type MotionLevel = "off" | "standard" | "rich" | "max";
export type ShadowLevel = "soft" | "standard" | "bold";

export const MOTION_LEVELS: MotionLevel[] = ["off", "standard", "rich", "max"];
export const SHADOW_LEVELS: ShadowLevel[] = ["soft", "standard", "bold"];

export const MOTION_KEY = "lunathbox_motion_level";
export const SHADOW_KEY = "lunathbox_shadow_level";

const isMotion = (v: unknown): v is MotionLevel => MOTION_LEVELS.includes(v as MotionLevel);
const isShadow = (v: unknown): v is ShadowLevel => SHADOW_LEVELS.includes(v as ShadowLevel);

/** 系统级"减少动态效果"：没存过档位时跟着它走，尊重无障碍设置是底线 */
function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function readStored(raw: string | null): string | null {
  return raw && raw !== "null" && raw !== "undefined" ? raw.replace(/^"|"$/g, "") : null;
}

export function defaultMotionLevel(): MotionLevel {
  return prefersReducedMotion() ? "off" : "standard";
}

export function readMotionLevel(): MotionLevel {
  const v = readStored(localStorage.getItem(MOTION_KEY));
  return isMotion(v) ? v : defaultMotionLevel();
}

export function readShadowLevel(): ShadowLevel {
  const v = readStored(localStorage.getItem(SHADOW_KEY));
  return isShadow(v) ? v : "standard";
}

export function applyMotionLevel(level: MotionLevel) {
  document.documentElement.dataset.motion = level;
}

export function applyShadowLevel(level: ShadowLevel) {
  document.documentElement.dataset.shadow = level;
}

/** 首帧前调用：属性先写上，页面才不会先按默认档闪一下再切档 */

/** 供设置页在 store 与 localStorage 之间回退读取（与其余设置项同一套兼容逻辑） */
export function pickSaved<T extends string>(stored: unknown, lsKey: string, valid: T[], fallback: T): T {
  const cand = (stored ?? readStored(localStorage.getItem(lsKey))) as T | null;
  return valid.includes(cand as T) ? (cand as T) : fallback;
}


/* ============================================================
   可调整性扩展（v12.8.5）
   字体大小 / 字体粗细 / 卡片列数同属“外观手感”，沿用同一套 data 属性，
   由 index.css 与 view-grid 读取。默认值严格等于旧版：
   字号 100%、字重 500、每行 4 个、动效 normal。
   ============================================================ */

export type FontSizeLevel = "compact" | "standard" | "large" | "xlarge";
export type FontWeightLevel = "regular" | "standard" | "bold";
export type GridColumns = "3" | "4";

export const FONT_SIZE_LEVELS: FontSizeLevel[] = ["compact", "standard", "large", "xlarge"];
export const FONT_WEIGHT_LEVELS: FontWeightLevel[] = ["regular", "standard", "bold"];
export const GRID_COLUMNS: GridColumns[] = ["3", "4"];

export const FONT_SIZE_KEY = "lunathbox_font_size_level";
export const FONT_WEIGHT_KEY = "lunathbox_font_weight_level";
export const GRID_COLUMNS_KEY = "lunathbox_grid_columns";

const isFontSize = (v: unknown): v is FontSizeLevel => FONT_SIZE_LEVELS.includes(v as FontSizeLevel);
const isFontWeight = (v: unknown): v is FontWeightLevel => FONT_WEIGHT_LEVELS.includes(v as FontWeightLevel);
const isGridColumns = (v: unknown): v is GridColumns => GRID_COLUMNS.includes(v as GridColumns);

export function readFontSizeLevel(): FontSizeLevel {
  const v = readStored(localStorage.getItem(FONT_SIZE_KEY));
  return isFontSize(v) ? v : "standard";
}
export function readFontWeightLevel(): FontWeightLevel {
  const v = readStored(localStorage.getItem(FONT_WEIGHT_KEY));
  return isFontWeight(v) ? v : "standard";
}
export function readGridColumns(): GridColumns {
  const v = readStored(localStorage.getItem(GRID_COLUMNS_KEY));
  return isGridColumns(v) ? v : "4";
}
export function applyFontSizeLevel(level: FontSizeLevel) { document.documentElement.dataset.fontSize = level; }
export function applyFontWeightLevel(level: FontWeightLevel) { document.documentElement.dataset.fontWeight = level; }
export function applyGridColumns(level: GridColumns) { document.documentElement.dataset.gridColumns = level; }

export function initAppearanceQuality() {
  applyMotionLevel(readMotionLevel());
  applyShadowLevel(readShadowLevel());
  applyFontSizeLevel(readFontSizeLevel());
  applyFontWeightLevel(readFontWeightLevel());
  applyGridColumns(readGridColumns());
}
