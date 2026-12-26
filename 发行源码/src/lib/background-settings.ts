/**
 * 外观/背景设置相关的纯函数：钳位与灵动岛样式解析，便于脱离 React 单测。
 */

export type IslandRadiusMode = "follow" | "compact" | "rounded" | "pill";
export type IslandSurfaceMode = "glass" | "solid";

export const BG_BRIGHTNESS_RANGE = { min: 50, max: 150 } as const;
export const BG_SATURATION_RANGE = { min: 0, max: 200 } as const;
export const BG_FADE_RANGE = { min: 0, max: 100 } as const;

function clampTo(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function clampBgBrightness(value: number): number {
  return clampTo(value, BG_BRIGHTNESS_RANGE.min, BG_BRIGHTNESS_RANGE.max);
}

export function clampBgSaturation(value: number): number {
  return clampTo(value, BG_SATURATION_RANGE.min, BG_SATURATION_RANGE.max);
}

export function clampBgTopFade(value: number): number {
  return clampTo(value, BG_FADE_RANGE.min, BG_FADE_RANGE.max);
}

/** 灵动岛圆角解析：follow 沿用现有默认（音乐 22 / 展开 20 / 折叠胶囊 999）。 */
export function resolveIslandRadius(
  mode: IslandRadiusMode,
  options: { kind?: "music" | undefined; expanded: boolean },
): number {
  switch (mode) {
    case "compact":
      return 8;
    case "rounded":
      return 18;
    case "pill":
      return 999;
    case "follow":
    default:
      if (options.kind === "music") return 22;
      return options.expanded ? 20 : 999;
  }
}
