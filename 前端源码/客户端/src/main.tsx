import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { ChakraProvider, ColorModeScript, Spinner, Center } from "@chakra-ui/react";
import { CacheProvider } from "@emotion/react";
import createCache from "@emotion/cache";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./index.css";
import { I18nextProvider } from "react-i18next";
import i18n from "./lib/i18n";
import { BackgroundProvider } from "./contexts/background-context";
import { ThemeColorProvider } from "./contexts/theme-color-context";
import { AppStartupProvider } from "./contexts/app-startup-context";
import { UpdateProvider } from "./contexts/update-context";
import { FontProvider } from "./contexts/font-context";
import { ThemeModeProvider } from "./contexts/theme-mode-context";
import { UiStyleProvider } from "./contexts/ui-style-context";
import { LiquidGlassSvgFilter } from "./components/special/liquid-glass-svg-filter";
import theme from "./lib/theme";
import { initAppearanceQuality } from "./lib/appearance-quality";
import { installImageRetry } from "./lib/img-retry";
import { mockIPC, mockWindows, mockConvertFileSrc } from "@tauri-apps/api/mocks";

// 动效/阴影档位在第一帧之前写到 <html> 上，避免"先按默认档画一帧再切档"的跳变
initAppearanceQuality();

// 图标加载失败后 <img> 自己不会再试，启动期偶发的资源失败就变成一片空白图标
installImageRetry();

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
    { id: "visual_effects", title: "关闭桌面动画与视觉特效", desc: "把视觉效果方案切到「最佳性能」，去掉窗口动画、淡入淡出与阴影，窗口切换更跟手。", category: "视觉响应", needsRelogin: true },
    { id: "menu_show_delay", title: "菜单弹出零延迟", desc: "系统默认给菜单约 400ms 显示延迟，归零后右键菜单与子菜单立即弹出。", category: "视觉响应", needsRelogin: true },
    { id: "drag_full_windows", title: "拖动窗口显示完整内容", desc: "开启后拖动窗口不再只画一个虚线框，多屏挪窗时不再出现空白残影。", category: "视觉响应", needsRelogin: true },
    { id: "transparency", title: "关闭透明效果", desc: "关掉亚克力透明，减少 DWM 合成分支，低端显卡与高刷屏下更稳。", category: "视觉响应", needsRelogin: false },
    { id: "gamebar_capture", title: "关闭游戏栏后台录制", desc: "关掉 GameDVR 后台录制与游戏栏捕获，避免它常驻占用 GPU 编码器与磁盘写入。", category: "后台干扰", needsRelogin: false },
    { id: "toast_notifications", title: "关闭通知弹窗", desc: "停掉 Toast 通知，对局中不再被消息弹窗抢焦点。还原即恢复通知。", category: "后台干扰", needsRelogin: true },
    { id: "taskbar_widgets", title: "隐藏任务栏小组件", desc: "小组件进程会在后台持续拉取资讯，关掉可去掉这个常驻开销。", category: "后台干扰", needsRelogin: false },
    { id: "recent_docs_tracking", title: "不追踪最近打开的文件", desc: "关闭 Start_TrackDocs，不再为跳转列表维护最近文件记录，同时少一处隐私外泄。", category: "隐私与开销", needsRelogin: true },
  ];
  mockWindows("main");
  mockConvertFileSrc("windows");
  mockIPC(
    (cmd, args) => {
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

const emotionCache = createCache({
  key: "css",
  prepend: true,
});

function Root() {
  const [isI18nReady, setIsI18nReady] = useState(false);

  useEffect(() => {
    if (i18n.isInitialized) {
      setIsI18nReady(true);
    } else {
      i18n.on("initialized", () => setIsI18nReady(true));
    }
  }, []);

  if (!isI18nReady) {
    return (
      <Center h="100vh">
        <Spinner size="xl" />
      </Center>
    );
  }

  return (
    <React.StrictMode>
      <CacheProvider value={emotionCache}>
        <ColorModeScript initialColorMode={theme.config.initialColorMode} />
        <I18nextProvider i18n={i18n}>
          <ChakraProvider theme={theme}>
            <BrowserRouter>
              <AppStartupProvider>
                <UpdateProvider>
                  <BackgroundProvider>
                    <ThemeColorProvider>
                      <FontProvider>
                        <LiquidGlassSvgFilter />
                        <ThemeModeProvider>
                          <UiStyleProvider>
                            <App />
                          </UiStyleProvider>
                        </ThemeModeProvider>
                      </FontProvider>
                    </ThemeColorProvider>
                  </BackgroundProvider>
                </UpdateProvider>
              </AppStartupProvider>
            </BrowserRouter>
          </ChakraProvider>
        </I18nextProvider>
      </CacheProvider>
    </React.StrictMode>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Root />);
