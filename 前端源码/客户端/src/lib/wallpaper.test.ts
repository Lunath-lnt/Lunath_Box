import { describe, it, expect, vi, beforeEach } from "vitest";

// wallpaper.ts 的纯函数（策略决策/低功耗帧率/字节格式化）直接测；8 个 invoke 包装
// 用 vi.hoisted + vi.mock("@tauri-apps/api/core") 断言命令名、参数与返回值透传，
// 并验证后端报错不被吞掉（与 download-history.test 同款 mock 方式）。

const h = vi.hoisted(() => ({ state: { invoke: vi.fn(), open: vi.fn() } }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => h.state.invoke(...args),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (...args: unknown[]) => h.state.open(...args),
}));

beforeEach(() => {
  h.state.invoke.mockReset();
  h.state.open.mockReset();
});

import {
  DEFAULT_WALLPAPER_SETTINGS,
  decidePolicyAction,
  effectiveFpsCap,
  formatBytes,
  getWallpaperSettings,
  saveWallpaperSettings,
  pickWallpaperVideo,
  prepareWallpaperVideo,
  cancelWallpaperVideoPreparation,
  openWallpaperEngine,
  closeWallpaperEngine,
  isWallpaperEngineRunning,
  wallpaperWindowReady,
  getWallpaperSystemState,
  type WallpaperSettings,
  type WallpaperSystemState,
} from "./wallpaper";

const settings = (over: Partial<WallpaperSettings> = {}): WallpaperSettings => ({
  ...DEFAULT_WALLPAPER_SETTINGS,
  ...over,
});

const state = (over: Partial<WallpaperSystemState> = {}): WallpaperSystemState => ({
  onBattery: false,
  sessionLocked: false,
  fullscreenApp: false,
  audioPlaying: false,
  ...over,
});

describe("DEFAULT_WALLPAPER_SETTINGS", () => {
  it("默认值契约：壁纸关闭、静音、自动清理类开关默认安全", () => {
    const d = DEFAULT_WALLPAPER_SETTINGS;
    expect(d.enabled).toBe(false);
    expect(d.videoPath).toBe("");
    expect(d.fpsCap).toBe(0); // 0 = 跟随原始帧率
    expect(d.muted).toBe(true);
    expect(d.fitMode).toBe("cover");
    expect(d.autostartWithApp).toBe(false);
    expect(d.keepAfterMainExit).toBe(false);
    expect(d.lowPower).toBe(false);
    expect(d.hardwareAccel).toBe(true);
    expect(d.lastExportDir).toBe("");
  });

  it("四条策略默认值：锁屏/全屏/电池暂停，有声音保持运行", () => {
    const d = DEFAULT_WALLPAPER_SETTINGS;
    expect(d.policyBattery).toBe("pause");
    expect(d.policyLocked).toBe("pause");
    expect(d.policyFullscreen).toBe("pause");
    expect(d.policyAudio).toBe("keep");
  });
});

describe("decidePolicyAction（优先级：锁屏 > 全屏 > 电池 > 有声音）", () => {
  it("无任何系统状态时保持运行", () => {
    expect(decidePolicyAction(state(), settings())).toBe("keep");
  });

  it("单项触发按对应策略动作执行", () => {
    expect(decidePolicyAction(state({ sessionLocked: true }), settings({ policyLocked: "stop" }))).toBe("stop");
    expect(decidePolicyAction(state({ fullscreenApp: true }), settings({ policyFullscreen: "stop" }))).toBe("stop");
    expect(decidePolicyAction(state({ onBattery: true }), settings({ policyBattery: "stop" }))).toBe("stop");
    expect(decidePolicyAction(state({ audioPlaying: true }), settings({ policyAudio: "pause" }))).toBe("pause");
  });

  it("多项同时触发时锁屏优先于其余三项", () => {
    const s = settings({ policyLocked: "stop", policyFullscreen: "pause", policyBattery: "pause", policyAudio: "pause" });
    expect(decidePolicyAction(state({ sessionLocked: true, fullscreenApp: true, onBattery: true, audioPlaying: true }), s)).toBe("stop");
  });

  it("无锁屏时全屏优先于电池与声音", () => {
    const s = settings({ policyFullscreen: "stop", policyBattery: "keep", policyAudio: "pause" });
    expect(decidePolicyAction(state({ fullscreenApp: true, onBattery: true, audioPlaying: true }), s)).toBe("stop");
  });

  it("无锁屏/全屏时电池优先于声音", () => {
    const s = settings({ policyBattery: "pause", policyAudio: "stop" });
    expect(decidePolicyAction(state({ onBattery: true, audioPlaying: true }), s)).toBe("pause");
  });

  it("高优先级条件的策略是 keep 时落到下一个条件（keep 不锁死决策）", () => {
    // 锁屏但策略 keep：不应返回 keep 了事，而应继续看全屏
    const s = settings({ policyLocked: "keep", policyFullscreen: "stop", policyBattery: "pause" });
    expect(decidePolicyAction(state({ sessionLocked: true, fullscreenApp: true, onBattery: true }), s)).toBe("stop");
  });

  it("全部条件触发但全部策略都是 keep 时保持运行", () => {
    const s = settings({ policyLocked: "keep", policyFullscreen: "keep", policyBattery: "keep", policyAudio: "keep" });
    expect(decidePolicyAction(state({ sessionLocked: true, fullscreenApp: true, onBattery: true, audioPlaying: true }), s)).toBe("keep");
  });

  it("条件成立但对应策略为 keep，且无更低优先级条件时返回 keep", () => {
    expect(decidePolicyAction(state({ audioPlaying: true }), settings({ policyAudio: "keep" }))).toBe("keep");
  });
});

describe("effectiveFpsCap（低功耗档压到 30 以内）", () => {
  it("非低功耗档原样返回设定值（含 0=跟随原始帧率）", () => {
    expect(effectiveFpsCap(settings({ lowPower: false, fpsCap: 0 }))).toBe(0);
    expect(effectiveFpsCap(settings({ lowPower: false, fpsCap: 24 }))).toBe(24);
    expect(effectiveFpsCap(settings({ lowPower: false, fpsCap: 144 }))).toBe(144);
  });

  it("低功耗档：高于 30 压到 30", () => {
    expect(effectiveFpsCap(settings({ lowPower: true, fpsCap: 60 }))).toBe(30);
    expect(effectiveFpsCap(settings({ lowPower: true, fpsCap: 144 }))).toBe(30);
  });

  it("低功耗档：30 以内保持不变（含恰好 30）", () => {
    expect(effectiveFpsCap(settings({ lowPower: true, fpsCap: 30 }))).toBe(30);
    expect(effectiveFpsCap(settings({ lowPower: true, fpsCap: 24 }))).toBe(24);
    expect(effectiveFpsCap(settings({ lowPower: true, fpsCap: 1 }))).toBe(1);
  });

  it("低功耗档：fpsCap=0（跟随原始）按 30 处理", () => {
    expect(effectiveFpsCap(settings({ lowPower: true, fpsCap: 0 }))).toBe(30);
  });

  it("低功耗档：非法负值也收敛到 30（>0 分支之外）", () => {
    expect(effectiveFpsCap(settings({ lowPower: true, fpsCap: -5 }))).toBe(30);
  });
});

describe("formatBytes", () => {
  it("零/负数/NaN 归为 0 B（不产出负值或 NaN 文本）", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-1)).toBe("0 B");
    expect(formatBytes(NaN)).toBe("0 B");
  });

  it("B 档取整且不带小数", () => {
    expect(formatBytes(1)).toBe("1 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1023)).toBe("1023 B");
  });

  it("KB/MB/GB 档保留一位小数", () => {
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(10240)).toBe("10.0 KB");
    expect(formatBytes(1048576)).toBe("1.0 MB");
    expect(formatBytes(1572864)).toBe("1.5 MB");
    expect(formatBytes(1073741824)).toBe("1.0 GB");
    expect(formatBytes(5368709120)).toBe("5.0 GB");
  });

  it("单位封顶 GB：TB 级数值不再升档", () => {
    // 1024^4 = 1 TB，单位数组到 GB 为止，v 停在 1024
    expect(formatBytes(1099511627776)).toBe("1024.0 GB");
  });
});

describe("invoke 包装：命令名、参数、返回值透传", () => {
  it("getWallpaperSettings / getWallpaperSystemState 取状态", async () => {
    const s = settings({ enabled: true });
    h.state.invoke.mockResolvedValueOnce(s).mockResolvedValueOnce(state({ onBattery: true }));
    await expect(getWallpaperSettings()).resolves.toBe(s);
    await expect(getWallpaperSystemState()).resolves.toEqual({ ...state({ onBattery: true }) });
    expect(h.state.invoke).toHaveBeenNthCalledWith(1, "wallpaper_get_settings");
    expect(h.state.invoke).toHaveBeenNthCalledWith(2, "wallpaper_system_state");
  });

  it("saveWallpaperSettings 把 settings 包在参数里", async () => {
    h.state.invoke.mockResolvedValue(undefined);
    const s = settings({ volume: 0.3 });
    await saveWallpaperSettings(s);
    expect(h.state.invoke).toHaveBeenCalledWith("wallpaper_save_settings", { settings: s });
  });

  it("选择视频后先生成成品副本，返回源路径与成品信息", async () => {
    const prepared = { videoPath: "C:\\Videos\\Lunath_Box_Wallpaper\\w (fps-30).mp4", converted: true, cached: false, prepared: true };
    h.state.open.mockResolvedValueOnce("C:\\v\\w.rmvb");
    h.state.invoke.mockResolvedValueOnce(prepared);
    await expect(pickWallpaperVideo(30)).resolves.toEqual({ sourcePath: "C:\\v\\w.rmvb", prepared });
    expect(h.state.invoke).toHaveBeenNthCalledWith(1, "wallpaper_prepare_video", { path: "C:\\v\\w.rmvb", fpsCap: 30 });
  });

  it("准备接口支持按需强制转换，取消使用独立命令", async () => {
    const prepared = { videoPath: "C:\\cache\\w.mp4", converted: true, cached: true, prepared: true };
    h.state.invoke.mockResolvedValueOnce(prepared).mockResolvedValueOnce(undefined);
    await expect(prepareWallpaperVideo("C:\\v\\w.mkv", true)).resolves.toBe(prepared);
    await cancelWallpaperVideoPreparation();
    expect(h.state.invoke).toHaveBeenNthCalledWith(1, "wallpaper_prepare_video", { path: "C:\\v\\w.mkv", force: true });
    expect(h.state.invoke).toHaveBeenNthCalledWith(2, "wallpaper_cancel_video_preparation");
  });

  it("isWallpaperEngineRunning 透传结果", async () => {
    h.state.invoke.mockResolvedValueOnce(true);
    await expect(isWallpaperEngineRunning()).resolves.toBe(true);
    expect(h.state.invoke).toHaveBeenCalledWith("wallpaper_engine_running");
  });

  it("引擎开关与就绪命令走对应命令", async () => {
    h.state.invoke.mockResolvedValue(undefined);
    await openWallpaperEngine();
    await closeWallpaperEngine();
    await wallpaperWindowReady();
    expect(h.state.invoke).toHaveBeenNthCalledWith(1, "wallpaper_open_engine");
    expect(h.state.invoke).toHaveBeenNthCalledWith(2, "wallpaper_close_engine");
    expect(h.state.invoke).toHaveBeenNthCalledWith(3, "wallpaper_window_ready");
  });

  it("后端报错不被吞掉：包装层把错误抛给调用方", async () => {
    h.state.invoke.mockRejectedValue(new Error("ipc down"));
    await expect(getWallpaperSettings()).rejects.toThrow("ipc down");
    h.state.open.mockRejectedValueOnce(new Error("ipc down"));
    await expect(pickWallpaperVideo()).rejects.toThrow("ipc down");
    await expect(openWallpaperEngine()).rejects.toThrow("ipc down");
  });
});
