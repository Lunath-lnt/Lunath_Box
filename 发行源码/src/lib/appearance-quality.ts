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

export type PerfLoadTier = "high" | "medium" | "low";

export function motionPerfTierFor(level: MotionLevel): PerfLoadTier {
  if (level === "off") return "low";
  if (level === "standard") return "medium";
  return "high";
}

/** 唯一写入口：同步 data-motion（动画档位）与 data-perf-tier（模糊/负载档位），CSS 只读属性不写逻辑 */
export function applyMotionLevel(level: MotionLevel) {
  const ds = document.documentElement.dataset;
  ds.motion = level;
  ds.perfTier = motionPerfTierFor(level);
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

  // 性能自适应（自 v13.0.0 内置的唯一控制器）：硬件初判 + 运行时升降档与模糊负载联动。
  applyMotionAutoNow();
}

/* ============================================================
   性能自适应动效与负载（v13.0.0 引入，14.3.2 强化）
   全局只有这一套控制器、设置页只有这一个「性能自适应适配」开关：
   - 硬件初判起点 + rAF 2s 滑动窗口（刷新周期自适配 60Hz/120Hz，jank 占比辅助判据）；
   - 连续 2 个慢窗口降一档（严重卡顿单窗口直接降），不再永久停在最低档：
     连续 3 个良好窗口且距上次调档 ≥25s 冷却时自动回升一档（最高不超过用户基准档）；
   - 切后台/窗口失焦暂停采样并清空缓存，切回后第一帧不计入（防后台恢复尖刺误判）；
   - 尊重 prefers-reduced-motion：直接 off 且不自动升档；
   - 手动改档位 -> locked=true 暂停自适应，UI 明确显示「已因手动选择档位而暂停」，
     提供「恢复自适应」一键解除锁定立即生效（绝不显示开着却在后台不干活）。
   ============================================================ */

export const MOTION_AUTO_ENABLED_KEY = "lunathbox_motion_auto_enabled";
export const MOTION_AUTO_LOCKED_KEY = "lunathbox_motion_auto_locked";

export type AutoPerfReason =
  | "sampling"
  | "stable"
  | "slow"
  | "severe"
  | "recovering"
  | "manual_paused"
  | "disabled"
  | "reduced_motion";

export interface FrameWindowStats {
  sampleCount: number;
  avgFrameMs: number;
  fps: number;
  jankRatio: number;
  longFrameCount: number;
  refreshMs: number;
}

export interface AutoMotionDecisionInput {
  current: MotionLevel;
  base: MotionLevel;
  stats: FrameWindowStats | null;
  slowStreak: number;
  goodStreak: number;
  lastChangeAt: number;
  now: number;
  reducedMotion: boolean;
  cooldownMs?: number;
}

export interface AutoMotionDecision {
  next: MotionLevel;
  slowStreak: number;
  goodStreak: number;
  reason: AutoPerfReason;
  changed: boolean;
}

export interface MotionAutoSnapshot {
  enabled: boolean;
  locked: boolean;
  level: MotionLevel | null;
  perfTier: PerfLoadTier | null;
  fps: number | null;
  avgFrameMs: number | null;
  reason: AutoPerfReason;
}

/** 单窗口采样周期（2s 窗口足够灵敏，又不会被单帧 GC 尖刺误伤） */
export const AUTO_EVAL_INTERVAL_MS = 2000;
/** 连续慢窗口数达到该值才降一档 */
export const AUTO_SLOW_STREAK = 2;
/** 连续良好窗口数达到该值才允许升档 */
export const AUTO_GOOD_STREAK = 3;
/** 自动调档冷却期：25 秒内不允许再次自动升档（防来回抖动） */
export const AUTO_RECOVER_COOLDOWN_MS = 25000;

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const raw = readStored(localStorage.getItem(key));
    if (raw === null) return fallback;
    return raw === "true" || raw === "1";
  } catch {
    return fallback;
  }
}

/** 「性能自适应」开关是否开启（默认开） */
export function isMotionAutoEnabled(): boolean {
  return readFlag(MOTION_AUTO_ENABLED_KEY, true);
}

/** 用户是否手动动过动效档位：动过则自动控制器暂停（可通过 resumeMotionAuto 恢复） */
export function isMotionAutoLocked(): boolean {
  return readFlag(MOTION_AUTO_LOCKED_KEY, false);
}

/** 硬件初判惩罚档数：0 = 不惩罚 */
export function motionAutoPenalty(): 0 | 1 | 2 {
  try {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const cores = nav?.hardwareConcurrency || 0;
    const mem = nav?.deviceMemory || 0;
    if ((cores > 0 && cores <= 2) || (mem > 0 && mem <= 2)) return 2;
    if ((cores > 0 && cores <= 4) || (mem > 0 && mem <= 4)) return 1;
    return 0;
  } catch {
    return 0;
  }
}

/** 按硬件初判估算起点档位：最低只压到 standard 均衡档（不轻易关光全部动画，off 留给系统减动效或实测严重掉帧） */
export function resolveAutoMotionLevel(base: MotionLevel = readMotionLevel()): MotionLevel {
  const penalty = motionAutoPenalty();
  if (penalty === 0 || base === "off") return base;
  const idx = MOTION_LEVELS.indexOf(base);
  return MOTION_LEVELS[Math.max(1, idx - penalty)];
}

/** 估算刷新周期（毫秒）：用较低分位间隔估算 vsync 周期，抗偶发慢帧拉高均值 */
export function estimateRefreshPeriodMs(intervals: readonly number[]): number {
  const valid = intervals.filter((g) => Number.isFinite(g) && g > 0 && g <= 100).sort((a, b) => a - b);
  if (valid.length < 4) return 16.67;
  const q = valid[Math.floor((valid.length - 1) * 0.2)];
  return Math.min(33.4, Math.max(4, q));
}

/**
 * 帧间隔窗口统计：jank 阈值取 max(25ms, 1.5×刷新周期)。
 * 这样 120Hz 屏即使只有 60fps（16.7ms 间隔）也不会被误判为 jank；60Hz 屏卡顿尖刺 40–80ms 也能被计入。
 */
export function computeWindowStats(intervals: readonly number[], knownRefreshMs?: number): FrameWindowStats | null {
  const valid = intervals.filter((g) => Number.isFinite(g) && g > 0 && g <= 2000);
  if (valid.length === 0) return null;
  // 若已知该显示器刷新周期，采用 min(窗口估算, 已知基准)，防止均匀掉到 33fps(30ms) 时被误当成 30Hz 显示器而不判卡
  const refreshMs = knownRefreshMs ? Math.min(estimateRefreshPeriodMs(valid), knownRefreshMs) : estimateRefreshPeriodMs(valid);
  const jankThreshold = Math.max(25, refreshMs * 1.5);
  let sum = 0;
  let jank = 0;
  let longFrames = 0;
  for (const g of valid) {
    sum += g;
    if (g > jankThreshold) jank++;
    if (g > Math.max(50, refreshMs * 3)) longFrames++;
  }
  const avgFrameMs = sum / valid.length;
  return {
    sampleCount: valid.length,
    avgFrameMs,
    fps: Math.min(240, 1000 / avgFrameMs),
    jankRatio: jank / valid.length,
    longFrameCount: longFrames,
    refreshMs,
  };
}

/** 纯函数：根据当前档位与窗口统计决定下一档（含迟滞、降档、冷却恢复升档与减少动效约束） */
export function evaluateAutoMotionWindow(input: AutoMotionDecisionInput): AutoMotionDecision {
  const { current, base, stats, slowStreak, goodStreak, lastChangeAt, now, reducedMotion } = input;
  const cooldownMs = input.cooldownMs ?? AUTO_RECOVER_COOLDOWN_MS;
  const keep = (reason: AutoPerfReason, s = slowStreak, g = goodStreak): AutoMotionDecision => ({
    next: current, slowStreak: s, goodStreak: g, reason, changed: false,
  });

  if (reducedMotion) {
    return current === "off"
      ? keep("reduced_motion", 0, 0)
      : { next: "off", slowStreak: 0, goodStreak: 0, reason: "reduced_motion", changed: true };
  }
  if (!stats || stats.sampleCount < 20) return keep("sampling", 0, 0);

  const idx = MOTION_LEVELS.indexOf(current);
  const baseIdx = MOTION_LEVELS.indexOf(base);

  // 1) 严重掉帧：avg > 34ms 或 jank > 40%，单窗口直接降一档（最多跨两档）
  if (stats.avgFrameMs > 34 || stats.jankRatio > 0.4) {
    const nextIdx = Math.max(0, idx - 2);
    if (nextIdx < idx) {
      return { next: MOTION_LEVELS[nextIdx], slowStreak: 0, goodStreak: 0, reason: "severe", changed: true };
    }
    return keep("severe", 0, 0);
  }

  // 2) 一般慢窗口：avg > max(25ms, 2.2×刷新周期) 或 jank > 22%；连续 2 窗降一档
  if (stats.avgFrameMs > Math.max(25, stats.refreshMs * 2.2) || stats.jankRatio > 0.22) {
    const s = slowStreak + 1;
    if (s >= AUTO_SLOW_STREAK && idx > 0) {
      return { next: MOTION_LEVELS[idx - 1], slowStreak: 0, goodStreak: 0, reason: "slow", changed: true };
    }
    return keep("slow", s, 0);
  }

  // 3) 良好窗口：avg 接近或快于刷新周期且 jank < 6%；连续 3 窗且冷却期外才升一档（最高升到基准档）
  if (stats.avgFrameMs <= Math.max(17.5, stats.refreshMs * 1.35) && stats.jankRatio < 0.06) {
    const g = goodStreak + 1;
    if (g >= AUTO_GOOD_STREAK && now - lastChangeAt >= cooldownMs && idx < baseIdx) {
      return { next: MOTION_LEVELS[idx + 1], slowStreak: 0, goodStreak: 0, reason: "recovering", changed: true };
    }
    return keep("stable", 0, g);
  }

  // 4) 中间迟滞区间：保持不动，清空连击计数避免不同状态混算
  return keep("stable", 0, 0);
}

let autoWatchCleanup: (() => void) | null = null;
let currentAutoLevel: MotionLevel | null = null;
let lastFps: number | null = null;
let lastAvgMs: number | null = null;
let lastReason: AutoPerfReason = "sampling";
const autoListeners = new Set<(snapshot: MotionAutoSnapshot) => void>();

export function getMotionAutoState(): MotionAutoSnapshot {
  const enabled = isMotionAutoEnabled();
  const locked = isMotionAutoLocked();
  const level = currentAutoLevel;
  return {
    enabled,
    locked,
    level,
    perfTier: level ? motionPerfTierFor(level) : null,
    fps: level !== null ? lastFps : null,
    avgFrameMs: level !== null ? lastAvgMs : null,
    reason: !enabled ? "disabled" : locked ? "manual_paused" : lastReason,
  };
}

export function getCurrentAutoMotionLevel(): MotionLevel | null {
  return currentAutoLevel;
}

function notifyMotionAutoListeners() {
  const snap = getMotionAutoState();
  for (const cb of autoListeners) {
    try { cb(snap); } catch { /* 单个订阅者异常不影响其他订阅 */ }
  }
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("motion-auto-changed", { detail: snap }));
    }
  } catch { /* 测试桩环境忽略 */ }
}

export function subscribeMotionAuto(cb: (snapshot: MotionAutoSnapshot) => void): () => void {
  autoListeners.add(cb);
  return () => { autoListeners.delete(cb); };
}

export function stopMotionAutoWatch() {
  autoWatchCleanup?.();
  autoWatchCleanup = null;
  currentAutoLevel = null;
  lastFps = null;
  lastAvgMs = null;
}

function applyMotionLevelQuietly(level: MotionLevel) {
  const root = document.documentElement;
  root.dataset.motionSwitching = "1";
  applyMotionLevel(level);
  const release = () => { delete root.dataset.motionSwitching; };
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(release);
  else setTimeout(release, 0);
}

export function applyMotionAutoNow(): MotionLevel | null {
  if (!isMotionAutoEnabled()) {
    stopMotionAutoWatch();
    lastReason = "disabled";
    notifyMotionAutoListeners();
    return null;
  }
  if (isMotionAutoLocked()) {
    stopMotionAutoWatch();
    lastReason = "manual_paused";
    notifyMotionAutoListeners();
    return null;
  }
  if (prefersReducedMotion()) {
    currentAutoLevel = "off";
    lastReason = "reduced_motion";
    if (document.documentElement.dataset.motion !== "off") applyMotionLevelQuietly("off");
    startMotionAutoWatch();
    notifyMotionAutoListeners();
    return "off";
  }
  const level = resolveAutoMotionLevel(readMotionLevel());
  currentAutoLevel = level;
  lastReason = "sampling";
  lastFps = null;
  lastAvgMs = null;
  if (document.documentElement.dataset.motion !== level) applyMotionLevelQuietly(level);
  startMotionAutoWatch();
  notifyMotionAutoListeners();
  return level;
}

/** 用户手动改档位时调用：暂停自动降档（写 locked 标记），设置页据此显示「已因手动选择档位而暂停」 */
export function lockMotionAuto() {
  try { localStorage.setItem(MOTION_AUTO_LOCKED_KEY, "true"); } catch { /* ignore */ }
  stopMotionAutoWatch();
  lastReason = "manual_paused";
  notifyMotionAutoListeners();
}

/** 一键恢复自适应：解除手动暂停锁，立即按硬件初判与基准档重新生效并重启观察 */
export function resumeMotionAuto(): MotionLevel | null {
  try {
    localStorage.removeItem(MOTION_AUTO_LOCKED_KEY);
    localStorage.setItem(MOTION_AUTO_ENABLED_KEY, "true");
  } catch { /* ignore */ }
  return applyMotionAutoNow();
}

/**
 * 运行时性能观察（可恢复升档，永不因降到最低档而停观察）。
 * 保留失焦/隐藏暂停采样，并通过 skipNextFrame 忽略切回后的第一帧间隔。
 */
export function startMotionAutoWatch() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (autoWatchCleanup) return;
  if (!isMotionAutoEnabled() || isMotionAutoLocked()) return;
  if (typeof window.requestAnimationFrame !== "function" || typeof window.setInterval !== "function") return;
  // 用户手动基准档为 off 时无需采样去开启动画；系统减动效同理。
  if (prefersReducedMotion() || readMotionLevel() === "off") {
    if (prefersReducedMotion() && document.documentElement.dataset.motion !== "off") applyMotionLevelQuietly("off");
    return;
  }

  let intervals: number[] = [];
  let lastFrameAt: number | null = null;
  let skipNextFrame = true;
  let slowStreak = 0;
  let goodStreak = 0;
  let lastChangeAt = performance.now() - AUTO_RECOVER_COOLDOWN_MS;
  let knownRefreshMs = 16.67;

  const resetBuffer = () => {
    intervals = [];
    lastFrameAt = null;
    skipNextFrame = true;
  };
  const onVisibility = () => { if (document.hidden) resetBuffer(); };
  if (typeof document.addEventListener === "function") document.addEventListener("visibilitychange", onVisibility);
  if (typeof window.addEventListener === "function") {
    window.addEventListener("blur", resetBuffer);
    window.addEventListener("focus", resetBuffer);
  }

  const raf = (cb: (now: number) => void) => window.requestAnimationFrame(cb);
  const cancelRaf = (id: number) => {
    if (typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(id);
  };
  let rafId = raf(function onFrame(now: number) {
    const hidden = !!document.hidden;
    if (hidden) {
      resetBuffer();
    } else if (skipNextFrame) {
      skipNextFrame = false;
    } else if (lastFrameAt !== null) {
      const gap = now - lastFrameAt;
      if (gap > 0 && gap <= 2000) {
        intervals.push(gap);
        if (intervals.length > 600) intervals.splice(0, intervals.length - 600);
      }
    }
    lastFrameAt = now;
    rafId = raf(onFrame);
  });

  const timer = window.setInterval(() => {
    const idle = document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus());
    if (idle) {
      resetBuffer();
      slowStreak = 0;
      goodStreak = 0;
      return;
    }
    const now = performance.now();
    const stats = computeWindowStats(intervals, knownRefreshMs);
    if (stats && stats.sampleCount >= 20 && stats.avgFrameMs <= Math.max(17.5, stats.refreshMs * 1.35)) {
      knownRefreshMs = Math.min(knownRefreshMs, stats.refreshMs);
    }
    intervals = [];
    skipNextFrame = true; // 窗口边界后的下一帧不算间隔，避免统计跨窗拼接误差
    lastFps = stats && stats.sampleCount >= 20 ? stats.fps : null;
    lastAvgMs = stats && stats.sampleCount >= 20 ? stats.avgFrameMs : null;

    const prev: MotionLevel = currentAutoLevel ?? resolveAutoMotionLevel(readMotionLevel());
    const decision = evaluateAutoMotionWindow({
      current: prev,
      base: readMotionLevel(),
      stats,
      slowStreak,
      goodStreak,
      lastChangeAt,
      now,
      reducedMotion: prefersReducedMotion(),
    });
    slowStreak = decision.slowStreak;
    goodStreak = decision.goodStreak;
    lastReason = decision.reason;
    if (decision.changed) {
      lastChangeAt = now;
      currentAutoLevel = decision.next;
      if (document.documentElement.dataset.motion !== decision.next) applyMotionLevelQuietly(decision.next);
    } else {
      currentAutoLevel = prev;
    }
    // 注意：绝不因到达 off 或降档次数上限而 stopSampling，保留低频 rAF 巡检以便机器空闲后自动恢复。
    notifyMotionAutoListeners();
  }, AUTO_EVAL_INTERVAL_MS);

  const stopSampling = () => {
    cancelRaf(rafId);
    window.clearInterval(timer);
    if (typeof document.removeEventListener === "function") document.removeEventListener("visibilitychange", onVisibility);
    if (typeof window.removeEventListener === "function") {
      window.removeEventListener("blur", resetBuffer);
      window.removeEventListener("focus", resetBuffer);
    }
    if (autoWatchCleanup === stopSampling) autoWatchCleanup = null;
  };

  autoWatchCleanup = stopSampling;
}