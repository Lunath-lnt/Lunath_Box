import React, { Suspense, lazy, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { ChakraProvider, ColorModeScript, Spinner, Center } from "@chakra-ui/react";
import { CacheProvider } from "@emotion/react";
import createCache from "@emotion/cache";
import { BrowserRouter } from "react-router-dom";
const App = lazy(() => import("./App"));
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
import { installLinkShield } from "./lib/link-shield";
import { mockIPC, mockWindows, mockConvertFileSrc } from "@tauri-apps/api/mocks";
import { demoHandleIPC } from "./lib/demo-mock";
import { IS_DEMO_BUILD } from "@/lib/build-flags";

// 动效/阴影档位在第一帧之前写到 <html> 上，避免"先按默认档画一帧再切档"的跳变
initAppearanceQuality();

// 图标加载失败后 <img> 自己不会再试，启动期偶发的资源失败就变成一片空白图标
installImageRetry();

// 演示站：链接隐藏化（站规：悬停时浏览器状态栏不显示任何链接地址）；桌面端无此问题，不启用
if (IS_DEMO_BUILD) installLinkShield();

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
            <BrowserRouter basename={IS_DEMO_BUILD ? "/demo" : undefined}>
              <AppStartupProvider>
                <UpdateProvider>
                  <BackgroundProvider>
                    <ThemeColorProvider>
                      <FontProvider>
                        <LiquidGlassSvgFilter />
                        <ThemeModeProvider>
                          <UiStyleProvider>
                            <Suspense
                              fallback={
                                <Center h="100vh">
                                  <Spinner />
                                </Center>
                              }
                            >
                              <App />
                            </Suspense>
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

async function bootstrap() {
  if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
    const { installBrowserMocks } = await import("./lib/browser-mock");
    installBrowserMocks();
  }

  ReactDOM.createRoot(document.getElementById("root")!).render(<Root />);
}

void bootstrap();
