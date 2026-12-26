"use client";

import { createContext, useContext, useState, ReactNode, useEffect, useRef, useCallback, useMemo } from "react";
import { useColorMode } from "@chakra-ui/react";
import { store } from "@/lib/store";
import { asset } from "@/lib/asset-path";
import {
  backgroundRotationIntervalMs,
  shouldRunPresetCarousel,
  startBackgroundRotation,
} from "@/lib/background-rotation";
import { resolveEffectiveSurfaceGlass } from "@/lib/aurora-surface";
import {
  clampBgBrightness,
  clampBgSaturation,
  clampBgTopFade,
} from "@/lib/background-settings";
import { useAppStartupCore } from "@/contexts/app-startup-context";

type BackgroundMode = "none" | "preset" | "image" | "dynamic" | "mr";

interface PresetBackground {
  id: number;
  name: string;
  path: string;
}

// 走 asset()：桌面端解析成 /backgrounds/...，官网演示站解析成 /demo/backgrounds/...，
// 否则演示站的预设壁纸会 404（"演示站没背景"的老问题）
const PRESET_BACKGROUNDS: PresetBackground[] = [
  { id: 1, name: "预设1", path: asset("/backgrounds/preset1.webp") },
  { id: 2, name: "预设2", path: asset("/backgrounds/preset2.webp") },
  { id: 3, name: "预设3", path: asset("/backgrounds/preset3.webp") },
  { id: 4, name: "预设4", path: asset("/backgrounds/preset4.webp") },
];

type LiquidGlassMode = "normal" | "real";

type MrColorMode = "theme" | "custom";

type IslandRadiusMode = "follow" | "compact" | "rounded" | "pill";
type IslandSurfaceMode = "glass" | "solid";

interface BackgroundContextType {
  backgroundMode: BackgroundMode;
  /** 用户是否在设置里主动选过背景。首启自动写入的默认值不算，
      这样管理端下发的全站壁纸才能盖住默认渐变，而不是盖住用户自己的选择。 */
  backgroundModeUserChosen: boolean;
  customBgImages: string[];
  activeBgIndex: number;
  dynamicBgVideo: string | null;
  liquidGlassEnabled: boolean;
  liquidGlassBlur: number;
  liquidGlassMode: LiquidGlassMode;
  islandLiquidGlassEnabled: boolean;
  /** 设置页展示与编辑使用的原始用户值；Aurora 下实际界面仍强制使用固定玻璃质感。 */
  configuredLiquidGlassEnabled: boolean;
  configuredLiquidGlassBlur: number;
  configuredLiquidGlassMode: LiquidGlassMode;
  configuredIslandLiquidGlassEnabled: boolean;
  configuredTransparentTexture: boolean;
  backgroundBlur: number;
  activePresetIndex: number;
  presetBackgrounds: PresetBackground[];
  carouselEnabled: boolean;
  /** 预设壁纸轮播的切换间隔（秒），用户可调 */
  carouselIntervalSec: number;
  jellyBounceEnabled: boolean;
  mrColorMode: MrColorMode;
  mrCustomColor: string;
  /** 透明质感：卡片底衬多实（与"液态玻璃=有没有磨砂"是两件事），默认开 */
  transparentTexture: boolean;
  /** 背景亮度（50–150%，默认 100） */
  bgBrightness: number;
  /** 背景饱和度（0–200%，默认 100） */
  bgSaturation: number;
  /** 顶部渐隐强度（0–100，默认 50） */
  bgTopFadeStrength: number;
  /** 灵动岛圆角风格：跟随全局 / 紧凑 8px / 圆润 18px / 胶囊 */
  islandRadiusMode: "follow" | "compact" | "rounded" | "pill";
  /** 灵动岛卡片渲染：毛玻璃 / 实色 */
  islandSurface: "glass" | "solid";
  setBackgroundMode: (mode: BackgroundMode) => void;
  setCustomBgImages: (images: string[]) => void;
  addCustomBgImage: (image: string) => boolean;
  removeCustomBgImage: (index: number) => void;
  setActiveBgIndex: (index: number) => void;
  setDynamicBgVideo: (video: string | null) => void;
  setLiquidGlassEnabled: (enabled: boolean) => void;
  setLiquidGlassBlur: (blur: number) => void;
  setLiquidGlassMode: (mode: LiquidGlassMode) => void;
  setIslandLiquidGlassEnabled: (enabled: boolean) => void;
  setBackgroundBlur: (blur: number) => void;
  setActivePresetIndex: (index: number) => void;
  setCarouselEnabled: (enabled: boolean) => void;
  setCarouselIntervalSec: (sec: number) => void;
  setJellyBounceEnabled: (enabled: boolean) => void;
  setMrColorMode: (mode: MrColorMode) => void;
  setMrCustomColor: (color: string) => void;
  setTransparentTexture: (enabled: boolean) => void;
  setBgBrightness: (value: number) => void;
  setBgSaturation: (value: number) => void;
  setBgTopFadeStrength: (value: number) => void;
  setIslandRadiusMode: (mode: IslandRadiusMode) => void;
  setIslandSurface: (mode: IslandSurfaceMode) => void;
  /** 立即把待写配置落盘（页面隐藏/卸载前调用，避免防抖窗口内丢值） */
  flushNow: () => void;
}

const BackgroundContext = createContext<BackgroundContextType>({
  backgroundMode: "none",
  backgroundModeUserChosen: false,
  customBgImages: [],
  activeBgIndex: 0,
  dynamicBgVideo: null,
  liquidGlassEnabled: false,
  liquidGlassBlur: 1,
  liquidGlassMode: "normal",
  islandLiquidGlassEnabled: false,
  configuredLiquidGlassEnabled: false,
  configuredLiquidGlassBlur: 1,
  configuredLiquidGlassMode: "normal",
  configuredIslandLiquidGlassEnabled: false,
  configuredTransparentTexture: true,
  backgroundBlur: 0,
  activePresetIndex: 0,
  presetBackgrounds: PRESET_BACKGROUNDS,
  carouselEnabled: false,
  carouselIntervalSec: 10,
  jellyBounceEnabled: false,
  mrColorMode: "theme",
  mrCustomColor: "#FF214F",
  transparentTexture: true,
  bgBrightness: 100,
  bgSaturation: 100,
  bgTopFadeStrength: 50,
  islandRadiusMode: "follow",
  islandSurface: "glass",
  setBackgroundMode: () => {},
  setCustomBgImages: () => {},
  addCustomBgImage: () => false,
  removeCustomBgImage: () => {},
  setActiveBgIndex: () => {},
  setDynamicBgVideo: () => {},
  setLiquidGlassEnabled: () => {},
  setLiquidGlassBlur: () => {},
  setLiquidGlassMode: () => {},
  setIslandLiquidGlassEnabled: () => {},
  setBackgroundBlur: () => {},
  setActivePresetIndex: () => {},
  setCarouselEnabled: () => {},
  setCarouselIntervalSec: () => {},
  setJellyBounceEnabled: () => {},
  setMrColorMode: () => {},
  setMrCustomColor: () => {},
  setTransparentTexture: () => {},
  setBgBrightness: () => {},
  setBgSaturation: () => {},
  setBgTopFadeStrength: () => {},
  setIslandRadiusMode: () => {},
  setIslandSurface: () => {},
  flushNow: () => {},
});

export function useBackground() {
  return useContext(BackgroundContext);
}


export const MAX_BG_IMAGES = 4;
/** 添加自定义背景图纯状态迁移：前 4 张成功返回 added=true，第 5 张起拒绝且原数组不变。 */
export function tryAppendCustomBgImage(prev: string[], image: string, max = MAX_BG_IMAGES): { next: string[]; added: boolean } {
  if (prev.length >= max) return { next: prev, added: false };
  return { next: [...prev, image], added: true };
}

function readUiStyle(): string {
  try {
    return document.documentElement.dataset.uiStyle || "glass";
  } catch {
    return "glass";
  }
}

export function BackgroundProvider({ children }: { children: ReactNode }) {
  const { siteConfig } = useAppStartupCore();
  const [backgroundMode, setBackgroundMode] = useState<BackgroundMode>("none");
  const [backgroundModeUserChosen, setModeUserChosen] = useState(false);
  const [customBgImages, setCustomBgImages] = useState<string[]>([]);
  const [activeBgIndex, setActiveBgIndex] = useState(0);
  const [dynamicBgVideo, setDynamicBgVideo] = useState<string | null>(null);
  const [liquidGlassEnabled, setLiquidGlassEnabled] = useState(false);
  const [liquidGlassBlur, setLiquidGlassBlur] = useState(1);
  const [liquidGlassMode, setLiquidGlassMode] = useState<LiquidGlassMode>("normal");
  const [islandLiquidGlassEnabled, setIslandLiquidGlassEnabled] = useState(false);
  const [backgroundBlur, setBackgroundBlur] = useState(0);
  const [activePresetIndex, setActivePresetIndex] = useState(0);
  const [carouselEnabled, setCarouselEnabled] = useState(false);
  // 预设壁纸轮播间隔（秒），默认 10 秒；用户可在外观设置里调整
  const [carouselIntervalSec, setCarouselIntervalSec] = useState(10);
  const [jellyBounceEnabled, setJellyBounceEnabled] = useState(false);
  const [mrColorMode, setMrColorModeState] = useState<MrColorMode>("theme");
  const [mrCustomColor, setMrCustomColorState] = useState<string>("#FF214F");
  // 默认开（与"液态玻璃"那套一致：开关状态存 store，首屏按默认值渲染）
  const [transparentTexture, setTransparentTextureState] = useState(true);
  const [bgBrightness, setBgBrightnessState] = useState(100);
  const [bgSaturation, setBgSaturationState] = useState(100);
  const [bgTopFadeStrength, setBgTopFadeStrengthState] = useState(50);
  const [islandRadiusMode, setIslandRadiusModeState] = useState<IslandRadiusMode>("follow");
  const [islandSurface, setIslandSurfaceState] = useState<IslandSurfaceMode>("glass");
  const [uiStyle, setUiStyle] = useState(readUiStyle);

  const { colorMode } = useColorMode();

  // UiStyleProvider 在 BackgroundProvider 内层；小窗切换风格后同步读取 dataset，
  // 让“素纸 / 极简控制台无玻璃”的语义也反映到所有消费 useBackground 的页面。
  useEffect(() => {
    const sync = (event?: Event) => {
      const detail = (event as CustomEvent<unknown> | undefined)?.detail;
      setUiStyle(typeof detail === "string" ? detail : readUiStyle());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === "lunathbox_ui_style") sync();
    };
    window.addEventListener("ui-style-changed", sync);
    window.addEventListener("storage", onStorage);
    sync();
    return () => {
      window.removeEventListener("ui-style-changed", sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const effectiveSurface = resolveEffectiveSurfaceGlass(uiStyle, {
    liquidGlassEnabled,
    liquidGlassBlur,
    liquidGlassMode,
    islandLiquidGlassEnabled,
    transparentTexture,
  });
  const effectiveLiquidGlassEnabled = effectiveSurface.liquidGlassEnabled;
  const effectiveLiquidGlassBlur = effectiveSurface.liquidGlassBlur;
  const effectiveLiquidGlassMode = effectiveSurface.liquidGlassMode;
  const effectiveIslandGlassEnabled = effectiveSurface.islandLiquidGlassEnabled;
  const effectiveTransparentTexture = effectiveSurface.transparentTexture;

  // 同步 Tooltip 样式到 CSS 变量：跟随液态玻璃开关与深浅主题，由 theme.ts 的 Tooltip baseStyle 消费。
  // 液态玻璃开启 → 半透明 + 模糊；关闭 → 实心胶囊（不再是液态玻璃效果）。
  useEffect(() => {
    const root = document.documentElement;
    const glass = effectiveLiquidGlassEnabled;
    const isDark = colorMode === "dark";
    // 供全局 CSS 按深浅主题取样的钩子（界面风格卡片配色依赖它，见 index.css）
    root.dataset.colorMode = colorMode;
    root.dataset.liquidGlass = glass ? "1" : "0";
    const bg = glass
      ? isDark ? "rgba(28,28,32,0.66)" : "rgba(255,255,255,0.55)"
      : isDark ? "#262626" : "#ffffff";
    const fg = isDark ? "#f0f0f0" : "#1a1a1a";
    const border = glass
      ? isDark ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.5)"
      : isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.10)";
    root.style.setProperty("--lunathbox-tooltip-bg", bg);
    root.style.setProperty("--lunathbox-tooltip-fg", fg);
    root.style.setProperty("--lunathbox-tooltip-border", border);
    root.style.setProperty("--lunathbox-tooltip-blur", glass ? "blur(12px) saturate(1.4)" : "none");

    // 透明质感：语义与"液态玻璃"分开 —— 液态玻璃 = 有没有磨砂（backdrop-filter），
    // 透明质感 = 底衬多实（只动底色不透明度）。这里给 index.css 两个钩子：
    // data-transparent-texture 决定是否覆盖，--lunathbox-surface-alpha 决定覆盖成多透。
    // blur / saturate / 边框 / 阴影 / 圆角一律不由它决定。
    root.dataset.transparentTexture = effectiveTransparentTexture ? "1" : "0";
    if (effectiveTransparentTexture) {
      root.style.setProperty("--lunathbox-surface-alpha", isDark ? "0.34" : "0.35");
    } else {
      root.style.removeProperty("--lunathbox-surface-alpha");
    }
  }, [effectiveLiquidGlassEnabled, effectiveTransparentTexture, colorMode]);

  useEffect(() => {
    async function loadSettings() {
      try {
        // 批量读取所有设置，减少 store IO 调用次数
        const [
          savedMode,
          savedImages,
          savedActiveIndex,
          savedDynamicVideo,
          savedLiquidGlass,
          savedLiquidGlassBlur,
          savedLiquidGlassMode,
          savedIslandLiquidGlass,
          savedBgBlur,
          savedActivePreset,
          savedCarousel,
          savedCarouselInterval,
          savedJellyBounce,
          savedMrColorMode,
          savedMrCustomColor,
          hasLaunched,
          savedModeUserSet,
          savedTransparentTexture,
          savedBgBrightness,
          savedBgSaturation,
          savedBgTopFade,
          savedIslandRadiusMode,
          savedIslandSurfaceMode,
        ] =
          await Promise.all([
            store.get<string>("background-mode"),
            store.get<string[]>("custom-bg-images"),
            store.get<number>("active-bg-index"),
            store.get<string>("dynamic-bg-video"),
            store.get<boolean>("liquid-glass-enabled"),
            store.get<number>("liquid-glass-blur"),
            store.get<string>("liquid-glass-mode"),
            store.get<boolean>("island-liquid-glass-enabled"),
            store.get<number>("background-blur"),
            store.get<number>("active-preset-index"),
            store.get<boolean>("carousel-enabled"),
            store.get<number>("carousel-interval-sec"),
            store.get<boolean>("jelly-bounce-enabled"),
            store.get<string>("mr-color-mode"),
            store.get<string>("mr-custom-color"),
            store.get<boolean>("has-launched"),
            store.get<boolean>("background-mode-user-set"),
            store.get<boolean>("transparent-texture-enabled"),
            store.get<number>("bg-brightness"),
            store.get<number>("bg-saturation"),
            store.get<number>("bg-top-fade-strength"),
            store.get<string>("island-radius-mode"),
            store.get<string>("island-surface-mode"),
          ]);

        // 兼容旧版 liquid-glass-enhanced 设置
        const savedLiquidGlassEnhanced = await store.get<boolean>("liquid-glass-enhanced");
        if (savedLiquidGlassEnhanced === true && !savedLiquidGlassMode) {
          setLiquidGlassMode("real");
          persist("liquid-glass-mode", "real");
          persistDelete("liquid-glass-enhanced");
        }

        // 检测是否首次启动
        if (!hasLaunched) {
          // 首次启动默认铺随包内置的预设背景（预设1 = 原始内置预设图），并直接持久化。
          // 以前非演示构建默认是 "mr"（主题色渐变），配合管理端下发的轮播壁纸，
          // 首屏就变成了服务端那张 AI 大草原 —— 默认壁纸必须是随包内置的预设，
          // 服务端下发的内容不该在用户没主动选过时冒充默认。
          const defaultMode: BackgroundMode = "preset";
          const defaultPresetIndex = 0;
          const defaultCarousel = false;
          setBackgroundMode(defaultMode);
          setActivePresetIndex(defaultPresetIndex);
          setCarouselEnabled(defaultCarousel);
          await store.set("background-mode", defaultMode);
          await store.set("active-preset-index", defaultPresetIndex);
          await store.set("carousel-enabled", defaultCarousel);
          await store.set("has-launched", true);
          await store.save();
        } else {
          // 非首次启动，加载保存的设置。
          //
          // 但要注意"旧默认值"：用户从没在设置里主动挑过背景时，store 里可能存着
          // 老版本首启写进去的 "mr"（主题色渐变）—— 该模式下服务端下发的全站壁纸会盖在上面，
          // 于是用户看到的一直是那张 AI 大草原，而不是随包内置的预设壁纸。
          // 所以"没主动选过 + 老默认值"一律迁移回内置预设1，并且立刻落盘，
          // 免得下一次启动又被旧值压掉。
          const legacyUntouched = savedModeUserSet !== true;
          const staleDefault = !savedMode || savedMode === "mr" || savedMode === "none";
          if (legacyUntouched && staleDefault) {
            setBackgroundMode("preset");
            setActivePresetIndex(0);
            setCarouselEnabled(false);
            persist("background-mode", "preset");
            persist("active-preset-index", 0);
            persist("carousel-enabled", false);
          } else {
            if (savedMode && ["none", "preset", "image", "dynamic", "mr"].includes(savedMode)) {
              setBackgroundMode(savedMode as BackgroundMode);
            }
            if (savedActivePreset !== null && savedActivePreset !== undefined) {
              setActivePresetIndex(savedActivePreset);
            }
            if (savedCarousel !== null && savedCarousel !== undefined) {
              setCarouselEnabled(savedCarousel);
            }
            if (
              savedCarouselInterval !== null &&
              savedCarouselInterval !== undefined &&
              Number.isFinite(savedCarouselInterval) &&
              savedCarouselInterval > 0
            ) {
              setCarouselIntervalSec(savedCarouselInterval);
            }
          }
        }

        // 用户在设置里主动选过背景吗？没选过时，管理端下发的全站壁纸负责兜底
        if (savedModeUserSet === true) setModeUserChosen(true);

        if (savedImages && Array.isArray(savedImages)) {
          setCustomBgImages(savedImages);
        }
        if (savedActiveIndex !== null && savedActiveIndex !== undefined) {
          setActiveBgIndex(savedActiveIndex);
        }
        if (savedDynamicVideo) {
          setDynamicBgVideo(savedDynamicVideo);
        }
        if (savedLiquidGlass !== null && savedLiquidGlass !== undefined) {
          setLiquidGlassEnabled(savedLiquidGlass);
        }
        if (savedLiquidGlassBlur !== null && savedLiquidGlassBlur !== undefined) {
          setLiquidGlassBlur(savedLiquidGlassBlur);
        }
        if (savedLiquidGlassMode === "normal" || savedLiquidGlassMode === "real") {
          setLiquidGlassMode(savedLiquidGlassMode);
        }
        if (savedIslandLiquidGlass !== null && savedIslandLiquidGlass !== undefined) {
          setIslandLiquidGlassEnabled(savedIslandLiquidGlass);
        }
        if (savedBgBlur !== null && savedBgBlur !== undefined) {
          setBackgroundBlur(savedBgBlur);
        }
        if (savedJellyBounce !== null && savedJellyBounce !== undefined) {
          setJellyBounceEnabled(savedJellyBounce);
        }
        if (savedMrColorMode === "theme" || savedMrColorMode === "custom") {
          setMrColorModeState(savedMrColorMode);
        }
        if (savedMrCustomColor && /^#([0-9a-fA-F]{6})$/.test(savedMrCustomColor)) {
          setMrCustomColorState(savedMrCustomColor);
        }
        // 未存过时保持默认开
        if (savedTransparentTexture !== null && savedTransparentTexture !== undefined) {
          setTransparentTextureState(savedTransparentTexture);
        }
        if (Number.isFinite(savedBgBrightness) && savedBgBrightness !== null) {
          setBgBrightnessState(Math.max(50, Math.min(150, savedBgBrightness)));
        }
        if (Number.isFinite(savedBgSaturation) && savedBgSaturation !== null) {
          setBgSaturationState(Math.max(0, Math.min(200, savedBgSaturation)));
        }
        if (Number.isFinite(savedBgTopFade) && savedBgTopFade !== null) {
          setBgTopFadeStrengthState(Math.max(0, Math.min(100, savedBgTopFade)));
        }
        if (savedIslandRadiusMode === "compact" || savedIslandRadiusMode === "rounded" || savedIslandRadiusMode === "pill") {
          setIslandRadiusModeState(savedIslandRadiusMode);
        }
        if (savedIslandSurfaceMode === "solid") {
          setIslandSurfaceState(savedIslandSurfaceMode);
        }
      } catch (error) {
        console.error("Failed to load background settings:", error);
      }
    }

    loadSettings();
  }, []);

  // ─── 显式持久化 helper ───────────────────────────────────────────────
  // 和"能保存的"项使用完全相同的方式：store.set / store.delete + store.save。
  // 不再依赖 useEffect 批量保存，彻底消除闭包过期 / 竞态导致丢值的问题。
  //
  // 优化：按 key 合并 + 短延迟批量 flush。
  //   - 同一个 key 在 250ms 内连续修改只保留最新值（滑块拖动不会积压上百次 IPC）。
  //   - 多个不同 key 的修改会合并到同一次 store.save() 写盘。
  //   - flush 用串行链保证不会并发写盘互相覆盖。
  const pendingValuesRef = useRef<Record<string, unknown>>({});
  const pendingDeleteKeysRef = useRef<Set<string>>(new Set());
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushChainRef = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    const values = pendingValuesRef.current;
    const deletes = pendingDeleteKeysRef.current;
    pendingValuesRef.current = {};
    pendingDeleteKeysRef.current = new Set();
    flushChainRef.current = flushChainRef.current.then(async () => {
      try {
        for (const [key, value] of Object.entries(values)) {
          await store.set(key, value);
        }
        for (const key of deletes) {
          await store.delete(key);
        }
        await store.save();
      } catch (e) {
        console.error("[Persist] flush failed:", e);
      }
    });
  }, []);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      flush();
    }, 250);
  }, [flush]);

  const persist = useCallback((key: string, value: unknown) => {
    pendingValuesRef.current[key] = value;
    pendingDeleteKeysRef.current.delete(key);
    scheduleFlush();
  }, [scheduleFlush]);

  const persistDelete = useCallback((key: string) => {
    pendingDeleteKeysRef.current.add(key);
    delete pendingValuesRef.current[key];
    scheduleFlush();
  }, [scheduleFlush]);

  /**
   * 立即落盘（不做 250ms 防抖）。用于页面隐藏 / 卸载前把待写配置一次性刷出去。
   * 修复「配置无法保存」：防抖窗口内关闭窗口或切走，待写值会随进程一起丢掉。
   */
  const flushNow = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    flush();
  }, [flush]);

  // 页面隐藏 / 卸载时立即落盘，避免防抖窗口内的设置丢失
  useEffect(() => {
    const onHide = () => {
      if (document.hidden) flushNow();
    };
    const onUnload = () => flushNow();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onUnload);
      flushNow();
    };
  }, [flushNow]);

  // ─── 对外暴露的 setter：更新 state + 立即持久化 ──────────────────────
  const setBackgroundModePersist = useCallback((mode: BackgroundMode) => {
    setBackgroundMode(mode);
    persist("background-mode", mode);
    // 只有从这里写入的才算"用户自己选的"，首启默认值走的是直接 store.set
    setModeUserChosen(true);
    persist("background-mode-user-set", true);
  }, [persist]);

  const setCustomBgImagesPersist = useCallback((images: string[]) => {
    setCustomBgImages(images);
    if (images.length > 0) {
      persist("custom-bg-images", images);
    } else {
      persistDelete("custom-bg-images");
    }
  }, [persist, persistDelete]);

  const setActiveBgIndexPersist = useCallback((index: number) => {
    setActiveBgIndex(index);
    persist("active-bg-index", index);
  }, [persist]);

  const setDynamicBgVideoPersist = useCallback((video: string | null) => {
    setDynamicBgVideo(video);
    if (video) {
      persist("dynamic-bg-video", video);
    } else {
      persistDelete("dynamic-bg-video");
    }
  }, [persist, persistDelete]);

  const setLiquidGlassEnabledPersist = useCallback((enabled: boolean) => {
    setLiquidGlassEnabled(enabled);
    persist("liquid-glass-enabled", enabled);
  }, [persist]);

  const setLiquidGlassBlurPersist = useCallback((blur: number) => {
    const clamped = Number.isFinite(blur) ? Math.max(1, Math.min(120, Math.round(blur))) : 1;
    setLiquidGlassBlur(clamped);
    persist("liquid-glass-blur", clamped);
  }, [persist]);

  const setLiquidGlassModePersist = useCallback((mode: LiquidGlassMode) => {
    setLiquidGlassMode(mode);
    persist("liquid-glass-mode", mode);
  }, [persist]);

  const setIslandLiquidGlassEnabledPersist = useCallback((enabled: boolean) => {
    setIslandLiquidGlassEnabled(enabled);
    persist("island-liquid-glass-enabled", enabled);
  }, [persist]);

  const setBackgroundBlurPersist = useCallback((blur: number) => {
    setBackgroundBlur(blur);
    persist("background-blur", blur);
  }, [persist]);

  const setActivePresetIndexPersist = useCallback((index: number) => {
    setActivePresetIndex(index);
    persist("active-preset-index", index);
  }, [persist]);

  const setCarouselEnabledPersist = useCallback((enabled: boolean) => {
    setCarouselEnabled(enabled);
    persist("carousel-enabled", enabled);
  }, [persist]);

  const setCarouselIntervalSecPersist = useCallback((sec: number) => {
    // 限制在 1 秒 ~ 1 小时，避免误输入导致轮播停转或空转
    const clamped = Math.max(1, Math.min(3600, Math.round(sec)));
    setCarouselIntervalSec(clamped);
    persist("carousel-interval-sec", clamped);
  }, [persist]);

  const setJellyBounceEnabledPersist = useCallback((enabled: boolean) => {
    setJellyBounceEnabled(enabled);
    persist("jelly-bounce-enabled", enabled);
  }, [persist]);

  const setMrColorModePersist = useCallback((mode: MrColorMode) => {
    setMrColorModeState(mode);
    persist("mr-color-mode", mode);
  }, [persist]);

  const setMrCustomColorPersist = useCallback((color: string) => {
    setMrCustomColorState(color);
    persist("mr-custom-color", color);
  }, [persist]);

  const setTransparentTexturePersist = useCallback((enabled: boolean) => {
    setTransparentTextureState(enabled);
    persist("transparent-texture-enabled", enabled);
  }, [persist]);

  const setBgBrightnessPersist = useCallback((value: number) => {
    const clamped = clampBgBrightness(value);
    setBgBrightnessState(clamped);
    persist("bg-brightness", clamped);
  }, [persist]);

  const setBgSaturationPersist = useCallback((value: number) => {
    const clamped = clampBgSaturation(value);
    setBgSaturationState(clamped);
    persist("bg-saturation", clamped);
  }, [persist]);

  const setBgTopFadeStrengthPersist = useCallback((value: number) => {
    const clamped = clampBgTopFade(value);
    setBgTopFadeStrengthState(clamped);
    persist("bg-top-fade-strength", clamped);
  }, [persist]);

  const setIslandRadiusModePersist = useCallback((mode: IslandRadiusMode) => {
    setIslandRadiusModeState(mode);
    persist("island-radius-mode", mode);
  }, [persist]);

  const setIslandSurfacePersist = useCallback((mode: IslandSurfaceMode) => {
    setIslandSurfaceState(mode);
    persist("island-surface-mode", mode);
  }, [persist]);

  // 预设壁纸轮播：托管壁纸可见时完全停表，避免被盖住的图层持续重建并带动全局重渲染。
  // 轮播只改内部索引、不写盘；用户手动切换预设时才走持久化 setter。
  const managedUrlCount =
    (Array.isArray(siteConfig.background_images) ? siteConfig.background_images.length : 0) +
    (siteConfig.home_background_url ? 1 : 0);
  useEffect(() => {
    return startBackgroundRotation({
      enabled: shouldRunPresetCarousel(
        backgroundMode,
        carouselEnabled,
        backgroundModeUserChosen,
        managedUrlCount,
      ),
      intervalMs: backgroundRotationIntervalMs(carouselIntervalSec),
      isHidden: () => document.hidden,
      onTick: () => setActivePresetIndex((prev) => (prev + 1) % PRESET_BACKGROUNDS.length),
    });
  }, [
    backgroundMode,
    carouselEnabled,
    backgroundModeUserChosen,
    managedUrlCount,
    carouselIntervalSec,
  ]);

  const addCustomBgImage = useCallback((image: string): boolean => {
    const result = tryAppendCustomBgImage(customBgImages, image);
    if (!result.added) return false;
    const newImages = result.next;
    setCustomBgImages(newImages);
    persist("custom-bg-images", newImages);
    return true;
  }, [customBgImages, persist]);

  const removeCustomBgImage = useCallback((index: number) => {
    const newImages = customBgImages.filter((_, i) => i !== index);
    setCustomBgImages(newImages);
    if (newImages.length > 0) {
      persist("custom-bg-images", newImages);
    } else {
      persistDelete("custom-bg-images");
    }
    if (activeBgIndex >= newImages.length) {
      const newIdx = Math.max(0, newImages.length - 1);
      setActiveBgIndex(newIdx);
      persist("active-bg-index", newIdx);
    }
  }, [customBgImages, activeBgIndex, persist, persistDelete]);

  // useMemo 稳定 context value，避免每次渲染创建新对象导致所有消费者重渲染
  const value = useMemo(() => ({
    backgroundMode,
    backgroundModeUserChosen,
    customBgImages,
    activeBgIndex,
    dynamicBgVideo,
    liquidGlassEnabled: effectiveLiquidGlassEnabled,
    liquidGlassBlur: effectiveLiquidGlassBlur,
    liquidGlassMode: effectiveLiquidGlassMode,
    islandLiquidGlassEnabled: effectiveIslandGlassEnabled,
    configuredLiquidGlassEnabled: liquidGlassEnabled,
    configuredLiquidGlassBlur: liquidGlassBlur,
    configuredLiquidGlassMode: liquidGlassMode,
    configuredIslandLiquidGlassEnabled: islandLiquidGlassEnabled,
    configuredTransparentTexture: transparentTexture,
    backgroundBlur,
    activePresetIndex,
    presetBackgrounds: PRESET_BACKGROUNDS,
    carouselEnabled,
    carouselIntervalSec,
    jellyBounceEnabled,
    mrColorMode,
    mrCustomColor,
    transparentTexture: effectiveTransparentTexture,
    bgBrightness,
    bgSaturation,
    bgTopFadeStrength,
    islandRadiusMode,
    islandSurface,
    setBackgroundMode: setBackgroundModePersist,
    setCustomBgImages: setCustomBgImagesPersist,
    addCustomBgImage,
    removeCustomBgImage,
    setActiveBgIndex: setActiveBgIndexPersist,
    setDynamicBgVideo: setDynamicBgVideoPersist,
    setLiquidGlassEnabled: setLiquidGlassEnabledPersist,
    setLiquidGlassBlur: setLiquidGlassBlurPersist,
    setLiquidGlassMode: setLiquidGlassModePersist,
    setIslandLiquidGlassEnabled: setIslandLiquidGlassEnabledPersist,
    setBackgroundBlur: setBackgroundBlurPersist,
    setActivePresetIndex: setActivePresetIndexPersist,
    setCarouselEnabled: setCarouselEnabledPersist,
    setCarouselIntervalSec: setCarouselIntervalSecPersist,
    setJellyBounceEnabled: setJellyBounceEnabledPersist,
    setMrColorMode: setMrColorModePersist,
    setMrCustomColor: setMrCustomColorPersist,
    setTransparentTexture: setTransparentTexturePersist,
    setBgBrightness: setBgBrightnessPersist,
    setBgSaturation: setBgSaturationPersist,
    setBgTopFadeStrength: setBgTopFadeStrengthPersist,
    setIslandRadiusMode: setIslandRadiusModePersist,
    setIslandSurface: setIslandSurfacePersist,
    flushNow,
  }), [backgroundMode, customBgImages, activeBgIndex, dynamicBgVideo, effectiveLiquidGlassEnabled, effectiveLiquidGlassBlur, effectiveLiquidGlassMode, effectiveIslandGlassEnabled, liquidGlassEnabled, liquidGlassBlur, liquidGlassMode, islandLiquidGlassEnabled, effectiveTransparentTexture, transparentTexture, backgroundBlur, activePresetIndex, carouselEnabled, carouselIntervalSec, jellyBounceEnabled, mrColorMode, mrCustomColor, bgBrightness, bgSaturation, bgTopFadeStrength, islandRadiusMode, islandSurface, setBackgroundModePersist, setCustomBgImagesPersist, addCustomBgImage, removeCustomBgImage, setActiveBgIndexPersist, setDynamicBgVideoPersist, setLiquidGlassEnabledPersist, setLiquidGlassBlurPersist, setLiquidGlassModePersist, setIslandLiquidGlassEnabledPersist, setBackgroundBlurPersist, setActivePresetIndexPersist, setCarouselEnabledPersist, setCarouselIntervalSecPersist, setJellyBounceEnabledPersist, setMrColorModePersist, setMrCustomColorPersist, setTransparentTexturePersist, setBgBrightnessPersist, setBgSaturationPersist, setBgTopFadeStrengthPersist, setIslandRadiusModePersist, setIslandSurfacePersist, flushNow]);

  return (
    <BackgroundContext.Provider value={value}>
      {children}
    </BackgroundContext.Provider>
  );
}
