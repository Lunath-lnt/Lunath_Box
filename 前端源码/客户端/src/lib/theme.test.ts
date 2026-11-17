import { describe, it, expect, vi, afterEach } from "vitest";
import theme, {
  LS_THEME_MODE,
  isThemeMode,
  readInitialThemeMode,
  systemPrefersDark,
  resolveScheme,
} from "./theme";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubStorage(map: Record<string, string> | "throws") {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => {
      if (map === "throws") throw new Error("storage disabled");
      return k in map ? map[k] : null;
    },
    setItem: () => {},
  });
}

describe("isThemeMode", () => {
  it("只接受 light / dark / system", () => {
    expect(LS_THEME_MODE).toBe("lunathbox-theme-mode");
    expect(isThemeMode("light")).toBe(true);
    expect(isThemeMode("dark")).toBe(true);
    expect(isThemeMode("system")).toBe(true);
  });

  it("大小写不同或非字符串一律拒绝", () => {
    expect(isThemeMode("Light")).toBe(false);
    expect(isThemeMode("auto")).toBe(false);
    expect(isThemeMode("")).toBe(false);
    expect(isThemeMode(null)).toBe(false);
    expect(isThemeMode(undefined)).toBe(false);
    expect(isThemeMode({ mode: "dark" })).toBe(false);
  });
});

describe("readInitialThemeMode", () => {
  it("读取持久化的合法值", () => {
    stubStorage({ [LS_THEME_MODE]: "dark" });
    expect(readInitialThemeMode()).toBe("dark");
    stubStorage({ [LS_THEME_MODE]: "light" });
    expect(readInitialThemeMode()).toBe("light");
  });

  it("无记录或值非法时默认跟随系统", () => {
    stubStorage({});
    expect(readInitialThemeMode()).toBe("system");
    stubStorage({ [LS_THEME_MODE]: "garbage" });
    expect(readInitialThemeMode()).toBe("system");
  });

  it("localStorage 不可用时也回落到 system", () => {
    stubStorage("throws");
    expect(readInitialThemeMode()).toBe("system");
  });
});

describe("systemPrefersDark", () => {
  it("跟随 matchMedia 的 matches", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    expect(systemPrefersDark()).toBe(true);
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    expect(systemPrefersDark()).toBe(false);
  });

  it("matchMedia 抛错或 window 缺失时返回 false", () => {
    vi.stubGlobal("window", {
      matchMedia: () => {
        throw new Error("unsupported");
      },
    });
    expect(systemPrefersDark()).toBe(false);
    vi.unstubAllGlobals(); // window 未定义
    expect(systemPrefersDark()).toBe(false);
  });
});

describe("resolveScheme", () => {
  it("light/dark 直通，system 依赖系统偏好", () => {
    expect(resolveScheme("light")).toBe("light");
    expect(resolveScheme("dark")).toBe("dark");
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    expect(resolveScheme("system")).toBe("dark");
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    expect(resolveScheme("system")).toBe("light");
  });
});

type ThemeView = {
  config: { initialColorMode: string; useSystemColorMode: boolean };
  colors: { brand: Record<string, string> };
  fonts: Record<string, string>;
  components: { Button: { baseStyle: { borderRadius: string; _active: { transform: string }; [key: string]: unknown } } };
};

describe("theme 对象", () => {
  it("首帧初始 colorMode 为 light（测试环境无系统深色偏好）", () => {
    const t = theme as unknown as ThemeView;
    expect(t.config.initialColorMode).toBe("light");
    expect(t.config.useSystemColorMode).toBe(false);
  });

  it("品牌色阶、字体栈、按钮圆角按配置注入", () => {
    const t = theme as unknown as ThemeView;
    expect(t.colors.brand[500]).toBe("#6366f1");
    expect(t.fonts.heading).toBe(
      'var(--app-font-family, system-ui), "Segoe UI", "Microsoft YaHei", sans-serif',
    );
    expect(t.components.Button.baseStyle.borderRadius).toBe("lg");
    expect(t.components.Button.baseStyle._active.transform).toBe("scale(0.97)");
  });
});
