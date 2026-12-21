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
    expect(res.host).toBe("box.lunath.cn");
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
        wechat_qr: "https://box.lunath.cn/downloads/media/wechat_qr_new.jpg",
        alipay_qr: "https://box.lunath.cn/downloads/media/alipay_qr_new.jpg",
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

describe("演示模式：关键页面 mock 与 Rust 返回形状一致", () => {
  it("设置/更新布尔命令返回 boolean，而不是被当成真值的对象", async () => {
    const mod = await demoModule();
    expect(mod.demoHandleIPC("check_lunathbox_auto_start")).toEqual({ handled: true, value: false });
    expect(mod.demoHandleIPC("check_pause_update_state")).toEqual({ handled: true, value: false });
    expect(mod.demoHandleIPC("check_defender_state")).toEqual({ handled: true, value: false });
    expect(mod.demoHandleIPC("get_lunathbox_auto_start_mode")).toEqual({ handled: true, value: "normal" });
  });

  it("游戏模式配置与状态字段和 Rust 结构对齐", async () => {
    const mod = await demoModule();
    expect(mod.demoHandleIPC("game_mode_get_config").value).toEqual({
      preset: "default",
      manual_enabled: false,
      auto_enabled: false,
      auto_preset: "default",
    });
    expect(mod.demoHandleIPC("game_mode_get_status").value).toMatchObject({
      preset: "default",
      effective_preset: "default",
      manual_enabled: false,
      auto_enabled: false,
      active: false,
      suppressed_count: 0,
      game_running: false,
    });
  });

  it("优化、驱动、壁纸、扩展、右键菜单与清理页面都有可用只读数据", async () => {
    const mod = await demoModule();
    expect(mod.demoHandleIPC("scan_registry_tweaks").value).toEqual([]);
    expect(mod.demoHandleIPC("get_game_env_tweaks").value).toHaveLength(8);
    expect(mod.demoHandleIPC("get_runtime_statuses").value).toHaveLength(3);
    expect(mod.demoHandleIPC("get_peripheral_status").value).toEqual({
      mouse_value: 38,
      keyboard_value: 18,
      mouse_queue_value: 18,
    });
    expect(mod.demoHandleIPC("check_vtx_virtualization_status").value).toMatchObject({
      hvci_key_exists: true,
      vbs_key_exists: true,
    });
    expect(mod.demoHandleIPC("is_nvidia_gpu").value).toBe(true);
    expect(mod.demoHandleIPC("fetch_nvidia_drivers").value).toHaveLength(1);
    expect(mod.demoHandleIPC("wallpaper_get_settings").value).toMatchObject({
      enabled: false,
      videoPath: "",
      fitMode: "cover",
    });
    expect(mod.demoHandleIPC("wallpaper_engine_running").value).toBe(false);
    expect(mod.demoHandleIPC("bridge_get_port").value).toBe(5216);
    expect(mod.demoHandleIPC("extension_policy_status").value).toMatchObject({
      extension_id: "demo-extension-id",
    });
    expect(mod.demoHandleIPC("guard_get_state").value).toMatchObject({
      running: false,
      settings: { enabled: false },
    });
    expect(mod.demoHandleIPC("get_screenshot_options").value).toMatchObject({ format: "png" });
  });

  it("Aurora 演示首页有真实形状的 30 分钟监控历史", async () => {
    const mod = await demoModule();
    const history = mod.demoHandleIPC("monitor_history").value as Array<{
      t: number;
      cpu: number;
      memPct: number;
      cpuTemp: number;
      gpuTemp: number;
      gpuUsage: number;
    }>;
    expect(history).toHaveLength(60);
    expect(history[0].t).toBeLessThan(history[history.length - 1].t);
    expect(history.every((row) => Number.isFinite(row.cpu) && row.cpu >= 0 && row.cpu <= 100)).toBe(
      true,
    );
    expect(history[0].cpu).toBeGreaterThan(history[history.length - 1].cpu);
  });

  it("反作弊优化、加速中心、文件工具箱、传感器与竖排悬浮窗都有可渲染只读数据", async () => {
    const mod = await demoModule();

    const groups = mod.demoHandleIPC("anticheat_get_groups").value as Array<{
      key: string;
      processes: string[];
    }>;
    expect(groups).toHaveLength(8);
    expect(groups[0]).toMatchObject({ key: "ace" });
    expect(groups[0].processes.length).toBeGreaterThan(0);
    expect(mod.demoHandleIPC("anticheat_get_auto_detect_status", { groupKey: "ace" }).value).toMatchObject({
      enabled: false,
      is_running: false,
      currently_optimized: [],
    });

    expect(mod.demoHandleIPC("boost_get_config").value).toMatchObject({
      suppressBackground: true,
      prioritizeGame: true,
      powerPlan: true,
    });
    expect(mod.demoHandleIPC("boost_status").value).toMatchObject({
      active: false,
      steps: [],
      gameExe: null,
    });
    const sessions = mod.demoHandleIPC("perf_list", { limit: 60 }).value as Array<{ stage: string }>;
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(sessions.some((session) => session.stage === "during")).toBe(true);
    expect(mod.demoHandleIPC("perf_state").value).toBeNull();
    expect(mod.demoHandleIPC("perf_driver_compare").value).toHaveLength(2);

    expect(mod.demoHandleIPC("filekit_hosts").value).toMatchObject({
      path: expect.stringContaining("hosts"),
      duplicates: [],
      writable: false,
    });
    expect(mod.demoHandleIPC("filekit_progress").value).toEqual({
      files: 0,
      bytes: 0,
      running: false,
    });
    expect(mod.demoHandleIPC("update_overlay_settings", { settings: {} }).value).toMatchObject({
      success: true,
    });
    expect(mod.demoHandleIPC("restore_filter_state", { displayIndex: null, autoApply: false }).value).toMatchObject({
      success: true,
      degraded: false,
    });

    const sensors = mod.demoHandleIPC("get_all_sensors").value as {
      updatedAt: string;
      sensors: Array<{ hardware: string; hardwareType: string; name: string; sensorType: string; value: number; unit?: string }>;
    };
    expect(Date.parse(sensors.updatedAt)).not.toBeNaN();
    expect(sensors.sensors.length).toBeGreaterThan(8);
    expect(sensors.sensors.every((sensor) => (
      typeof sensor.hardware === "string"
      && typeof sensor.hardwareType === "string"
      && typeof sensor.name === "string"
      && typeof sensor.sensorType === "string"
      && Number.isFinite(sensor.value)
    ))).toBe(true);

    const overlay = mod.demoHandleIPC("get_overlay_current_settings").value as {
      opacity: number;
      display_items: unknown[];
      custom_items: unknown[];
    };
    expect(overlay.opacity).toBe(200);
    expect(Array.isArray(overlay.display_items)).toBe(true);
    expect(Array.isArray(overlay.custom_items)).toBe(true);
  });

  it("未知命令不再返回万能空对象，未知 API 也不伪造成功响应", async () => {
    const mod = await demoModule();
    expect(mod.demoHandleIPC("definitely_not_a_command")).toEqual({ handled: false });
    expect(mod.demoReadOnlyMock("definitely_not_a_command")).toBeUndefined();
    expect(mod.demoHttpResponse("/api/definitely-not-real")).toBeNull();
    expect(mod.demoHttpResponse("/api/feedback")).not.toBeNull();
    expect(await mod.demoHttpResponse("/api/feedback")!.json()).toEqual({ ok: true, id: 1001 });
  });

  it("演示模式下明确的系统写操作会拒绝，而不是返回 null 假装成功", async () => {
    const mod = await demoModule();
    const res = mod.demoHandleIPC("hide_context_menu_item", { item: {} });
    expect(res.handled).toBe(true);
    await expect(res.value as Promise<unknown>).rejects.toThrow("在线演示模式");
    const prefixed = mod.demoHandleIPC("apply_registry_tweak", { name: "test" });
    expect(prefixed.handled).toBe(true);
    await expect(prefixed.value as Promise<unknown>).rejects.toThrow("在线演示模式");
  });
});
