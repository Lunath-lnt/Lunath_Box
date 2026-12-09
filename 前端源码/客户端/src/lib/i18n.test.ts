import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import en from "@/locales/en.json";

const STORAGE_KEY = "i18nextLng";

/** i18next / react-i18next / tauri 全部替换成可观测的假实现，只测纯逻辑与常量映射 */
interface CapturedInitOptions {
  lng?: string;
  fallbackLng?: unknown;
  supportedLngs?: unknown;
  resources: Record<string, { translation: unknown }>;
  interpolation: { escapeValue?: boolean };
}

type FakeI18n = {
  use: () => FakeI18n;
  init: (opts: CapturedInitOptions) => Promise<FakeI18n>;
  on: (ev: string, cb: (lng: string) => void) => FakeI18n;
};

const h = vi.hoisted(() => {
  const state = {
    initCalls: [] as CapturedInitOptions[],
    onEvents: [] as string[],
    onHandlers: {} as Record<string, (lng: string) => void>,
    invoke: vi.fn(),
  };
  const fake: FakeI18n = {
    use: () => fake,
    init: (opts) => {
      state.initCalls.push(opts);
      return Promise.resolve(fake);
    },
    on: (ev, cb) => {
      state.onEvents.push(ev);
      state.onHandlers[ev] = cb;
      return fake;
    },
  };
  return { state, fake };
});

vi.mock("i18next", () => ({ default: h.fake }));
vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init: () => {} } }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => h.state.invoke(...args),
}));

let mem: Map<string, string>;

/** 重新加载 i18n 模块（模块在求值时就会启动 initI18n），等 init 被调用后再断言 */
async function load(opts: { systemLocale?: string; stored?: string; pendingInvoke?: boolean } = {}) {
  vi.resetModules();
  h.state.initCalls.length = 0;
  h.state.onEvents.length = 0;
  h.state.onHandlers = {};
  h.state.invoke.mockReset();
  if (opts.pendingInvoke) {
    h.state.invoke.mockImplementation(() => new Promise(() => {}));
  } else if (opts.systemLocale !== undefined) {
    h.state.invoke.mockResolvedValue(opts.systemLocale);
  } else {
    h.state.invoke.mockRejectedValue(new Error("no tauri"));
  }
  mem = new Map();
  if (opts.stored !== undefined) mem.set(STORAGE_KEY, opts.stored);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => {
      mem.set(k, String(v));
    },
  });
  const mod = await import("./i18n");
  await vi.waitFor(() => expect(h.state.initCalls.length).toBe(1), { timeout: 3000 });
  return mod;
}

beforeEach(() => {
  h.state.invoke.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("系统语言 → 应用语言映射", () => {
  it("zh-Hant 映射为 zh-TW；无本地记录时选择记为「跟随系统」", async () => {
    const mod = await load({ systemLocale: "zh-Hant" });
    expect(h.state.initCalls[0].lng).toBe("zh-TW");
    expect(mem.get(STORAGE_KEY)).toBe("system");
    expect(mod.default).toBe(h.fake);
  });

  it("zh-Hans / en / ja 各自正确映射（仅四种内置语言）", async () => {
    const cases: Array<[string, string]> = [
      ["zh-Hans", "zh"],
      ["en", "en"],
      ["ja", "ja"],
    ];
    for (const [sys, expected] of cases) {
      await load({ systemLocale: sys });
      expect(h.state.initCalls[0].lng).toBe(expected);
    }
  });

  it("未收录的系统语言与 invoke 失败都回退到 zh，选择记为跟随系统", async () => {
    await load({ systemLocale: "es" });
    expect(h.state.initCalls[0].lng).toBe("zh");
    expect(mem.get(STORAGE_KEY)).toBe("system");

    // 非 Tauri 环境：invoke 直接 reject
    await load();
    expect(h.state.initCalls[0].lng).toBe("zh");
    expect(mem.get(STORAGE_KEY)).toBe("system");
    expect(h.state.invoke).toHaveBeenCalledWith("get_system_locale");
  });

  it("已有本地记录时不再询问系统语言", async () => {
    await load({ stored: "ja", systemLocale: "de" });
    expect(h.state.initCalls[0].lng).toBe("ja");
    expect(h.state.invoke).not.toHaveBeenCalled();
    expect(mem.get(STORAGE_KEY)).toBe("ja");
  });

  it("本地记录为「跟随系统」时按当前系统语言解析", async () => {
    await load({ stored: "system", systemLocale: "ja" });
    expect(h.state.initCalls[0].lng).toBe("ja");
    expect(mem.get(STORAGE_KEY)).toBe("system");
  });

  it("系统语言 IPC 永不返回时，仍在有限时间内用中文放行启动", async () => {
    await load({ pendingInvoke: true });
    expect(h.state.initCalls[0].lng).toBe("zh");
    expect(h.state.invoke).toHaveBeenCalledWith("get_system_locale");
  });
});

describe("init 选项与语言切换", () => {
  it("首屏只注入当前语言资源，fallbackLng/supportedLngs/escapeValue 正确", async () => {
    await load({ stored: "en" });
    const opts = h.state.initCalls[0];

    // 首屏只为当前语言分配资源；其它语言由 localeLoaders 按需加载，
    // 避免把不使用的翻译包塞进启动路径。
    expect(Object.keys(opts.resources)).toEqual(["en"]);
    expect(opts.resources.en.translation).toEqual(en);

    expect(opts.fallbackLng).toBe("zh");
    expect(opts.supportedLngs).toEqual(["zh", "en", "zh-TW", "ja"]);
    expect(opts.interpolation.escapeValue).toBe(false);
    expect(opts.lng).toBe("en");
  });

  it("内置语言清单为中文、繁中、日语、英语四种", async () => {
    const mod = await load({ stored: "zh-TW" });
    expect(mod.BUILTIN_LANGS).toEqual(["zh", "en", "zh-TW", "ja"]);
    expect(mod.SYSTEM_LANG).toBe("system");
    expect(h.state.initCalls[0].lng).toBe("zh-TW");
  });
});
