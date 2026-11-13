import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// 演示模式判定走构建期标志 VITE_DEMO_BUILD
async function demoModule() {
  vi.resetModules();
  vi.stubEnv("VITE_DEMO_BUILD", "true");
  const mod = await import("./demo-mock");
  return mod;
}

beforeEach(() => {
  vi.stubEnv("VITE_DEMO_BUILD", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("演示模式：公告优先同源拉官方公告，拉不到回退内置", () => {
  it("同源拉到官方公告时用官方的，来源标成 server", async () => {
    const fetchMock = vi.fn(async (_url: unknown) => ({
      ok: true,
      status: 200,
      json: async () => ({
        version: 1,
        announce_list: [
          { title: "官方公告标题", content: "官方公告正文", important: true, create_time: "2026-11-12 10:00" },
        ],
      }),
      text: async () => "{}",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const mod = await demoModule();

    const res = await mod.demoAnnouncementsResponse();
    expect(res.announce_list.length).toBe(1);
    expect(res.announce_list[0].title).toBe("官方公告标题");
    expect(res.source).toBe("server");
    expect(res.host).toBe("lunath.top");
    // 同源绝对路径落在站点根，不带 /demo 前缀
    expect(fetchMock.mock.calls[0][0]).toBe("/config/notice.json");
  });

  it("官方公告为空时回退内置演示公告，且不谎称来自官网", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ version: 1, announce_list: [] }),
      text: async () => "{}",
    })));
    const mod = await demoModule();

    const res = await mod.demoAnnouncementsResponse();
    expect(res.announce_list.length).toBeGreaterThan(0);
    expect(res.source).toBe("demo");
    expect(res.host).toBe("");
  });

  it("拉取失败（离线/404）时回退内置演示公告，不抛错", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const mod = await demoModule();

    const res = await mod.demoAnnouncementsResponse();
    expect(res.announce_list.length).toBeGreaterThan(0);
    expect(res.source).toBe("demo");
  });
});

describe("演示模式：官方推荐 / 赞助码同源拉取 + 回退", () => {
  it("官方推荐拉到就用官方的，拉不到回退内置列表", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ items: [{ name: "官方工具", desc: "d", icon: "i", url: "https://x/", cat: "network" }] }),
      text: async () => "{}",
    })));
    const mod = await demoModule();
    const list = await mod.demoRecommendationsResponse();
    expect(list.length).toBe(1);
    expect(list[0].name).toBe("官方工具");
  });

  it("赞助码：拉到官方地址就用官方地址，拉不到回退内置（前端再用随包内置图）", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        update_time: "2026-11-12",
        list: [{ name: "赞助者", amount: "10元" }],
        wechat_qr: "https://lunath.top:8445/downloads/media/wechat_qr_new.jpg",
        alipay_qr: "https://lunath.top:8445/downloads/media/alipay_qr_new.jpg",
      }),
      text: async () => "{}",
    })));
    const mod = await demoModule();
    const s = await mod.demoSponsorsResponse();
    expect(s.list.length).toBe(1);
    expect(s.total_amount).toBe("10");
    expect(s.wechat_qr).toContain("wechat_qr_new.jpg");
  });
});

describe("演示模式：云更新彻底关闭", () => {
  it("/api/releases/latest 返回当前版本，比较结果恒为“无更新”", async () => {
    const mod = await demoModule();
    const res = mod.demoHttpResponse("/api/releases/latest");
    expect(res).not.toBeNull();
    const data = await res!.json();
    const pkg = (await import("../../package.json")).default;
    expect(data.tag_name).toBe(`v${pkg.version}`);
    // 演示站不应有可下载资产：界面不会渲染下载按钮
    expect(data.assets).toEqual([]);
  });

  it("update_advisor_scan 报“已是最新”，字段名与 Rust camelCase 对齐", async () => {
    const mod = await demoModule();
    const res = mod.demoHandleIPC("update_advisor_scan");
    expect(res.handled).toBe(true);
    // demoHandleIPC 的 value 是 unknown：这里收窄成演示站的更新建议结构再断言
    const advice = (await res.value) as {
      appVersion: string;
      appLatest: string | null;
      appHasUpdate: boolean;
      gpuHasUpdate: boolean;
      notes: string[];
    };
    expect(advice.appHasUpdate).toBe(false);
    expect(advice.gpuHasUpdate).toBe(false);
    expect(advice.appVersion).toBe(advice.appLatest);
    expect(advice.notes.join(" ")).toContain("已是最新");
  });

  it("check_update_and_show / download_update 被拦截，演示站不会弹更新窗", async () => {
    const mod = await demoModule();
    expect(mod.demoHandleIPC("check_update_and_show").value).toBeNull();
    expect(mod.demoHandleIPC("download_update").value).toBeNull();
    expect(mod.demoHandleIPC("install_update").value).toBeNull();
  });
});
