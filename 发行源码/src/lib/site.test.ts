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
  requestBoxOnce,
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
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("BOX_BASES / boxUrl", () => {
  it("443 主口 + 1314 备用口；boxUrl 固定用主域名拼接", () => {
    // v13.2.0 实测校正：2053 从未在服务器防火墙放行（ECONNREFUSED），
    // 8445 已降级为 301 旧兼容口，因此主口改为 443（不带端口）、备用口为 1314。
    expect(BOX_BASES).toEqual(["https://box.lunath.cn", "https://box.lunath.cn:1314"]);
    expect(boxUrl("/download")).toBe("https://box.lunath.cn/download");
    expect(boxUrl("")).toBe("https://box.lunath.cn");
  });
});

describe("fetchBox", () => {
  it("基址成功即返回，记录来源，并把 init 透传给 fetch", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => fakeRes(true, 200));
    vi.stubGlobal("fetch", fetchMock);
    const init = { cache: "no-store" as RequestCache };
    const res = await fetchBox("k-ok", "/config/a.json", init);

    expect(res?.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://box.lunath.cn/config/a.json");
    expect(fetchMock.mock.calls[0][1]).toMatchObject(init);

    const st = boxStatus("k-ok");
    expect(st).toMatchObject({ key: "k-ok", ok: true, base: BOX_BASES[0], error: "" });
    expect(st!.at).toBeGreaterThan(0);
    expect(boxStatus("never-seen")).toBeUndefined();
  });

  it("网络错误时返回 null，error 记为失败原因", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("dns fail"); }));
    expect(await fetchBox("k-err", "/x")).toBeNull();
    const st = boxStatus("k-err")!;
    // 原始错误（dns fail / os error 11001 这类）只进 console.debug，状态里只留短中文
    expect(st).toMatchObject({ ok: false, base: "", error: "网络不可用" });
  });

  it("HTTP 非 2xx 时返回 null，error 记为状态码", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => fakeRes(false, 500)));
    expect(await fetchBox("k-500", "/x")).toBeNull();
    expect(boxStatus("k-500")!).toMatchObject({ ok: false, base: "", error: "HTTP 500" });
  });

  it("AbortError 归类为“请求超时”，其余网络错误统一成“网络不可用”", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw abort; }));
    await fetchBox("k-abort", "/x");
    expect(boxStatus("k-abort")!.error).toBe("请求超时");

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("boom"); }));
    await fetchBox("k-boom", "/x");
    expect(boxStatus("k-boom")!.error).toBe("网络不可用");
  });

  it("演示构建：官方配置走同源 fetch（不跨域），云更新接口不联网", async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      // 同源站点根的 /config/*.json
      if (String(url) === "/config/site.json") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ home_background_url: "", startup_background_url: "", background_images: ["https://x/a.webp"] }),
          text: async () => "{}",
        } as unknown as Response;
      }
      throw new Error("演示构建不应发起该请求: " + String(url));
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("VITE_DEMO_BUILD", "true");
    vi.resetModules();
    const demo = await import("./site");

    const cfg = await demo.fetchBox("site", "/config/site.json");
    expect(cfg).not.toBeNull();
    expect((await cfg!.json()).background_images).toEqual(["https://x/a.webp"]);
    // 同源绝对路径：站点根，不带 /demo 前缀
    expect(fetchMock.mock.calls[0][0]).toBe("/config/site.json");

    // 云更新接口：返回"当前版本"，且完全不发请求
    const rel = await demo.fetchBox("update", "/api/releases/latest");
    expect(rel).not.toBeNull();
    const tag = (await rel!.json()).tag_name;
    expect(tag).toMatch(/^v\d+\.\d+\.\d+$/);
    // 云更新请求不落到 fetch 上
    expect(fetchMock.mock.calls.every((c) => String(c[0]) !== "/api/releases/latest")).toBe(true);

    vi.unstubAllEnvs();
  });

  it("演示构建：显式业务接口返回固定数据，未命中接口返回 null 交给兜底", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("不应发起请求"); }));
    vi.stubEnv("VITE_DEMO_BUILD", "true");
    vi.resetModules();
    const demo = await import("./site");

    const res = await demo.fetchBox("whatever", "/api/loadouts");
    expect(res).not.toBeNull();
    expect((await res!.json()).total).toBe(3);
    // 未知接口不再伪造万能对象，返回 null 让调用方明确走内置兜底。
    expect(await demo.fetchBox("missing", "/api/not-mocked")).toBeNull();

    vi.unstubAllEnvs();
  });

  it("演示构建：同源配置拉取失败时回退 null（调用方走内置兜底），不抛错", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("VITE_DEMO_BUILD", "true");
    vi.resetModules();
    const demo = await import("./site");

    expect(await demo.fetchBox("site", "/config/site.json")).toBeNull();
    const st = demo.boxStatus("site")!;
    expect(st.ok).toBe(false);
    // 界面只看得到短中文，不带原始错误
    expect(st.error).toBe("暂时没连上服务器");

    vi.unstubAllEnvs();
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

describe("requestBoxOnce", () => {
  it("反馈等非幂等提交只请求主域一次，不重试也不切备用口", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => fakeRes(true, 200));
    vi.stubGlobal("fetch", fetchMock);

    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "x" }),
    };
    const res = await requestBoxOnce("/api/feedback", init);

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://box.lunath.cn/api/feedback");
    expect(fetchMock.mock.calls[0][1]).toMatchObject(init);
  });

  it("演示构建：反馈提交走本地 mock，不向真实站点发请求", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("演示构建不应发起网络请求");
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("VITE_DEMO_BUILD", "true");
    vi.resetModules();
    const demo = await import("./site");

    const res = await demo.requestBoxOnce("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "演示反馈" }),
    });
    expect(res.ok).toBe(true);
    expect(await res.json()).toEqual({ ok: true, id: 1001 });
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});

describe("remoteSource", () => {
  it("命中记录；10 秒内走缓存只 invoke 一次；invoke 抛错/非数组都返回 null", async () => {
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

  it("已连接拼 域名 · 时间，未连接给原因", () => {
    expect(sourceLine({ ok: true, base: "https://box.lunath.cn", at: atMs })).toBe(
      "来自 https://box.lunath.cn · 09:05"
    );
    expect(sourceLine({ ok: true, host: "h", at: 0 })).toBe("来自 h");
    // base 优先于 host
    expect(sourceLine({ ok: true, base: "B", host: "H", at: 0 })).toBe("来自 B");
    // 未连接时不带任何原始错误文本（以前会把 reqwest / DNS 报错直接拼上来）
    expect(sourceLine({ ok: false, error: "请求超时" })).toBe("没连上服务器");
    expect(sourceLine({ ok: false })).toBe("没连上服务器");
    // 连上了但没有来源域名：整行留空，不渲染孤零零的"来自 "
    expect(sourceLine({ ok: true }) ).toBe("");
    expect(sourceLine({ ok: true, error: "ignore me" })).toBe("");
  });
});

describe("announcementSourceLine", () => {
  const atMs = new Date(2024, 0, 2, 9, 5).getTime();

  it("缓存/陈旧/无缓存/正常四种来源说明", () => {
    expect(
      announcementSourceLine({
        source: "cache", stale: false, host: "",
        fetched_at_ms: atMs, error: "timeout",
      })
    ).toBe("显示 2024-01-02 09:05的缓存内容（暂时没连上服务器）");

    expect(
      announcementSourceLine({
        source: "server", stale: true, host: "h",
        fetched_at_ms: atMs, error: "",
      })
    ).toBe("显示 2024-01-02 09:05的缓存内容（暂时没连上服务器）");

    expect(
      announcementSourceLine({
        source: "none", stale: false, host: "",
        fetched_at_ms: 0, error: "econnrefused",
      })
    ).toBe("暂时没连上服务器");

    expect(
      announcementSourceLine({
        source: "server", stale: false, host: "box.lunath.cn",
        fetched_at_ms: atMs, error: "",
      })
    ).toBe("来自 box.lunath.cn · 09:05");
  });
});
