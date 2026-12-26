"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { store } from "@/lib/store";

export type UiStyle = "aurora" | "classic" | "dock" | "console" | "mosaic" | "paper" | "glass" | "prism" | "nova";

export interface UiStyleMeta {
  id: UiStyle;
  name: string;
  desc: string;
  /** 设置页预览卡片的配色示意 */
  swatch: [string, string, string];
  /**
   * 可选的多语言 key。留空时设置页直接渲染上面的 name / desc 字面量，
   * 全部 9 套风格均提供 nameKey/descKey，设置页与 toast 统一走语言包。
   */
  nameKey?: string;
  descKey?: string;
}

export const UI_STYLES: UiStyleMeta[] = [
  {
    id: "aurora",
    name: "极光指挥舱",
    desc: "全新旗舰布局：流线侧轨、实时系统健康评分、智能建议与全宽指挥舱",
    swatch: ["#18C98F", "#0B1220", "#F2F7FF"],
    nameKey: "auroraShell.name",
    descKey: "auroraShell.desc",
  },
  {
    id: "classic",
    name: "经典侧栏",
    desc: "现有布局：左侧悬浮图标栏 + 顶部标题栏",
    swatch: ["#3B82F6", "#E5E7EB", "#FFFFFF"],
    nameKey: "uiStyle.classic.name",
    descKey: "uiStyle.classic.desc",
  },
  {
    id: "dock",
    name: "悬浮坞",
    desc: "底部胶囊工具坞，内容全宽铺开，把宽度让给页面",
    swatch: ["#8B5CF6", "#111827", "#F9FAFB"],
    nameKey: "uiStyle.dock.name",
    descKey: "uiStyle.dock.desc",
  },
  {
    id: "console",
    name: "任务控制台",
    desc: "左侧分组导航 + 等宽字体 + 底部状态栏，像一台调参台",
    swatch: ["#22D3EE", "#0F172A", "#1E293B"],
    nameKey: "uiStyle.console.name",
    descKey: "uiStyle.console.desc",
  },
  {
    id: "mosaic",
    name: "磁贴墙",
    desc: "顶部分段导航，主页改成大磁贴墙，搜索优先",
    swatch: ["#F59E0B", "#FEF3C7", "#1F2937"],
    nameKey: "uiStyle.mosaic.name",
    descKey: "uiStyle.mosaic.desc",
  },
  {
    id: "paper",
    name: "素纸",
    desc: "极窄文字导航、大留白、无玻璃拟态，只留排版",
    swatch: ["#0F766E", "#FAFAF9", "#A8A29E"],
    nameKey: "uiStyle.paper.name",
    descKey: "uiStyle.paper.desc",
  },
  {
    id: "glass",
    name: "次元玻璃",
    desc: "竖排图标胶囊侧栏 + 全站壁纸透出 + 卡片统一毛玻璃",
    swatch: ["#F375B5", "#DBEAFE", "#FFFFFF"],
    nameKey: "uiStyle.glass.name",
    descKey: "uiStyle.glass.desc",
  },
  {
    id: "prism",
    name: "棱镜晶体",
    desc: "斜切棱柱导航 + 菱形导航节点，晶体切面质感",
    swatch: ["#22D3EE", "#C4B5FD", "#F0FDFA"],
    nameKey: "uiStyle.prism.name",
    descKey: "uiStyle.prism.desc",
  },
  {
    // 第 8 套：极简控制台。与前七套最本质的差别不在配色而在结构——
    // 没有常驻左侧栏、没有独立标题栏，顶部 44px 命令条 + 横向主导航，
    // 内容全宽、大留白、实色卡片。
    id: "nova",
    name: "极简控制台",
    desc: "顶部命令条 + 横向主导航，内容全宽、大留白、实色卡片",
    swatch: ["#111827", "#FFFFFF", "#E5E7EB"],
    nameKey: "nova.styleName",
    descKey: "nova.styleDesc",
  },
];

/**
 * 新装默认风格。
 *
 * 只在"用户从没挑过"时生效：已显式选过风格的老用户，settings.json 里存着自己的值，
 * 升级后仍是他原来那套；这里改默认值不会影响他。
 */
export const DEFAULT_UI_STYLE: UiStyle = "aurora";

const STYLE_KEY = "lunathbox_ui_style";

/**
 * 一次性把"其实从没主动挑过风格"的老用户带到新默认。
 *
 * 老版本的默认值是 classic，而且挂载后会自动把它写进 settings.json，
 * 所以磁盘上躺着 classic 的人里绝大多数并不是主动选的。
 * 这里只在首次进入本版本时改一次，之后用户在设置里怎么挑都不再被覆盖。
 */
const STYLE_MIGRATED_KEY = "lunathbox_ui_style_migrated_glass";
let needsMigrationCache: boolean | null = null;

function needsMigration(): boolean {
  if (needsMigrationCache === null) {
    let flag: string | null = null;
    try {
      flag = localStorage.getItem(STYLE_MIGRATED_KEY);
    } catch {
      flag = null;
    }
    needsMigrationCache = flag !== "1";
  }
  return needsMigrationCache;
}

function applyStyleMigration(stored: UiStyle | null): UiStyle {
  if (!needsMigration()) return stored ?? DEFAULT_UI_STYLE;
  try {
    localStorage.setItem(STYLE_MIGRATED_KEY, "1");
  } catch {
    // localStorage 不可用时下次启动再迁一次，不影响功能
  }
  // 没存过、或存的正是旧默认 → 用新默认；用户明确选过其它风格的保持不动
  return !stored || stored === "classic" ? DEFAULT_UI_STYLE : stored;
}

function isUiStyle(v: unknown): v is UiStyle {
  return typeof v === "string" && UI_STYLES.some((s) => s.id === v);
}

function readStyle(): UiStyle {
  const raw = localStorage.getItem(STYLE_KEY);
  const parsed = isUiStyle(raw) ? raw : null;
  return parsed && !needsMigration() ? parsed : applyStyleMigration(parsed);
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
        if (isUiStyle(saved)) setStyleState(applyStyleMigration(saved));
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
