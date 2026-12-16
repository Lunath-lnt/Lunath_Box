import { mockIPC, mockWindows, mockConvertFileSrc } from "@tauri-apps/api/mocks";
import {
  demoGameEnvTweaks,
  demoGpuList,
  demoGpuOptions,
  demoHandleIPC,
  demoHardware,
  demoRecommendations,
  demoReadOnlyMock,
} from "./demo-mock";

export function installBrowserMocks(): void {
  // Mock Tauri APIs when running in browser dev mode (no top-level await needed)
  if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
    const npmMockStore = new Map<string, unknown>();
    const gameEnvApplied = new Set<string>();
    const gameEnvSpecs = demoGameEnvTweaks();
    mockWindows("main");
    mockConvertFileSrc("windows");
    mockIPC(
      (cmd, args) => {
        // 演示模式（官网在线体验构建）：优先走 demo 层，顶配数据 + 写操作拦截
        const demo = demoHandleIPC(cmd, args);
        if (demo.handled) return demo.value;
        switch (cmd) {
          case "plugin:store|load":
            return 1;
          case "plugin:store|get_store":
            return 1;
          case "plugin:store|get": {
            const a = args as Record<string, unknown>;
            const v = npmMockStore.get(a.key as string);
            return [v !== undefined ? v : null, v !== undefined];
          }
          case "plugin:store|set": {
            const a = args as Record<string, unknown>;
            npmMockStore.set(a.key as string, a.value);
            return;
          }
          case "plugin:store|has": {
            const a = args as Record<string, unknown>;
            return npmMockStore.has(a.key as string);
          }
          case "plugin:store|delete": {
            const a = args as Record<string, unknown>;
            npmMockStore.delete(a.key as string);
            return;
          }
          case "plugin:store|keys":
            return Array.from(npmMockStore.keys());
          case "plugin:store|clear":
            npmMockStore.clear();
            return;
          case "plugin:store|save":
          case "plugin:store|reload":
            return;
          case "get_system_locale":
            return "zh";
          case "get_hardware":
            return demoHardware();
          case "get_gpu_list":
            return demoGpuList();
          case "get_gpu_options":
            return demoGpuOptions();
          case "apply_gpu_rename":
            return { success: true, message: "浏览器预览：显卡名称已更改" };
          case "restore_gpu_name":
            return { success: true, message: "浏览器预览：当前显卡名称已恢复" };
          case "get_thirdparty_tools":
            return [];
          // 游戏模式状态：顶栏开关启动时会读它，缺字段会直接读到 undefined 上炸。
          // 形状与 Rust 侧 GameModeStatus 对齐（preset/effective_preset/manual_enabled/auto_enabled…）。
          case "game_mode_get_status":
            return {
              preset: "default",
              effective_preset: "default",
              manual_enabled: false,
              auto_enabled: false,
              active: false,
              suppressed_count: 0,
              game_running: false,
            };
          // 游戏模式配置：弹窗里的「启动时自动打开」开关读它
          case "game_mode_get_config":
            return {
              preset: "default",
              manual_enabled: false,
              auto_enabled: false,
              auto_preset: "default",
            };
          // 公告：首页公告卡片与重要公告弹窗都会读 announce_list，
          // 返回 null 会让它们读到 undefined.length 直接抛错。
          case "get_announcements":
            return {
              version: 1,
              announce_list: [],
              source: "none",
              stale: false,
              host: "",
              fetched_at_ms: 0,
              error: "",
            };
          case "get_recommendations":
            return demoRecommendations();
          case "get_sponsors":
            return {
              update_time: "",
              list: [],
              total_amount: "0",
              wechat_qr: "",
              alipay_qr: "",
            };
          // 下载加速器：任务列表与历史记录都是数组，返回 null 会让页面 for...of 抛错
          case "accel_list":
          case "accel_scan_unfinished":
            return [];
          case "accel_history":
            return [];
          case "accel_history_clear":
            return;
          case "update_overlay_settings":
          case "set_overlay_hotkey":
          case "set_crosshair_hotkey":
          case "set_filter_hotkey":
          case "update_crosshair_settings":
          case "minimize_to_tray":
          case "exit_app":
          case "install_update":
          case "delete_download_file":
          case "cancel_download":
          case "reset_download_cancel":
            return;
          case "download_update":
            return "downloaded.exe";
          case "wallpaper_get_settings":
            return {
              enabled: false, videoPath: "", sourcePath: "", prepared: false, fpsCap: 0, muted: true, volume: 0.6,
              fitMode: "cover", autostartWithApp: false, keepAfterMainExit: false,
              policyBattery: "pause", policyLocked: "pause", policyFullscreen: "pause",
              policyAudio: "keep", lowPower: false, hardwareAccel: true, lastExportDir: "",
            };
          case "wallpaper_engine_running": return false;
          case "wallpaper_system_state":
            return { onBattery: false, sessionLocked: false, fullscreenApp: false, audioPlaying: false };
          case "wallpaper_save_settings":
          case "wallpaper_open_engine":
          case "wallpaper_close_engine": return;
          case "wallpaper_pick_video": return "";
          case "get_game_env_tweaks":
            return gameEnvSpecs.map((s) => ({
              ...s,
              applied: gameEnvApplied.has(s.id),
              revertible: gameEnvApplied.has(s.id),
            }));
          case "apply_game_env_tweaks": {
            const a = args as { ids?: string[] };
            (a.ids ?? []).forEach((id) => gameEnvApplied.add(id));
            return;
          }
          case "revert_game_env_tweaks": {
            const a = args as { ids?: string[] };
            (a.ids ?? []).forEach((id) => gameEnvApplied.delete(id));
            return;
          }
          default: {
            // 浏览器开发模式复用演示层的只读数据；仍然没有配置的命令直接报错，
            // 避免返回 null/空对象把缺失 mock 或页面缺陷伪装成“正常空数据”。
            const ro = demoReadOnlyMock(cmd, args);
            if (ro !== undefined) return ro;
            if (cmd.startsWith("plugin:")) {
              console.warn("[Tauri Mock] Unhandled plugin command:", cmd, args);
              return null;
            }
            throw new Error(`[Tauri Mock] Unhandled command: ${cmd}`);
          }
        }
      },
      { shouldMockEvents: true },
    );
  }
}
