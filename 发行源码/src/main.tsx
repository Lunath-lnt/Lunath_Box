import React, { Suspense, lazy, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { ChakraProvider, ColorModeScript } from "@chakra-ui/react";
import { CacheProvider } from "@emotion/react";
import createCache from "@emotion/cache";
import { BrowserRouter, HashRouter } from "react-router-dom";
const App = lazy(() => import("./App"));
const TrayMenuPage = lazy(() => import("./pages/TrayMenuPage"));
const DesktopLyricsPage = lazy(() => import("./pages/DesktopLyricsPage"));
const VerticalOverlayPage = lazy(() => import("./pages/VerticalOverlayPage"));
const DlPopupPage = lazy(() => import("./pages/DlPopupPage"));
const AccelFloatPage = lazy(() => import("./pages/AccelFloatPage"));
const WallpaperEngineWindow = lazy(() => import("./pages/WallpaperEngineWindow"));
const SensorMonitorPage = lazy(() => import("./pages/SensorMonitorPage"));
const MoodPage = lazy(() => import("./pages/MoodPage"));
import "./index.css";
import { I18nextProvider } from "react-i18next";
import i18n, { i18nReady } from "./lib/i18n";
import { getHardwareInfo } from "./lib/hardware";
import { BackgroundProvider } from "./contexts/background-context";
import { ThemeColorProvider } from "./contexts/theme-color-context";
import { AppStartupProvider } from "./contexts/app-startup-context";
import { UpdateProvider } from "./contexts/update-context";
import { FontProvider } from "./contexts/font-context";
import { ThemeModeProvider } from "./contexts/theme-mode-context";
import { UiStyleProvider } from "./contexts/ui-style-context";
import { RadiusProvider } from "./contexts/radius-context";
import { LiquidGlassSvgFilter } from "./components/special/liquid-glass-svg-filter";
import theme from "./lib/theme";
import { initAppearanceQuality } from "./lib/appearance-quality";
import { installRuntimeFonts } from "./lib/runtime-fonts";
import { installImageRetry } from "./lib/img-retry";
import { installLinkShield } from "./lib/link-shield";
import { mockIPC, mockWindows, mockConvertFileSrc } from "@tauri-apps/api/mocks";
import { IS_DEMO_BUILD } from "@/lib/build-flags";
import { MotionConfig } from "framer-motion";
import {
  getStandaloneWindowKind,
  standaloneNeedsThemeColor,
  standaloneNeedsThemeMode,
  type StandaloneWindowKind,
} from "@/lib/standalone-routes";

const detectedStandaloneKind =
  typeof window === "undefined" ? null : getStandaloneWindowKind(window.location.pathname);
// 心境只保留在原生客户端，网页演示站不提供 /demo/mood 独立窗口直达
const initialStandaloneKind =
  IS_DEMO_BUILD && detectedStandaloneKind === "mood" ? null : detectedStandaloneKind;

// 动效/阴影档位在第一帧之前写到 <html> 上，避免"先按默认档画一帧再切档"的跳变
initAppearanceQuality();

// 自定义字体从安装目录 resources/fonts 运行时加载（内嵌会让 release 编译峰值超标）
if (!initialStandaloneKind) void installRuntimeFonts();

// 图标加载失败后 <img> 自己不会再试，启动期偶发的资源失败就变成一片空白图标
installImageRetry();

// 演示站：链接隐藏化（站规：悬停时浏览器状态栏不显示任何链接地址）；桌面端无此问题，不启用
if (IS_DEMO_BUILD) installLinkShield();

const emotionCache = createCache({
  key: "css",
  prepend: true,
});

function StandalonePage({ kind }: { kind: StandaloneWindowKind }) {
  let page: React.ReactNode = null;
  switch (kind) {
    case "tray-menu":
      page = <TrayMenuPage />;
      break;
    case "desktop-lyrics":
      page = <DesktopLyricsPage />;
      break;
    case "vertical-overlay":
      page = <VerticalOverlayPage />;
      break;
    case "dl-popup":
      page = <DlPopupPage />;
      break;
    case "accel-float":
      page = <AccelFloatPage />;
      break;
    case "wallpaper-engine-window":
      page = <WallpaperEngineWindow />;
      break;
    case "sensor-monitor":
      page = <SensorMonitorPage />;
      break;
    case "mood":
      page = <MoodPage />;
      break;
  }

  let tree = (
    <Suspense
      fallback={
        <div className="lunathbox-native-loader">
          <div className="lunathbox-native-spinner" />
        </div>
      }
    >
      {page}
    </Suspense>
  );
  if (standaloneNeedsThemeColor(kind)) {
    tree = <ThemeColorProvider readOnly>{tree}</ThemeColorProvider>;
  }
  if (standaloneNeedsThemeMode(kind)) {
    tree = <ThemeModeProvider>{tree}</ThemeModeProvider>;
  }
  return tree;
}

function Root() {
  // 演示构建挂在官网 /demo/ 子路径下：服务器对无扩展名子路由（如 /demo/hardware）
  // 只会回退到官网首页 HTML，深链接/刷新必白屏。改用 HashRouter 后路径恒为
  // /demo/，路由状态全部落在 # 后面，服务器始终返回 /demo/index.html；
  // 桌面端继续用 BrowserRouter，行为不变。
  const DemoRouter = IS_DEMO_BUILD ? HashRouter : BrowserRouter;
  const [isI18nReady, setIsI18nReady] = useState(false);
  // CSS 与 Framer Motion 共用应用内动效档；系统偏好也强制作为最低要求。
  const [motionOff, setMotionOff] = useState(() =>
    document.documentElement.dataset.motion === "off" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );

  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setMotionOff(root.dataset.motion === "off" || media.matches);
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-motion"] });
    media.addEventListener("change", sync);
    sync();
    return () => { observer.disconnect(); media.removeEventListener("change", sync); };
  }, []);

  useEffect(() => {
    let active = true;
    void i18nReady.then(() => { if (active) setIsI18nReady(true); });
    return () => { active = false; };
  }, []);

  if (!isI18nReady) {
    return (
      <div className="lunathbox-native-loader">
        <div className="lunathbox-native-spinner" />
      </div>
    );
  }

  return (
    <React.StrictMode>
      <CacheProvider value={emotionCache}>
        <MotionConfig reducedMotion={motionOff ? "always" : "never"}>
        <ColorModeScript initialColorMode={theme.config.initialColorMode} />
        <I18nextProvider i18n={i18n}>
          <ChakraProvider theme={theme}>
            <DemoRouter>
              {initialStandaloneKind ? (
                <StandalonePage kind={initialStandaloneKind} />
              ) : (
                <AppStartupProvider>
                  <UpdateProvider>
                    <BackgroundProvider>
                      <ThemeColorProvider>
                        <FontProvider>
                          <LiquidGlassSvgFilter />
                          <ThemeModeProvider>
                            <UiStyleProvider>
                              <RadiusProvider>
                                <Suspense
                                  fallback={
                                    <div className="lunathbox-native-loader">
                                      <div className="lunathbox-native-spinner" />
                                    </div>
                                  }
                                >
                                  <App />
                                </Suspense>
                              </RadiusProvider>
                            </UiStyleProvider>
                          </ThemeModeProvider>
                        </FontProvider>
                      </ThemeColorProvider>
                    </BackgroundProvider>
                  </UpdateProvider>
                </AppStartupProvider>
              )}
            </DemoRouter>
          </ChakraProvider>
        </I18nextProvider>
        </MotionConfig>
      </CacheProvider>
    </React.StrictMode>
  );
}

async function bootstrap() {
  if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
    const { installBrowserMocks } = await import("./lib/browser-mock");
    installBrowserMocks();
  }

  // [启动提速] 预热：仅主窗在 App 懒加载分块、i18n 初始化与首屏渲染之前先发起硬件信息 IPC。
  // 启动任务表的 hardware-info 复用同一 Promise（两轮真机实测 1445/1475ms，启动链唯一长任务）；
  // 预热失败不影响启动，任务会回退为自行发起。浏览器模拟环境走 mock invoke，行为与任务自身一致。
  if (!initialStandaloneKind) {
    try {
      window.__hardwarePreload = getHardwareInfo().catch(() => null);
    } catch {
      // 预热失败不阻塞启动
    }
  }

  const rootEl = document.getElementById("root")!;
  const premount = document.getElementById("premount");

  ReactDOM.createRoot(rootEl).render(<Root />);

  // v13.2.1：先让 React 渲染出内容，再撤预挂载层。
  //  旧写法是「先 remove(premount) 再 render」：render 是异步调度，
  //  这中间 root 容器是空的，浏览器如实画出背景色 —— 用户看到的就是「启动白屏一会儿，
  //  然后才出现加载动画」。现在改成轮询到 root 里确实有节点为止再撤；
  //  两层 loader 的尺寸/配色完全相同（34px 转圈、#fafafa / #0a0a0a），切换无感。
  const dropPremount = () => {
    if (!premount || !premount.isConnected) return;
    if (rootEl.childElementCount > 0) {
      premount.remove();
      return;
    }
    requestAnimationFrame(dropPremount);
  };
  requestAnimationFrame(dropPremount);
}

void bootstrap();
