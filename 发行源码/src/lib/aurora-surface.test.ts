import { describe, expect, it } from "vitest";
import {
  AURORA_FIXED_GLASS_BLUR,
  AURORA_FIXED_GLASS_MODE,
  resolveEffectiveSurfaceGlass,
} from "./aurora-surface";

describe("Aurora 固定玻璃质感", () => {
  it("忽略液态玻璃开关、模糊、模式和透明质感设置", () => {
    expect(
      resolveEffectiveSurfaceGlass("aurora", {
        liquidGlassEnabled: false,
        liquidGlassBlur: 1,
        liquidGlassMode: "real",
        islandLiquidGlassEnabled: false,
        transparentTexture: true,
      }),
    ).toEqual({
      liquidGlassEnabled: true,
      liquidGlassBlur: AURORA_FIXED_GLASS_BLUR,
      liquidGlassMode: AURORA_FIXED_GLASS_MODE,
      islandLiquidGlassEnabled: true,
      transparentTexture: false,
    });
  });

  it("其它风格继续遵守用户设置与 paper/nova 禁玻璃规则", () => {
    const raw = {
      liquidGlassEnabled: true,
      liquidGlassBlur: 31,
      liquidGlassMode: "real" as const,
      islandLiquidGlassEnabled: true,
      transparentTexture: true,
    };
    expect(resolveEffectiveSurfaceGlass("glass", raw)).toEqual(raw);
    expect(resolveEffectiveSurfaceGlass("paper", raw)).toMatchObject({
      liquidGlassEnabled: false,
      islandLiquidGlassEnabled: false,
      transparentTexture: false,
    });
  });
});
