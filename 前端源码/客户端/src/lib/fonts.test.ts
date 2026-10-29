import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ state: { get: vi.fn() } }));

vi.mock("@/lib/store", () => ({
  store: { get: (...args: unknown[]) => h.state.get(...args) },
}));

import { registerFontFace, ensureCustomFont } from "./fonts";

/** 记录被加入 document.fonts 的 FontFace */
let added: Array<{ family: string; source: string }>;
/** 下一次 FontFace.load() 是否抛错 */
let failLoad: boolean;

interface FakeFontFace {
  family: string;
  source: string;
  load(): Promise<FakeFontFace>;
}

beforeEach(() => {
  added = [];
  failLoad = false;
  const fonts = {
    add: (ff: FakeFontFace) => {
      added.push(ff);
    },
    [Symbol.iterator]: () => added[Symbol.iterator](),
  };
  vi.stubGlobal("document", { fonts });
  vi.stubGlobal(
    "FontFace",
    class implements FakeFontFace {
      family: string;
      source: string;
      constructor(family: string, source: string) {
        this.family = family;
        this.source = source;
      }
      async load() {
        if (failLoad) throw new Error("bad font data");
        return this;
      }
    }
  );
  h.state.get.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("registerFontFace", () => {
  it("按格式拼出 data:font URL 并加入 document.fonts", async () => {
    await registerFontFace("MyFont", "AAAA", "woff2");
    expect(added).toHaveLength(1);
    expect(added[0].family).toBe("MyFont");
    expect(added[0].source).toBe("url(data:font/woff2;base64,AAAA)");
  });

  it("format 为 opentype 时生成 data:font/opentype", async () => {
    await registerFontFace("Otf", "BBBB", "opentype");
    expect(added[0].source).toBe("url(data:font/opentype;base64,BBBB)");
  });

  it("加载失败时打印错误、不注册、也不向外抛", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    failLoad = true;
    await expect(registerFontFace("Bad", "ZZZ", "woff2")).resolves.toBeUndefined();
    expect(added).toHaveLength(0);
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).toContain("Bad");
  });
});

describe("ensureCustomFont", () => {
  it("空 value 与已注册字体都短路，不读 store", async () => {
    await ensureCustomFont("");
    expect(h.state.get).not.toHaveBeenCalled();

    await registerFontFace("F", "D", "woff2");
    expect(added).toHaveLength(1);
    await ensureCustomFont("F"); // 已在 document.fonts 中 → 短路
    expect(h.state.get).not.toHaveBeenCalled();
    expect(added).toHaveLength(1);
  });

  it("命中 store 记录则注册；未命中或非数组则不注册", async () => {
    h.state.get.mockResolvedValue([
      { value: "F", label: "F", data: "DDDD", format: "woff2" },
    ]);
    await ensureCustomFont("F");
    expect(h.state.get).toHaveBeenCalledWith("app-custom-fonts");
    expect(added).toHaveLength(1);
    expect(added[0].family).toBe("F");
    expect(added[0].source).toBe("url(data:font/woff2;base64,DDDD)");

    // 未命中
    h.state.get.mockResolvedValue([{ value: "X", label: "X", data: "d", format: "woff2" }]);
    await ensureCustomFont("G");
    expect(added).toHaveLength(1);

    // 非数组
    h.state.get.mockResolvedValue({ not: "array" });
    await ensureCustomFont("H");
    expect(added).toHaveLength(1);
  });

  it("store.get 抛错时打印错误且不向外抛", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    h.state.get.mockRejectedValue(new Error("no store"));
    await expect(ensureCustomFont("F")).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).toContain("F");
  });
});