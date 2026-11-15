import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  MOTION_LEVELS,
  SHADOW_LEVELS,
  MOTION_KEY,
  SHADOW_KEY,
  defaultMotionLevel,
  readMotionLevel,
  readShadowLevel,
  readFontSizeLevel,
  readFontWeightLevel,
  readGridColumns,
  applyMotionLevel,
  applyShadowLevel,
  initAppearanceQuality,
  pickSaved,
  type MotionLevel,
} from "./appearance-quality";

// 依赖 localStorage / window.matchMedia / document.documentElement，全部用内存桩替换。
const ls = new Map<string, string>();

function stubEnv(reducedMotion = false) {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (ls.has(k) ? (ls.get(k) as string) : null),
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
    clear: () => ls.clear(),
  });
  vi.stubGlobal("document", { documentElement: { dataset: {} as Record<string, string> } });
  vi.stubGlobal("window", {
    matchMedia: (q: string) => ({ matches: reducedMotion && q.includes("prefers-reduced-motion") }),
  });
}

beforeEach(() => {
  ls.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("常量与键名", () => {
  it("档位集合与存储键固定", () => {
    expect(MOTION_LEVELS).toEqual(["off", "standard", "rich", "max"]);
    expect(SHADOW_LEVELS).toEqual(["soft", "standard", "bold"]);
    expect(MOTION_KEY).toBe("lunathbox_motion_level");
    expect(SHADOW_KEY).toBe("lunathbox_shadow_level");
  });
});

describe("defaultMotionLevel / 读取回落", () => {
  it("未开启减少动效时默认 standard；开启时为 off", () => {
    stubEnv(false);
    expect(defaultMotionLevel()).toBe("standard");
    vi.unstubAllGlobals();
    stubEnv(true);
    expect(defaultMotionLevel()).toBe("off");
  });

  it("readMotionLevel：合法值直出，非法/空回落默认", () => {
    stubEnv(false);
    ls.set(MOTION_KEY, "rich");
    expect(readMotionLevel()).toBe("rich");
    ls.set(MOTION_KEY, "banana");
    expect(readMotionLevel()).toBe("standard");
    ls.delete(MOTION_KEY);
    expect(readMotionLevel()).toBe("standard");
  });

  it("readMotionLevel：JSON 引号被剥离、null/undefined 视为未存", () => {
    stubEnv(false);
    ls.set(MOTION_KEY, '"off"');
    expect(readMotionLevel()).toBe("off");
    ls.set(MOTION_KEY, "null");
    expect(readMotionLevel()).toBe("standard");
    ls.set(MOTION_KEY, "undefined");
    expect(readMotionLevel()).toBe("standard");
  });

  it("readMotionLevel：非法存档且系统减少动效 → off", () => {
    stubEnv(true);
    ls.set(MOTION_KEY, "banana");
    expect(readMotionLevel()).toBe("off");
  });

  it("readShadowLevel：合法直出，非法/未存回落 standard", () => {
    stubEnv();
    ls.set(SHADOW_KEY, "bold");
    expect(readShadowLevel()).toBe("bold");
    ls.set(SHADOW_KEY, "x");
    expect(readShadowLevel()).toBe("standard");
    ls.delete(SHADOW_KEY);
    expect(readShadowLevel()).toBe("standard");
  });
});

describe("应用档位到 <html> 属性", () => {
  it("applyMotionLevel / applyShadowLevel 写入 dataset", () => {
    stubEnv();
    applyMotionLevel("rich");
    applyShadowLevel("bold");
    expect(document.documentElement.dataset.motion).toBe("rich");
    expect(document.documentElement.dataset.shadow).toBe("bold");
  });

  it("initAppearanceQuality 按存档一次性写入全部属性", () => {
    stubEnv(false);
    ls.set(MOTION_KEY, "off");
    ls.set(SHADOW_KEY, "soft");
    initAppearanceQuality();
    expect(document.documentElement.dataset.motion).toBe("off");
    expect(document.documentElement.dataset.shadow).toBe("soft");
    expect(document.documentElement.dataset.fontSize).toBe("standard");
    expect(document.documentElement.dataset.fontWeight).toBe("standard");
    expect(document.documentElement.dataset.gridColumns).toBe("4");
  });

  it("v12.8.5 新增档位默认值保持现状", () => {
    stubEnv(false);
    expect(readMotionLevel()).toBe("standard");
    expect(readFontSizeLevel()).toBe("standard");
    expect(readFontWeightLevel()).toBe("standard");
    expect(readGridColumns()).toBe("4");
    applyMotionLevel("max");
    expect(document.documentElement.dataset.motion).toBe("max");
  });
});

describe("pickSaved（store 与 localStorage 回退）", () => {
  it("stored 合法优先于 localStorage", () => {
    stubEnv();
    ls.set(MOTION_KEY, "off");
    expect(pickSaved<MotionLevel>("rich", MOTION_KEY, MOTION_LEVELS, "standard")).toBe("rich");
  });

  it("stored 缺省/非法时回退 localStorage 或 fallback", () => {
    stubEnv();
    ls.set(MOTION_KEY, "rich");
    expect(pickSaved<MotionLevel>(undefined, MOTION_KEY, MOTION_LEVELS, "standard")).toBe("rich");
    ls.set(MOTION_KEY, "bogus");
    expect(pickSaved<MotionLevel>(undefined, MOTION_KEY, MOTION_LEVELS, "standard")).toBe("standard");
    expect(pickSaved<MotionLevel>("bogus", MOTION_KEY, MOTION_LEVELS, "standard")).toBe("standard");
    ls.delete(MOTION_KEY);
    expect(pickSaved<MotionLevel>(null, MOTION_KEY, MOTION_LEVELS, "standard")).toBe("standard");
  });
});