import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ state: { invoke: vi.fn() } }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => h.state.invoke(...args),
}));

/** fetchSponsorQr 有进程内缓存，逐用例重置模块 */
async function fresh() {
  vi.resetModules();
  return await import("./sponsors");
}

const BUNDLED = { wechat: "/sponsor/wechat.png", alipay: "/sponsor/alipay.png" };

beforeEach(() => {
  h.state.invoke.mockReset();
});

afterEach(() => {
  vi.resetModules();
});

describe("fetchSponsorQr", () => {
  it("返回服务器配置的地址并裁掉首尾空白，缺失的一侧回退内置图", async () => {
    h.state.invoke.mockResolvedValue({ wechat_qr: "  /w.png ", alipay_qr: "" });
    const mod = await fresh();
    expect(await mod.fetchSponsorQr()).toEqual({ wechat: "/w.png", alipay: BUNDLED.alipay });
    expect(h.state.invoke).toHaveBeenCalledWith("get_sponsors");
    expect(h.state.invoke).toHaveBeenCalledTimes(1);
  });

  it("服务器无配置（空对象 / null）时两侧都用内置图", async () => {
    h.state.invoke.mockResolvedValue({});
    let mod = await fresh();
    expect(await mod.fetchSponsorQr()).toEqual(BUNDLED);

    h.state.invoke.mockResolvedValue(null);
    mod = await fresh();
    expect(await mod.fetchSponsorQr()).toEqual(BUNDLED);
  });

  it("invoke 抛错时回退内置图而不是破图占位", async () => {
    h.state.invoke.mockRejectedValue(new Error("no tauri"));
    const mod = await fresh();
    expect(await mod.fetchSponsorQr()).toEqual(BUNDLED);
  });

  it("进程内缓存：第二次调用不再 invoke，即使服务器值已变", async () => {
    h.state.invoke.mockResolvedValue({ wechat_qr: "/a.png", alipay_qr: "/b.png" });
    const mod = await fresh();
    expect(await mod.fetchSponsorQr()).toEqual({ wechat: "/a.png", alipay: "/b.png" });

    h.state.invoke.mockResolvedValue({ wechat_qr: "/c.png", alipay_qr: "/d.png" });
    expect(await mod.fetchSponsorQr()).toEqual({ wechat: "/a.png", alipay: "/b.png" });
    expect(h.state.invoke).toHaveBeenCalledTimes(1);
  });
});