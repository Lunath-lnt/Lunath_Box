"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { store } from "@/lib/store";

export type UiStyle = "classic" | "dock" | "console" | "mosaic" | "paper";

export interface UiStyleMeta {
  id: UiStyle;
  name: string;
  desc: string;
  /** 设置页预览卡片的配色示意 */
  swatch: [string, string, string];
}

export const UI_STYLES: UiStyleMeta[] = [
  { id: "classic", name: "经典侧栏", desc: "现有布局：左侧悬浮图标栏 + 顶部标题栏", swatch: ["#3B82F6", "#E5E7EB", "#FFFFFF"] },
  { id: "dock", name: "悬浮坞", desc: "底部胶囊工具坞，内容全宽铺开，把宽度让给页面", swatch: ["#8B5CF6", "#111827", "#F9FAFB"] },
  { id: "console", name: "任务控制台", desc: "左侧分组导航 + 等宽字体 + 底部状态栏，像一台调参台", swatch: ["#22D3EE", "#0F172A", "#1E293B"] },
  { id: "mosaic", name: "磁贴墙", desc: "顶部分段导航，主页改成大磁贴墙，搜索优先", swatch: ["#F59E0B", "#FEF3C7", "#1F2937"] },
  { id: "paper", name: "素纸", desc: "极窄文字导航、大留白、无玻璃拟态，只留排版", swatch: ["#0F766E", "#FAFAF9", "#A8A29E"] },
];

export const DEFAULT_UI_STYLE: UiStyle = "classic";

const STYLE_KEY = "lunathbox_ui_style";

function isUiStyle(v: unknown): v is UiStyle {
  return typeof v === "string" && UI_STYLES.some((s) => s.id === v);
}

function readStyle(): UiStyle {
  const raw = localStorage.getItem(STYLE_KEY);
  return isUiStyle(raw) ? raw : DEFAULT_UI_STYLE;
}

function applyStyleAttr(style: UiStyle) {
  document.documentElement.dataset.uiStyle = style;
}

// 模块加载即写属性：React 挂载前的首帧就能拿到正确风格，避免切换时闪一下经典布局
applyStyleAttr(readStyle());

interface UiStyleContextValue {
  style: UiStyle;
  setStyle: (style: UiStyle) => void;
  styles: UiStyleMeta[];
}

const UiStyleContext = createContext<UiStyleContextValue>({
  style: DEFAULT_UI_STYLE,
  setStyle: () => {},
  styles: UI_STYLES,
});

export function useUiStyle() {
  return useContext(UiStyleContext);
}

export function UiStyleProvider({ children }: { children: ReactNode }) {
  const [style, setStyleState] = useState<UiStyle>(readStyle);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const saved = await store.get<string>(STYLE_KEY);
        if (isUiStyle(saved)) setStyleState(saved);
      } catch {
        // store 不可用时沿用 localStorage 的值
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  useEffect(() => {
    applyStyleAttr(style);
  }, [style]);

  useEffect(() => {
    if (!loaded) return;
    localStorage.setItem(STYLE_KEY, style);
    (async () => {
      try {
        await store.set(STYLE_KEY, style);
        await store.save();
      } catch (e) {
        console.error("保存界面风格失败:", e);
      }
    })();
  }, [style, loaded]);

  const setStyle = useCallback((next: UiStyle) => {
    if (!isUiStyle(next)) return;
    setStyleState(next);
    window.dispatchEvent(new CustomEvent("ui-style-changed", { detail: next }));
  }, []);

  const value = useMemo(() => ({ style, setStyle, styles: UI_STYLES }), [style, setStyle]);

  return <UiStyleContext.Provider value={value}>{children}</UiStyleContext.Provider>;
}
