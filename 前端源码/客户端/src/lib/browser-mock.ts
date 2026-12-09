import { mockIPC, mockWindows, mockConvertFileSrc } from "@tauri-apps/api/mocks";
import { demoHandleIPC } from "./demo-mock";

export function installBrowserMocks(): void {
  // Mock Tauri APIs when running in browser dev mode (no top-level await needed)
  if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
    const npmMockStore = new Map<string, unknown>();
    const gameEnvApplied = new Set<string>();
    const gameEnvSpecs: Array<{
      id: string;
      title: string;
      desc: string;
      category: string;
      needsRelogin: boolean;
    }> = [
      {
        id: "visual_effects",
        title: "关闭桌面动画与视觉特效",
        desc: "把视觉效果方案切到「最佳性能」，去掉窗口动画、淡入淡出与阴影，窗口切换更跟手。",
        category: "视觉响应",
        needsRelogin: true,
      },
      {
        id: "menu_show_delay",
        title: "菜单弹出零延迟",
        desc: "系统默认给菜单约 400ms 显示延迟，归零后右键菜单与子菜单立即弹出。",
        category: "视觉响应",
        needsRelogin: true,
      },
      {
        id: "drag_full_windows",
        title: "拖动窗口显示完整内容",
        desc: "开启后拖动窗口不再只画一个虚线框，多屏挪窗时不再出现空白残影。",
        category: "视觉响应",
        needsRelogin: true,
      },
      {
        id: "transparency",
        title: "关闭透明效果",
        desc: "关掉亚克力透明，减少 DWM 合成分支，低端显卡与高刷屏下更稳。",
        category: "视觉响应",
        needsRelogin: false,
      },
      {
        id: "gamebar_capture",
        title: "关闭游戏栏后台录制",
        desc: "关掉 GameDVR 后台录制与游戏栏捕获，避免它常驻占用 GPU 编码器与磁盘写入。",
        category: "后台干扰",
        needsRelogin: false,
      },
      {
        id: "toast_notifications",
        title: "关闭通知弹窗",
        desc: "停掉 Toast 通知，对局中不再被消息弹窗抢焦点。还原即恢复通知。",
        category: "后台干扰",
        needsRelogin: true,
      },
      {
        id: "taskbar_widgets",
        title: "隐藏任务栏小组件",
        desc: "小组件进程会在后台持续拉取资讯，关掉可去掉这个常驻开销。",
        category: "后台干扰",
        needsRelogin: false,
      },
      {
        id: "recent_docs_tracking",
        title: "不追踪最近打开的文件",
        desc: "关闭 Start_TrackDocs，不再为跳转列表维护最近文件记录，同时少一处隐私外泄。",
        category: "隐私与开销",
        needsRelogin: true,
      },
    ];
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
            return null;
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
          case "mark_pending_install":
          case "clear_pending_install":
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
          default:
            if (cmd.startsWith("plugin:")) return;
            console.warn("[Tauri Mock] Unhandled command:", cmd, args);
            return null;
        }
      },
      { shouldMockEvents: true },
    );
  }
}
