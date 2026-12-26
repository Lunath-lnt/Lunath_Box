export type EffectiveSurfaceMode = "normal" | "real";

export interface SurfaceGlassSettings {
  liquidGlassEnabled: boolean;
  liquidGlassBlur: number;
  liquidGlassMode: EffectiveSurfaceMode;
  islandLiquidGlassEnabled: boolean;
  transparentTexture: boolean;
}

/**
 * 极光指挥舱与其他风格一样响应液态玻璃开关、模糊值、模式与透明质感设置；
 * 仅素纸（paper）与极简控制台（nova）保留各自的无玻璃排版设定。
 */
export function resolveEffectiveSurfaceGlass(uiStyle: string, raw: SurfaceGlassSettings): SurfaceGlassSettings {
  if (uiStyle === "aurora") {
    return { ...raw };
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