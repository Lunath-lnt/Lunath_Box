import { describe, expect, it } from "vitest";
import { resolveEffectiveSurfaceGlass } from "./aurora-surface";

describe("Aurora 跟随液态玻璃开关", () => {
  it("Aurora 开启液态玻璃时完整采用用户的模糊、模式与透明质感配置", () => {
    const raw = {
      liquidGlassEnabled: true,
      liquidGlassBlur: 32,
      liquidGlassMode: "real" as const,
      islandLiquidGlassEnabled: true,
      transparentTexture: true,
    };
    expect(resolveEffectiveSurfaceGlass("aurora", raw)).toEqual(raw);
  });

  it("Aurora 关闭液态玻璃时恢复非磨砂干净卡片，不再强制写死玻璃", () => {
    const raw = {
      liquidGlassEnabled: false,
      liquidGlassBlur: 18,
      liquidGlassMode: "normal" as const,
      islandLiquidGlassEnabled: false,
      transparentTexture: false,
    };
    expect(resolveEffectiveSurfaceGlass("aurora", raw)).toEqual(raw);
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