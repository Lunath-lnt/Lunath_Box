import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import zh from "@/locales/zh.json";
import en from "@/locales/en.json";
import zhTW from "@/locales/zh-TW.json";
import fr from "@/locales/fr.json";
import ja from "@/locales/ja.json";
import de from "@/locales/de.json";

const STORAGE_KEY = "i18nextLng";

/** i18next / react-i18next / tauri 全部替换成可观测的假实现，只测纯逻辑与常量映射 */
const h = vi.hoisted(() => {
  const state = {
    initCalls: [] as any[],
    onEvents: [] as string[],
    onHandlers: {} as Record<string, (lng: string) => void>,
    invoke: vi.fn(),
  };
  const fake: any = {};
  fake.use = () => fake;
  fake.init = (opts: any) => {
    state.initCalls.push(opts);
    return Promise.resolve(fake);
  };
  fake.on = (ev: string, cb: (lng: string) => void) => {
    state.onEvents.push(ev);
    state.onHandlers[ev] = cb;
    return fake;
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
async function load(opts: { systemLocale?: string; stored?: string } = {}) {
  vi.resetModules();
  h.state.initCalls.length = 0;
  h.state.onEvents.length = 0;
  h.state.onHandlers = {};
  h.state.invoke.mockReset();
  if (opts.systemLocale !== undefined) {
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
  await vi.waitFor(() => expect(h.state.initCalls.length).toBe(1));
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
  it("zh-Hant 映射为 zh-TW，并写回 localStorage", async () => {
    const mod = await load({ systemLocale: "zh-Hant" });
    expect(h.state.initCalls[0].lng).toBe("zh-TW");
    expect(mem.get(STORAGE_KEY)).toBe("zh-TW");
    expect(mod.default).toBe(h.fake);
  });

  it("zh-Hans / fr / ja / de 各自正确映射", async () => {
    const cases: Array<[string, string]> = [
      ["zh-Hans", "zh"],
      ["fr", "fr"],
      ["ja", "ja"],
      ["de", "de"],
    ];
    for (const [sys, expected] of cases) {
      await load({ systemLocale: sys });
      expect(h.state.initCalls[0].lng).toBe(expected);
    }
  });

  it("未收录的系统语言与 invoke 失败都回退到 zh", async () => {
    await load({ systemLocale: "es" });
    expect(h.state.initCalls[0].lng).toBe("zh");

    // 非 Tauri 环境：invoke 直接 reject
    await load();
    expect(h.state.initCalls[0].lng).toBe("zh");
    expect(mem.get(STORAGE_KEY)).toBe("zh");
    expect(h.state.invoke).toHaveBeenCalledWith("get_system_locale");
  });

  it("已有本地记录时不再询问系统语言", async () => {
    await load({ stored: "ja", systemLocale: "de" });
    expect(h.state.initCalls[0].lng).toBe("ja");
    expect(h.state.invoke).not.toHaveBeenCalled();
    expect(mem.get(STORAGE_KEY)).toBe("ja");
  });
});

describe("init 选项与语言切换回调", () => {
  it("注入六种语言资源、fallbackLng/supportedLngs/escapeValue 正确，且切换语言会持久化", async () => {
    await load({ stored: "en" });
    const opts = h.state.initCalls[0];

    expect(Object.keys(opts.resources).sort()).toEqual(
      ["de", "en", "fr", "ja", "zh", "zh-TW"].sort()
    );
    // resetModules 会重新求值 JSON 模块，这里比结构而非同一引用
    expect(opts.resources.zh.translation).toEqual(zh);
    expect(opts.resources.en.translation).toEqual(en);
    expect(opts.resources["zh-TW"].translation).toEqual(zhTW);
    expect(opts.resources.fr.translation).toEqual(fr);
    expect(opts.resources.ja.translation).toEqual(ja);
    expect(opts.resources.de.translation).toEqual(de);

    expect(opts.fallbackLng).toBe("zh");
    expect(opts.supportedLngs).toEqual(["zh", "en", "zh-TW", "fr", "ja", "de"]);
    expect(opts.interpolation.escapeValue).toBe(false);
    expect(opts.lng).toBe("en");

    expect(h.state.onEvents).toContain("languageChanged");
    h.state.onHandlers.languageChanged("fr");
    expect(mem.get(STORAGE_KEY)).toBe("fr");
  });
});