import { useEffect, useState } from "react";
/**
 * Aurora 指挥舱专属设置：布局密度与分区显隐。
 * 独立 localStorage key，纯解析/归一化函数可脱离 React 单测。
 */

export type AuroraDensity = "comfortable" | "compact";

export interface AuroraSections {
  /** 顶部横幅（问候 + 在线状态） */
  hero: boolean;
  /** 系统监控指标块（CPU/GPU/内存/磁盘） */
  metrics: boolean;
  /** 健康度与建议面板 */
  health: boolean;
  /** 快捷工具入口 */
  quickActions: boolean;
}

export const AURORA_DENSITY_KEY = "lunathbox_aurora_density";
export const AURORA_SECTIONS_KEY = "lunathbox_aurora_sections";

export const DEFAULT_AURORA_SECTIONS: AuroraSections = {
  hero: true,
  metrics: true,
  health: true,
  quickActions: true,
};

export function normalizeDensity(value: unknown): AuroraDensity {
  return value === "compact" ? "compact" : "comfortable";
}

function toBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** 合并原始 JSON 与默认值，缺字段/类型异常时回退默认。 */
export function parseAuroraSections(raw: unknown): AuroraSections {
  const source = typeof raw === "object" && raw !== null ? (raw as Partial<AuroraSections>) : {};
  return {
    hero: toBoolean(source.hero, DEFAULT_AURORA_SECTIONS.hero),
    metrics: toBoolean(source.metrics, DEFAULT_AURORA_SECTIONS.metrics),
    health: toBoolean(source.health, DEFAULT_AURORA_SECTIONS.health),
    quickActions: toBoolean(source.quickActions, DEFAULT_AURORA_SECTIONS.quickActions),
  };
}

function readJson(key: string): unknown {
  try {
    const text = localStorage.getItem(key);
    return text == null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 隐私模式写不了时不影响当前页面 */
  }
}

export function readAuroraDensity(): AuroraDensity {
  try {
    return normalizeDensity(localStorage.getItem(AURORA_DENSITY_KEY));
  } catch {
    return "comfortable";
  }
}

export function writeAuroraDensity(value: unknown): AuroraDensity {
  const safe = normalizeDensity(value);
  try {
    localStorage.setItem(AURORA_DENSITY_KEY, safe);
  } catch {
    /* 隐私模式写不了时不影响当前页面 */
  }
  notifyAuroraSettingsChanged();
  return safe;
}

export function readAuroraSections(): AuroraSections {
  return parseAuroraSections(readJson(AURORA_SECTIONS_KEY));
}

export function writeAuroraSections(partial: Partial<AuroraSections>): AuroraSections {
  const next = parseAuroraSections({ ...readAuroraSections(), ...partial });
  writeJson(AURORA_SECTIONS_KEY, next);
  notifyAuroraSettingsChanged();
  return next;
}

export const AURORA_SETTINGS_EVENT = "aurora-settings-changed";

function notifyAuroraSettingsChanged(): void {
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new Event(AURORA_SETTINGS_EVENT));
    }
  } catch {
    /* SSR / 测试桩无完整 window 时忽略 */
  }
}

/** 响应式读取 Aurora 密度与分区显隐：设置页切换后立即触发首页重渲染。 */
export function useAuroraPreferences(): { density: AuroraDensity; sections: AuroraSections } {
  const [prefs, setPrefs] = useState(() => ({ density: readAuroraDensity(), sections: readAuroraSections() }));
  useEffect(() => {
    const sync = () => setPrefs({ density: readAuroraDensity(), sections: readAuroraSections() });
    window.addEventListener(AURORA_SETTINGS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(AURORA_SETTINGS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return prefs;
}