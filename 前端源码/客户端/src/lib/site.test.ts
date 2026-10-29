import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ state: { invoke: vi.fn() } }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => h.state.invoke(...args),
}));

import {
  BOX_BASES,
  boxUrl,
  boxStatus,
  fetchBox,
  sourceLine,
  announcementSourceLine,
} from "./site";

/** 构造一个假的 Response */
function fakeRes(ok: boolean, status: number): Response {
  return { ok, status } as unknown as Response;
}

beforeEach(() => {
  h.state.invoke.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("BOX_BASES / boxUrl", () => {
  it("基址顺序为先 .cn 后 .top；boxUrl 固定用主域名拼接", () => {
    expect(BOX_BASES).toEqual(["https://box.lunath.cn", "https://box.lunath.top"]);
    expect(boxUrl("/download")).toBe("https://box.lunath.cn/download");
    expect(boxUrl("")).toBe("https://box.lunath.cn");
  });
});

describe("fetchBox", () => {
  it("首址成功即返回，记录来源，并把 init 透传给 fetch", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => fakeRes(true, 200));
    vi.stubGlobal("fetch", fetchMock);
    const init = { cache: "no-store" as RequestCache };
    const res = await fetchBox("k-ok", "/config/a.json", init);

    expect(res?.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://box.lunath.cn/config/a.json");
    expect(fetchMock.mock.calls[0][1]).toBe(init);

    const st = boxStatus("k-ok");
    expect(st).toMatchObject({ key: "k-ok", ok: true, base: BOX_BASES[0], error: "" });
    expect(st!.at).toBeGreaterThan(0);
    expect(boxStatus("never-seen")).toBeUndefined();
  });

  it("首址抛错后回退到 .top，并记录实际来源域名", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("dns fail"))
      .mockResolvedValueOnce(fakeRes(true, 200));
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchBox("k-fallback", "/x");

    expect(res).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const st = boxStatus("k-fallback")!;
    expect(st.ok).toBe(true);
    expect(st.base).toBe(BOX_BASES[1]);
  });

  it("两址都 500 时返回 null，error 记为最后一次失败原因", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => fakeRes(false, 500)));
    expect(await fetchBox("k-500", "/x")).toBeNull();
    const st = boxStatus("k-500")!;
    expect(st).toMatchObject({ ok: false, base: "", error: "HTTP 500" });

    // 先 404 再网络错误 → 取后面的 message
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(fakeRes(false, 404))
      .mockRejectedValueOnce(new Error("econnreset"));
    vi.stubGlobal("fetch", fetchMock);
    await fetchBox("k-mix", "/x");
    expect(boxStatus("k-mix")!.error).toBe("econnreset");
  });

  it("AbortError 归类为“请求超时”，普通错误保留 message", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw abort; }));
    await fetchBox("k-abort", "/x");
    expect(boxStatus("k-abort")!.error).toBe("请求超时");

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("boom"); }));
    await fetchBox("k-boom", "/x");
    expect(boxStatus("k-boom")!.error).toBe("boom");
  });

  it("成功后再次失败时保留上次成功时间戳（at 不被清零）", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => fakeRes(true, 200)));
    await fetchBox("k-keep", "/x");
    const okAt = boxStatus("k-keep")!.at;
    expect(okAt).toBeGreaterThan(0);

    vi.stubGlobal("fetch", vi.fn(async () => fakeRes(false, 503)));
    await fetchBox("k-keep", "/x");
    const st = boxStatus("k-keep")!;
    expect(st.ok).toBe(false);
    expect(st.at).toBe(okAt);
  });
});

describe("remoteSource", () => {
  it("命中记录；10 秒内走缓存只 invoke 一次；invoke 抛错/非数组都返回 null", async () => {
    // remoteSource 有 10 秒模块级缓存，逐场景重置模块拿干净的 rustCache
    let mod = await (async () => {
      vi.resetModules();
      return import("./site");
    })();
    h.state.invoke.mockResolvedValue([
      { name: "b", ok: false },
      { name: "cached", ok: true },
    ]);
    expect(await mod.remoteSource("b")).toMatchObject({ name: "b", ok: false });
    expect(await mod.remoteSource("b")).toMatchObject({ name: "b", ok: false });
    expect(await mod.remoteSource("missing")).toBeNull();
    expect(h.state.invoke).toHaveBeenCalledTimes(1);
    expect(h.state.invoke).toHaveBeenCalledWith("remote_sources");

    vi.resetModules();
    mod = await import("./site");
    h.state.invoke.mockRejectedValue(new Error("no tauri"));
    expect(await mod.remoteSource("x")).toBeNull();

    vi.resetModules();
    mod = await import("./site");
    h.state.invoke.mockResolvedValue({ not: "array" });
    expect(await mod.remoteSource("whatever")).toBeNull();
  });
});

describe("sourceLine", () => {
  const atMs = new Date(2024, 0, 1, 9, 5).getTime();

  it("已连接拼 域名 · 时间（含兜底标注），未连接给原因", () => {
    expect(sourceLine({ ok: true, base: "https://box.lunath.cn", at: atMs })).toBe(
      "来自 https://box.lunath.cn · 09:05"
    );
    expect(sourceLine({ ok: true, host: "h", at: 0 })).toBe("来自 h");
    expect(sourceLine({ ok: true, host: "h", at: atMs, fallback_used: true })).toBe(
      "来自 h · 09:05（旧域名兜底）"
    );
    // base 优先于 host
    expect(sourceLine({ ok: true, base: "B", host: "H", at: 0 })).toBe("来自 B");
    expect(sourceLine({ ok: false, error: "请求超时" })).toBe("没连上服务器：请求超时");
    expect(sourceLine({ ok: false })).toBe("没连上服务器");
  });
});

describe("announcementSourceLine", () => {
  const atMs = new Date(2024, 0, 2, 9, 5).getTime();

  it("缓存/陈旧/无缓存/正常四种来源说明", () => {
    expect(
      announcementSourceLine({
        source: "cache", stale: false, host: "", fallback_used: false,
        fetched_at_ms: atMs, error: "timeout",
      })
    ).toBe("显示 2024-01-02 09:05的缓存内容，没连上服务器：timeout");

    // stale=true 即使 source 是 server 也按缓存处理
    expect(
      announcementSourceLine({
        source: "server", stale: true, host: "h", fallback_used: false,
        fetched_at_ms: atMs, error: "",
      })
    ).toBe("显示 2024-01-02 09:05的缓存内容，没连上服务器");

    expect(
      announcementSourceLine({
        source: "none", stale: false, host: "", fallback_used: false,
        fetched_at_ms: 0, error: "econnrefused",
      })
    ).toBe("没有缓存，没连上服务器：econnrefused");

    expect(
      announcementSourceLine({
        source: "server", stale: false, host: "box.lunath.cn", fallback_used: true,
        fetched_at_ms: atMs, error: "",
      })
    ).toBe("来自 box.lunath.cn · 09:05（旧域名兜底）");
  });
});