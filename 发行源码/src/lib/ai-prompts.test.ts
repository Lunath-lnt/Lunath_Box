import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ state: { fetchBox: vi.fn() } }));

vi.mock("@/lib/site", () => ({
  fetchBox: (...args: unknown[]) => h.state.fetchBox(...args),
}));

import bundled from "@/assets/ai-prompts.json";
import { bundledState, callsToday, addCallToday } from "./ai-prompts";

/** loadPromptLibrary 有 5 分钟模块级缓存，逐用例重置模块 */
async function fresh() {
  vi.resetModules();
  return await import("./ai-prompts");
}

function jsonRes(body: unknown): Response {
  return { json: async () => body } as unknown as Response;
}

const SERVER_LIB = {
  version: "9.9.9",
  negativeDefaults: { 通用: "bad" },
  categories: [{ id: "c1", name: "C", desc: "", items: [{ id: "i1", name: "n", prompt: "p", size: "2K", ratio: "1:1" }] }],
  policy: { enabled: false, maxPerDay: 3 },
};

let mem: Map<string, string>;

beforeEach(() => {
  h.state.fetchBox.mockReset();
  mem = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => {
      mem.set(k, String(v));
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("bundledState", () => {
  it("内置兜底库标记 online=false，policy 直接取内置的", () => {
    const s = bundledState();
    expect(s.online).toBe(false);
    expect(s.lib).toBe(bundled);
    expect(s.lib.version).toBe("1.0.0");
    expect(s.policy.enabled).toBe(true);
    expect(s.policy.defaultSize).toBe("2K");
    expect(s.policy.maxPerDay).toBe(0);
  });
});

describe("loadPromptLibrary", () => {
  it("服务器结构合法时采用服务器库，online=true，并带 10 分钟粒度的版本串", async () => {
    h.state.fetchBox.mockResolvedValue(jsonRes(SERVER_LIB));
    const mod = await fresh();
    const s = await mod.loadPromptLibrary();

    expect(s.online).toBe(true);
    expect(s.lib).toEqual(SERVER_LIB);
    expect(s.policy).toEqual({ enabled: false, maxPerDay: 3 });

    const [key, path, init] = h.state.fetchBox.mock.calls[0];
    expect(key).toBe("ai_prompts");
    expect(path).toMatch(/^\/config\/ai_prompts\.json\?v=\d+$/);
    expect(init).toEqual({ cache: "no-store" });
  });

  it("服务器结构不合法（无 categories / 条目缺 prompt / 缺 negativeDefaults）一律回退内置", async () => {
    const bad: unknown[] = [
      { categories: [], negativeDefaults: {} },
      { categories: [{ id: "c", items: [{ id: "i1" }] }], negativeDefaults: {} },
      { categories: [{ id: "c", items: [{ id: "i1", prompt: "p" }] }] },
      { categories: "nope", negativeDefaults: {} },
    ];
    for (const body of bad) {
      h.state.fetchBox.mockResolvedValue(jsonRes(body));
      const mod = await fresh();
      const s = await mod.loadPromptLibrary();
      expect(s.online).toBe(false);
      expect(s.lib).toEqual(bundled);
    }
  });

  it("fetchBox 返回 null / 请求抛错 / json 解析抛错都回退内置库", async () => {
    h.state.fetchBox.mockResolvedValue(null);
    let mod = await fresh();
    expect((await mod.loadPromptLibrary()).online).toBe(false);

    h.state.fetchBox.mockRejectedValue(new Error("net"));
    mod = await fresh();
    expect((await mod.loadPromptLibrary()).online).toBe(false);

    h.state.fetchBox.mockResolvedValue({
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    mod = await fresh();
    expect((await mod.loadPromptLibrary()).online).toBe(false);
  });

  it("5 分钟内命中缓存；force 重新请求；之后失败仍返回上次成功的库", async () => {
    h.state.fetchBox.mockResolvedValue(jsonRes(SERVER_LIB));
    const mod = await fresh();

    expect((await mod.loadPromptLibrary()).online).toBe(true);
    await mod.loadPromptLibrary();
    expect(h.state.fetchBox).toHaveBeenCalledTimes(1);

    await mod.loadPromptLibrary(true);
    expect(h.state.fetchBox).toHaveBeenCalledTimes(2);

    h.state.fetchBox.mockResolvedValue(null);
    const again = await mod.loadPromptLibrary(true);
    expect(again.online).toBe(true);
    expect(again.lib).toEqual(SERVER_LIB);
  });
});

describe("callsToday / addCallToday", () => {
  it("按自然日 key 读写计数，非法值按 0", () => {
    const key = `agnes_calls_${new Date().toISOString().slice(0, 10)}`;
    expect(callsToday()).toBe(0);
    expect(addCallToday()).toBe(1);
    expect(callsToday()).toBe(1);
    expect(addCallToday()).toBe(2);
    expect(mem.get(key)).toBe("2");

    mem.set(key, "abc");
    expect(callsToday()).toBe(0);
    mem.set(key, "7");
    expect(callsToday()).toBe(7);
    expect(addCallToday()).toBe(8);
  });
});