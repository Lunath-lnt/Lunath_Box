import { describe, expect, it } from "vitest";
import { MAX_BG_IMAGES } from "@/contexts/background-context";
import {
  clampBgBrightness,
  clampBgSaturation,
  clampBgTopFade,
  resolveIslandRadius,
} from "@/lib/background-settings";

describe("背景图片上限", () => {
  it("自定义背景图片上限为 4", () => {
    expect(MAX_BG_IMAGES).toBe(4);
    expect(MAX_BG_IMAGES).toBeGreaterThan(3);
  });
});

describe("背景参数钳位", () => {
  it("亮度钳位在 50–150", () => {
    expect(clampBgBrightness(100)).toBe(100);
    expect(clampBgBrightness(10)).toBe(50);
    expect(clampBgBrightness(400)).toBe(150);
    expect(clampBgBrightness(Number.NaN)).toBe(50);
  });
  it("饱和度钳位在 0–200", () => {
    expect(clampBgSaturation(80)).toBe(80);
    expect(clampBgSaturation(-20)).toBe(0);
    expect(clampBgSaturation(300)).toBe(200);
  });
  it("顶部渐隐钳位在 0–100", () => {
    expect(clampBgTopFade(50)).toBe(50);
    expect(clampBgTopFade(-5)).toBe(0);
    expect(clampBgTopFade(120)).toBe(100);
  });
});

describe("灵动岛圆角解析", () => {
  it("follow 沿用默认：音乐 22 / 展开 20 / 折叠胶囊", () => {
    expect(resolveIslandRadius("follow", { kind: "music", expanded: false })).toBe(22);
    expect(resolveIslandRadius("follow", { expanded: true })).toBe(20);
    expect(resolveIslandRadius("follow", { expanded: false })).toBe(999);
  });
  it("紧凑/圆润/胶囊固定档位", () => {
    expect(resolveIslandRadius("compact", { expanded: true })).toBe(8);
    expect(resolveIslandRadius("rounded", { expanded: true })).toBe(18);
    expect(resolveIslandRadius("pill", { expanded: true })).toBe(999);
  });
});
