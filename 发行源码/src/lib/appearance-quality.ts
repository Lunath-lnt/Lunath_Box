"use client";

import { useEffect, useState } from "react";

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

/* ============================================================
   字号联动（v13.2.0）
   部分图标 / 固定 px 元素不随根字号缩放，导致「外观-字号」放大后
   出现图标不变、底板变大的错位。这里提供根字号（px）的响应式读取，
   让这些元素按比例换算，保持整体协调。
   ============================================================ */

function readRootFontSizePx(): number {
  try {
    const v = getComputedStyle(document.documentElement).fontSize;
    const n = parseFloat(v);
    return Number.isFinite(n) && n > 0 ? n : 16;
  } catch {
    return 16;
  }
}

/** 响应式读取 <html> 当前字号（px）；data-font-size 变化或窗口缩放时自动刷新。 */
export function useRootFontSizePx(): number {
  const [px, setPx] = useState(() => readRootFontSizePx());
  useEffect(() => {
    const root = document.documentElement;
    const update = () => setPx(readRootFontSizePx());
    let observer: MutationObserver | null = null;
    update();
    if (typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(update);
      observer.observe(root, { attributes: true, attributeFilter: ["data-font-size"] });
    }
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);
  return px;
}

export function initAppearanceQuality() {
  applyMotionLevel(readMotionLevel());
  applyShadowLevel(readShadowLevel());
  applyFontSizeLevel(readFontSizeLevel());
  applyFontWeightLevel(readFontWeightLevel());
  applyGridColumns(readGridColumns());

  // 性能自适应：按硬件初判先压一档，再挂上运行时观察。
  // 关掉开关或有"用户手工锁"时 applyMotionAutoNow 内部会直接返回 null，不动任何档位。
  applyMotionAutoNow();
}

/* ============================================================
   性能自适应动效（v13.0.0）
   设备跑不动时自动降一档动效，而不是让用户自己去翻设置页。
   规则（单向降档，最多两级）：
   - 初判 —— navigator.hardwareConcurrency / deviceMemory 偏低时起点先降 1~2 档；
   - 运行时 —— 统计 rAF 间隔，每 5s 判定一次，连续 3 次平均帧间隔 >32ms 再降一档；
   - 用户手动改过动效档位就永久锁死自动降档（motion-auto-locked），
     关掉「性能自适应」开关则完全不介入。
   ============================================================ */

export const MOTION_AUTO_ENABLED_KEY = "lunathbox_motion_auto_enabled";
export const MOTION_AUTO_LOCKED_KEY = "lunathbox_motion_auto_locked";

/** 平均帧间隔超过该值（约 31 FPS）才算"这台机器跑不动" */
export const AUTO_SLOW_FRAME_MS = 32;
/** 判定周期（同时也是连续计数的采样周期） */
export const AUTO_EVAL_INTERVAL_MS = 5000;
/** 连续多少次判定不达标才降一档：5s × 3 = 15s，躲开一次性卡顿（GC / 弹窗 / 首次渲染） */
export const AUTO_SLOW_STREAK = 3;
/** 最多自动降两级，再低就该由用户自己选了 */
export const AUTO_MAX_DROPS = 2;

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const raw = readStored(localStorage.getItem(key));
    if (raw === null) return fallback;
    return raw === "true" || raw === "1";
  } catch {
    return fallback;
  }
}

/** 「性能自适应」是否开启（默认开） */
export function isMotionAutoEnabled(): boolean {
  return readFlag(MOTION_AUTO_ENABLED_KEY, true);
}

/** 用户是否手动动过动效档位：动过就永久不再自动改 */
export function isMotionAutoLocked(): boolean {
  return readFlag(MOTION_AUTO_LOCKED_KEY, false);
}

/**
 * 硬件初判惩罚档数：0 = 不惩罚。
 * 阈值取"能明显感觉到卡"的量级，宁可漏判也不要把还能跑的机器直接压到最低档。
 */
export function motionAutoPenalty(): 0 | 1 | 2 {
  try {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const cores = nav?.hardwareConcurrency || 0;
    const mem = nav?.deviceMemory || 0; // 单位 GB；Firefox/Safari 不实现，取 0 视为未知
    if ((cores > 0 && cores <= 2) || (mem > 0 && mem <= 2)) return 2;
    if ((cores > 0 && cores <= 4) || (mem > 0 && mem <= 4)) return 1;
    return 0;
  } catch {
    return 0;
  }
}

/** 按硬件初判算出自动档位：在基准档之上单向降档，永不升档 */
export function resolveAutoMotionLevel(base: MotionLevel = readMotionLevel()): MotionLevel {
  const penalty = motionAutoPenalty();
  if (penalty === 0 || base === "off") return base;
  const idx = MOTION_LEVELS.indexOf(base);
  return MOTION_LEVELS[Math.max(0, idx - penalty)];
}

/** 静默切换：切档瞬间禁掉全部过渡/动画，下一帧再放开（见 index.css 的 data-motion-switching） */
function applyMotionLevelQuietly(level: MotionLevel) {
  const root = document.documentElement;
  root.dataset.motionSwitching = "1";
  applyMotionLevel(level);
  // 下一帧移除；没有 rAF 的环境（测试桩）退化成宏任务，语义一样是"下一帧之后"
  const release = () => {
    delete root.dataset.motionSwitching;
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(release);
  else setTimeout(release, 0);
}

let autoWatchCleanup: (() => void) | null = null;
let currentAutoLevel: MotionLevel | null = null;

/** 当前自动档位；null = 自动降档未生效（开关关了或有手工锁）。设置页用它显示"当前自动档位" */
export function getCurrentAutoMotionLevel(): MotionLevel | null {
  return currentAutoLevel;
}

export function stopMotionAutoWatch() {
  autoWatchCleanup?.();
  autoWatchCleanup = null;
  currentAutoLevel = null;
}

/**
 * 让"当前该生效的自动档位"生效并挂上观察，返回生效档位；
 * 开关关掉或存在用户手工锁时返回 null（并清空 currentAutoLevel）。
 * 启动时与设置里重新打开「性能自适应」时都走这一条路径，避免两处判档逻辑走偏。
 */
export function applyMotionAutoNow(): MotionLevel | null {
  if (!isMotionAutoEnabled() || isMotionAutoLocked()) {
    currentAutoLevel = null;
    return null;
  }
  const level = resolveAutoMotionLevel(readMotionLevel());
  currentAutoLevel = level;
  // 静默切换：避免启动/开关瞬间几十个元素一起重算动画
  if (document.documentElement.dataset.motion !== level) applyMotionLevelQuietly(level);
  startMotionAutoWatch();
  return level;
}

/** 用户手动改档位时调用：永久锁掉自动降档并停掉观察（写档由设置页负责） */
export function lockMotionAuto() {
  try {
    localStorage.setItem(MOTION_AUTO_LOCKED_KEY, "true");
  } catch {
    // 隐私模式下写不进 localStorage 就算了，本次会话仍然按锁处理（观察已停）
  }
  stopMotionAutoWatch();
}

/**
 * 启动运行时性能观察（单向降档）。
 * 用 rAF 间隔而不是定时器读时钟：它量的就是"主线程有没有按时出帧"这件事本身。
 */
export function startMotionAutoWatch() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (autoWatchCleanup) return;
  if (!isMotionAutoEnabled() || isMotionAutoLocked()) return;
  if (typeof window.requestAnimationFrame !== "function" || typeof window.setInterval !== "function") return;

  // 起点已含硬件初判：运行时降档在它之上继续叠
  const base = resolveAutoMotionLevel(readMotionLevel());
  // 已经是关闭档就没有“再降一档”的空间，继续跑 rAF 只会白耗主线程。
  if (base === "off") return;

  let drops = 0;
  let slowStreak = 0;
  let frameCount = 0;
  let frameSum = 0;
  let lastFrameAt = performance.now();

  let rafId = requestAnimationFrame(function onFrame(now: number) {
    const gap = now - lastFrameAt;
    lastFrameAt = now;
    if (gap > 0 && gap < 1000) {
      frameSum += gap;
      frameCount++;
    }
    rafId = requestAnimationFrame(onFrame);
  });

  let timer: number | null = null;
  let stopped = false;
  const stopSampling = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(rafId);
    if (timer !== null) window.clearInterval(timer);
    if (autoWatchCleanup === stopSampling) autoWatchCleanup = null;
  };

  timer = window.setInterval(() => {
    // 窗口隐藏/失焦时主线程本来就不出帧，这一轮采样没有意义，直接丢掉
    const idle = document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus());
    if (idle) {
      frameCount = 0;
      frameSum = 0;
      slowStreak = 0;
      lastFrameAt = performance.now();
      return;
    }
    const avg = frameCount > 0 ? frameSum / frameCount : 0;
    frameCount = 0;
    frameSum = 0;
    if (avg <= AUTO_SLOW_FRAME_MS) {
      slowStreak = 0;
      return;
    }
    slowStreak++;
    if (slowStreak < AUTO_SLOW_STREAK || drops >= AUTO_MAX_DROPS) return;
    slowStreak = 0;
    drops++;
    const next = MOTION_LEVELS[Math.max(0, MOTION_LEVELS.indexOf(base) - drops)];
    currentAutoLevel = next;
    if (document.documentElement.dataset.motion !== next) applyMotionLevelQuietly(next);
    if (next === "off" || drops >= AUTO_MAX_DROPS) stopSampling();
  }, AUTO_EVAL_INTERVAL_MS);

  autoWatchCleanup = stopSampling;
}
