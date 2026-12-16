import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  RADIUS_MIN,
  RADIUS_MAX,
  RADIUS_DEFAULT,
  RADIUS_KEY,
  RADIUS_CUSTOM_KEY,
  RADIUS_VAR_KEYS,
  RADIUS_LG_MAX_PX,
  LEGACY_RADIUS_MAP,
  STYLE_DEFAULT_RADIUS,
  FALLBACK_RADIUS,
  isRadiusValue,
  clampRadiusValue,
  parseRadiusValue,
  radiusLgPx,
  radiusScale,
  radiusVars,
  defaultRadiusForStyle,
  readRadiusState,
  applyRadiusValue,
} from "./appearance-radius";

const ls = new Map<string, string>();

interface FakeRoot {
  dataset: Record<string, string>;
  style: { setProperty: (k: string, v: string) => void };
  vars: Map<string, string>;
}

function stubEnv(style?: string) {
  const vars = new Map<string, string>();
  const root: FakeRoot = {
    dataset: style ? { uiStyle: style } : {},
    vars,
    style: {
      setProperty: (k: string, v: string) => void vars.set(k, v),
    },
  };
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (ls.has(k) ? (ls.get(k) as string) : null),
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
    clear: () => ls.clear(),
  });
  vi.stubGlobal("document", { documentElement: root });
  return root;
}

beforeEach(() => {
  ls.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("常量与键名", () => {
  it("范围 0~100，默认 60（= 13.2.1 的圆角），存档键沿用旧版", () => {
    expect(RADIUS_MIN).toBe(0);
    expect(RADIUS_MAX).toBe(100);
    expect(RADIUS_DEFAULT).toBe(60);
    expect(RADIUS_KEY).toBe("lunathbox_radius_level");
    expect(RADIUS_CUSTOM_KEY).toBe("lunathbox_radius_custom");
    expect([...RADIUS_VAR_KEYS]).toEqual(["sm", "base", "md", "lg", "xl", "2xl", "3xl"]);
    expect(RADIUS_LG_MAX_PX).toBe(16);
  });

  it("isRadiusValue 只认 0~100 的整数", () => {
    for (const v of [0, 1, 50, 99, 100]) expect(isRadiusValue(v)).toBe(true);
    expect(isRadiusValue(-1)).toBe(false);
    expect(isRadiusValue(101)).toBe(false);
    expect(isRadiusValue(50.5)).toBe(false);
    expect(isRadiusValue("50")).toBe(false);
    expect(isRadiusValue(null)).toBe(false);
    expect(isRadiusValue(undefined)).toBe(false);
    expect(isRadiusValue(NaN)).toBe(false);
  });

  it("clampRadiusValue 夹边界、对齐整数，脏值回默认", () => {
    expect(clampRadiusValue(-10)).toBe(0);
    expect(clampRadiusValue(250)).toBe(100);
    expect(clampRadiusValue(42.4)).toBe(42);
    expect(clampRadiusValue(42.6)).toBe(43);
    expect(clampRadiusValue(NaN)).toBe(60);
    expect(clampRadiusValue(Infinity)).toBe(60);
    expect(clampRadiusValue("x" as never)).toBe(60);
  });
});

describe("像素映射", () => {
  /** 13.2.1 的圆角：Chakra v2 默认 radii 在 16px 根字号下的像素值 */
  const RADIUS_1321 = { sm: 2, base: 4, md: 6, lg: 8, xl: 12, "2xl": 16, "3xl": 24 };

  it("v=60（默认）恰好等于 13.2.1 的圆角 2/4/6/8/12/16/24", () => {
    expect(radiusScale(60)).toEqual(RADIUS_1321);
    expect(radiusScale(RADIUS_DEFAULT)).toEqual(RADIUS_1321);
  });

  it("v=0（最圆）：lg 取最大值 16", () => {
    expect(radiusScale(0)).toEqual({
      sm: 4,
      base: 8,
      md: 12,
      lg: 16,
      xl: 24,
      "2xl": 32,
      "3xl": 48,
    });
    for (const k of RADIUS_VAR_KEYS) expect(radiusScale(0)[k]).toBeGreaterThan(0);
  });

  it("v=30 / 80 / 95：刻度表固定", () => {
    expect(radiusScale(30)).toEqual({ sm: 3, base: 6, md: 9, lg: 12, xl: 18, "2xl": 24, "3xl": 36 });
    expect(radiusScale(80)).toEqual({ sm: 1, base: 2, md: 3, lg: 4, xl: 6, "2xl": 8, "3xl": 12 });
    expect(radiusScale(95)).toEqual({ sm: 0, base: 1, md: 1, lg: 1, xl: 2, "2xl": 2, "3xl": 3 });
  });

  it("v=100（直角）：七个变量全是 0", () => {
    const scale = radiusScale(100);
    for (const k of RADIUS_VAR_KEYS) expect(scale[k]).toBe(0);
  });

  it("单调不反弹：v 越大越方，七个变量逐个非递增", () => {
    for (const k of RADIUS_VAR_KEYS) {
      const seq = [] as number[];
      for (let v = 0; v <= 100; v++) seq.push(radiusScale(v)[k]);
      for (let i = 1; i < seq.length; i++) {
        expect(seq[i]).toBeLessThanOrEqual(seq[i - 1]);
      }
      expect(seq[0]).toBeGreaterThan(seq[seq.length - 1]);
    }
  });

  it("连续：lg 每格最多变 1px，60 这个拐点两侧平滑衔接", () => {
    for (let v = 0; v < 100; v++) {
      expect(Math.abs(radiusLgPx(v) - radiusLgPx(v + 1))).toBeLessThanOrEqual(1);
    }
    expect(radiusLgPx(59)).toBe(8);
    expect(radiusLgPx(60)).toBe(8);
    expect(radiusLgPx(61)).toBe(8);
  });

  it("radiusLgPx 三个锚点：0 → 16，60 → 8，100 → 0", () => {
    expect(radiusLgPx(0)).toBe(16);
    expect(radiusLgPx(60)).toBe(8);
    expect(radiusLgPx(100)).toBe(0);
  });

  it("radiusVars 输出七个带 px 的变量 + 真圆变量，100 全 0px", () => {
    expect(radiusVars(100)).toEqual({
      "--lb-radius-sm": "0px",
      "--lb-radius-base": "0px",
      "--lb-radius-md": "0px",
      "--lb-radius-lg": "0px",
      "--lb-radius-xl": "0px",
      "--lb-radius-2xl": "0px",
      "--lb-radius-3xl": "0px",
      // 真圆变量：直角档下头像/开关/胶囊也要变方
      "--lb-radius-full": "0px",
    });
    expect(radiusVars(0)["--lb-radius-3xl"]).toBe("48px");
    // 默认档写出去的像素值与 13.2.1 逐项相同
    expect(radiusVars(60)["--lb-radius-sm"]).toBe("2px");
    expect(radiusVars(60)["--lb-radius-lg"]).toBe("8px");
    expect(radiusVars(60)["--lb-radius-3xl"]).toBe("24px");
  });

  it("真圆变量只有两态：lg > 0 → 9999px，lg = 0 → 0px", () => {
    // 真圆只有"圆/方"两种有意义的状态，中间档位不插值
    for (const v of [0, 30, 60, 80, 95, 97]) expect(radiusVars(v)["--lb-radius-full"]).toBe("9999px");
    for (const v of [98, 99, 100]) expect(radiusVars(v)["--lb-radius-full"]).toBe("0px");
    // 切换点严格跟着 lg 是否归零走
    for (let v = 0; v <= 100; v++) {
      expect(radiusVars(v)["--lb-radius-full"]).toBe(radiusScale(v).lg > 0 ? "9999px" : "0px");
    }
  });
});

describe("迁移与解析", () => {
  it("旧五档映射表固定：sharp=100 small=80 standard=60 large=30 xlarge=0", () => {
    expect(LEGACY_RADIUS_MAP).toEqual({ sharp: 100, small: 80, standard: 60, large: 30, xlarge: 0 });
    for (const [lv, v] of Object.entries(LEGACY_RADIUS_MAP)) {
      expect(parseRadiusValue(lv)).toBe(v);
      expect(isRadiusValue(v)).toBe(true);
    }
  });

  it("standard 档迁移到 60 后仍是 13.2.1 的圆角", () => {
    expect(radiusScale(LEGACY_RADIUS_MAP.standard)).toEqual({ sm: 2, base: 4, md: 6, lg: 8, xl: 12, "2xl": 16, "3xl": 24 });
  });

  it("认数字、数字字符串、带引号的存档", () => {
    expect(parseRadiusValue(42)).toBe(42);
    expect(parseRadiusValue(0)).toBe(0);
    expect(parseRadiusValue(100)).toBe(100);
    expect(parseRadiusValue("42")).toBe(42);
    expect(parseRadiusValue('"42"')).toBe(42);
    expect(parseRadiusValue(" 100 ")).toBe(100);
  });

  it("非法存档一律返回 null，不猜", () => {
    expect(parseRadiusValue("")).toBeNull();
    expect(parseRadiusValue("banana")).toBeNull();
    expect(parseRadiusValue("-5")).toBeNull();
    expect(parseRadiusValue("101")).toBeNull();
    expect(parseRadiusValue("42.5")).toBeNull();
    expect(parseRadiusValue(101)).toBeNull();
    expect(parseRadiusValue(null)).toBeNull();
    expect(parseRadiusValue(undefined)).toBeNull();
  });
});

describe("风格默认值", () => {
  it("八种风格（含 nova）默认都是 60", () => {
    const styles = ["classic", "dock", "console", "mosaic", "paper", "glass", "prism", "nova"];
    for (const s of styles) {
      expect(STYLE_DEFAULT_RADIUS[s]).toBe(60);
      expect(defaultRadiusForStyle(s)).toBe(60);
    }
  });

  it("未知风格 / 空值回落 60", () => {
    expect(defaultRadiusForStyle("nope")).toBe(FALLBACK_RADIUS);
    expect(defaultRadiusForStyle(null)).toBe(FALLBACK_RADIUS);
    expect(defaultRadiusForStyle(undefined)).toBe(FALLBACK_RADIUS);
    expect(FALLBACK_RADIUS).toBe(60);
  });
});

describe("readRadiusState", () => {
  it("没存过 → 默认 60，未自定义", () => {
    stubEnv("dock");
    expect(readRadiusState()).toEqual({ value: 60, custom: false });
  });

  it("没存过且拿不到风格 → 仍是 60", () => {
    stubEnv();
    expect(readRadiusState()).toEqual({ value: 60, custom: false });
  });

  it("拖过 → 用用户值，不再跟随风格", () => {
    stubEnv("dock");
    ls.set(RADIUS_CUSTOM_KEY, "1");
    ls.set(RADIUS_KEY, "20");
    expect(readRadiusState()).toEqual({ value: 20, custom: true });
  });

  it("老用户存档迁移：五档字符串不丢，custom 标记保留", () => {
    stubEnv();
    for (const [lv, v] of Object.entries(LEGACY_RADIUS_MAP)) {
      ls.clear();
      ls.set(RADIUS_CUSTOM_KEY, "1");
      ls.set(RADIUS_KEY, lv);
      expect(readRadiusState()).toEqual({ value: v, custom: true });
    }
  });

  it("拖成恰好等于默认值也算亲手拖过（靠独立标记区分）", () => {
    stubEnv("dock");
    ls.set(RADIUS_CUSTOM_KEY, "1");
    ls.set(RADIUS_KEY, "60");
    expect(readRadiusState()).toEqual({ value: 60, custom: true });
  });

  it("custom=1 但存的是脏值 → 回落默认 60", () => {
    stubEnv("console");
    ls.set(RADIUS_CUSTOM_KEY, "1");
    ls.set(RADIUS_KEY, "banana");
    expect(readRadiusState()).toEqual({ value: 60, custom: false });
  });

  it("custom=0 → 忽略存着的值", () => {
    stubEnv("paper");
    ls.set(RADIUS_CUSTOM_KEY, "0");
    ls.set(RADIUS_KEY, "0");
    expect(readRadiusState()).toEqual({ value: 60, custom: false });
  });

  it("localStorage 不可用时不抛错，回落默认 60", () => {
    stubEnv("mosaic");
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
    });
    expect(readRadiusState()).toEqual({ value: 60, custom: false });
  });
});

describe("applyRadiusValue", () => {
  it("写 data-radius 与七个 CSS 变量", () => {
    const root = stubEnv();
    applyRadiusValue(0);
    expect(root.dataset.radius).toBe("0");
    expect(root.vars.get("--lb-radius-lg")).toBe("16px");
    expect(root.vars.get("--lb-radius-3xl")).toBe("48px");
  });

  it("默认 60 → 七个变量正是 13.2.1 的圆角，真圆保持 9999px", () => {
    const root = stubEnv();
    applyRadiusValue(RADIUS_DEFAULT);
    expect(root.dataset.radius).toBe("60");
    expect([...RADIUS_VAR_KEYS].map((k) => root.vars.get(`--lb-radius-${k}`))).toEqual([
      "2px",
      "4px",
      "6px",
      "8px",
      "12px",
      "16px",
      "24px",
    ]);
    expect(root.vars.get("--lb-radius-full")).toBe("9999px");
  });

  it("100 → data-radius 与全部变量归零", () => {
    const root = stubEnv();
    applyRadiusValue(100);
    expect(root.dataset.radius).toBe("100");
    for (const k of RADIUS_VAR_KEYS) expect(root.vars.get(`--lb-radius-${k}`)).toBe("0px");
    expect(root.vars.get("--lb-radius-full")).toBe("0px");
  });

  it("非法值回落 60，不写脏值", () => {
    const root = stubEnv();
    applyRadiusValue("banana" as never);
    expect(root.dataset.radius).toBe("60");
    expect(root.vars.get("--lb-radius-lg")).toBe("8px");
    applyRadiusValue(NaN);
    expect(root.dataset.radius).toBe("60");
  });

  it("越界值被夹住", () => {
    const root = stubEnv();
    applyRadiusValue(999);
    expect(root.dataset.radius).toBe("100");
    applyRadiusValue(-999);
    expect(root.dataset.radius).toBe("0");
  });

  it("没有 document 时静默返回", () => {
    vi.stubGlobal("document", undefined);
    expect(() => applyRadiusValue(30)).not.toThrow();
  });
});
