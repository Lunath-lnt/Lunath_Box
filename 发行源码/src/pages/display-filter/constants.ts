// 自 DisplayFilterPage.tsx 拆出：显示器滤镜页面的共享常量与模块级缓存（原样搬移，内容不变）
import {
  Sun, BookOpen, Monitor, Sparkles, RotateCcw,
  Film, Heart, Palette, Gamepad2, Settings2,
} from "lucide-react";
import type { DisplayInfo, FilterPreset, GameFilterStatus, IccPresetInfo, UserFilterPresetInfo } from "./types";
import { asset } from "@/lib/asset-path";

// ── 页面数据模块级缓存：再次进入页面首帧即可渲染缓存，后台静默刷新 ──
export let cachedDisplays: DisplayInfo[] | null = null;
export let cachedPresets: FilterPreset[] | null = null;
export let cachedIccPresets: IccPresetInfo[] | null = null;
export let cachedUserPresets: UserFilterPresetInfo[] | null = null;
export let cachedGameFilterStatus: GameFilterStatus | null = null;

export const setCachedDisplays = (v: DisplayInfo[] | null) => { cachedDisplays = v; };
export const setCachedPresets = (v: FilterPreset[] | null) => { cachedPresets = v; };
export const setCachedIccPresets = (v: IccPresetInfo[] | null) => { cachedIccPresets = v; };
export const setCachedUserPresets = (v: UserFilterPresetInfo[] | null) => { cachedUserPresets = v; };
export const setCachedGameFilterStatus = (v: GameFilterStatus | null) => { cachedGameFilterStatus = v; };

// 提取显示器型号（去掉名称末尾的 "(分辨率)" 后缀，仅按钮显示用）
export const stripResolution = (name?: string) =>
  name ? name.replace(/\s*\(\d+\s*[xX]\s*\d+\)\s*$/, "") : "";

// Reverse mapping: builtin ICC id → filter preset id (for startup highlight)
export const ICC_TO_PRESET: Record<string, string> = {
  "builtin_LunathBox_DeExposurePro": "de-exposure-pro",
  "builtin_LunathBox_Vivid": "vivid",
  "builtin_LunathBox_Movie": "movie",
  "builtin_LunathBox_Highlight": "highlight",
  "builtin_LunathBox_Soft": "soft",
  "builtin_LunathBox_Game": "gaming",
  "builtin_LunathBox_Reading": "reading",
  "builtin_LunathBox_DeExposure": "de-exposure",
  "builtin_LunathBox_ShadowBoost": "shadow-boost",
  "builtin_LunathBox_LowerContrast": "dam-contrast",
  "builtin_LunathBox_Aerospace": "aerospace",
  "builtin_LunathBox_White": "whiter",
  "builtin_LunathBox_Blue": "bluish",
  "builtin_LunathBox_OriginalCool": "cool-tone",
  "builtin_LunathBox_DeltaSuper": "delta-super",
  "builtin_LunathBox_DeltaA": "delta-a",
  "builtin_LunathBox_DeltaB": "delta-b",
  "builtin_LunathBox_DeltaC": "delta-c",
  "builtin_LunathBox_DeltaD": "delta-d",
  "builtin_LunathBox_DeltaE": "delta-e",
};

export const presetIcons: Record<string, React.ElementType> = {
  "de-exposure-pro": Monitor,
  "vivid": Sparkles,
  "movie": Film,
  "highlight": Sun,
  "soft": Heart,
  "gaming": Gamepad2,
  "reading": BookOpen,
  "benq": Monitor,
  "dam-contrast": RotateCcw,
  "aerospace": Sparkles,
  "whiter": Sun,
  "bluish": Palette,
  "cool-tone": Film,
  "delta-super": Gamepad2,
  "delta-a": Sparkles,
  "delta-b": Sun,
  "delta-c": Film,
  "delta-d": Palette,
  "delta-e": Heart,
  "custom": Settings2,
};

export const presetColors: Record<string, string> = {
  "de-exposure-pro": "#4ECDC4",
  "vivid": "#FF6B9D",
  "movie": "#9B59B6",
  "highlight": "#F1C40F",
  "soft": "#E8B4B8",
  "gaming": "#00D9FF",
  "reading": "#DEB887",
  "benq": "#00A862",
  "dam-contrast": "#7A8B99",
  "aerospace": "#6C8EFF",
  "whiter": "#E8E8EC",
  "bluish": "#5AA9FF",
  "cool-tone": "#7EC8E3",
  "delta-super": "#F0C24B",
  "delta-a": "#7EE8A2",
  "delta-b": "#FFD166",
  "delta-c": "#06D6A0",
  "delta-d": "#8E7CFF",
  "delta-e": "#4CC9F0",
  "custom": "#6B7280",
};

export const modeParams: Record<number, { gamma: number; sCurve: number; rBoost: number; gBoost: number; bBoost: number }> = {
  0: { gamma: 1.0, sCurve: 0.0, rBoost: 1.0, gBoost: 1.0, bBoost: 1.0 },
  1: { gamma: 0.95, sCurve: 0.08, rBoost: 1.02, gBoost: 1.0, bBoost: 1.03 },
  2: { gamma: 1.05, sCurve: -0.05, rBoost: 1.0, gBoost: 0.98, bBoost: 0.96 },
  3: { gamma: 0.92, sCurve: 0.05, rBoost: 1.0, gBoost: 1.0, bBoost: 1.0 },
  4: { gamma: 1.08, sCurve: -0.08, rBoost: 0.98, gBoost: 1.0, bBoost: 1.02 },
  5: { gamma: 0.96, sCurve: 0.1, rBoost: 1.0, gBoost: 1.0, bBoost: 1.02 },
  6: { gamma: 1.0, sCurve: 0.0, rBoost: 1.0, gBoost: 0.99, bBoost: 0.97 },
  7: { gamma: 0.96, sCurve: -0.05, rBoost: 1.0, gBoost: 1.0, bBoost: 1.0 },
  8: { gamma: 1.12, sCurve: 0.03, rBoost: 1.0, gBoost: 1.0, bBoost: 1.0 },
  9: { gamma: 1.12, sCurve: 0.08, rBoost: 1.0, gBoost: 1.0, bBoost: 1.02 },
};

// 预览图片切换（走 asset()：桌面端 base="/"，演示站 base="/demo/"，写死根路径在演示站会 404）
export const previewImages = [
  asset("/icc-preview.jpg"),
  asset("/lhdbsn.webp"),
  asset("/BKSSW.jpg"),
  asset("/htjdsn.webp"),
];

// 色温 → 颜色（纯函数，供调节滑杆色点使用）
export const getTemperatureColor = (temp: number): string => {
  if (temp >= 7000) return "#e0f0ff";
  if (temp >= 6000) return "#ffffff";
  if (temp >= 5000) return "#fff4e0";
  if (temp >= 4000) return "#ffe8c0";
  if (temp >= 3000) return "#ffd080";
  return "#ffb040";
};
