export type EffectiveSurfaceMode = "normal" | "real";

export const AURORA_FIXED_GLASS_BLUR = 18;
export const AURORA_FIXED_GLASS_MODE: EffectiveSurfaceMode = "normal";

export interface SurfaceGlassSettings {
  liquidGlassEnabled: boolean;
  liquidGlassBlur: number;
  liquidGlassMode: EffectiveSurfaceMode;
  islandLiquidGlassEnabled: boolean;
  transparentTexture: boolean;
}

/**
 * 极光指挥舱固定使用完整玻璃质感，不受液态玻璃开关、模糊值、模式或透明质感影响。
 * 其它界面风格仍按用户配置与既有 paper/nova 禁玻璃规则计算。
 */
export function resolveEffectiveSurfaceGlass(uiStyle: string, raw: SurfaceGlassSettings): SurfaceGlassSettings {
  if (uiStyle === "aurora") {
    return {
      liquidGlassEnabled: true,
      liquidGlassBlur: AURORA_FIXED_GLASS_BLUR,
      liquidGlassMode: AURORA_FIXED_GLASS_MODE,
      islandLiquidGlassEnabled: true,
      transparentTexture: false,
    };
  }
  const allowGlass = uiStyle !== "paper" && uiStyle !== "nova";
  return {
    liquidGlassEnabled: allowGlass && raw.liquidGlassEnabled,
    liquidGlassBlur: raw.liquidGlassBlur,
    liquidGlassMode: raw.liquidGlassMode,
    islandLiquidGlassEnabled: allowGlass && raw.islandLiquidGlassEnabled,
    transparentTexture: allowGlass && raw.transparentTexture,
  };
}
