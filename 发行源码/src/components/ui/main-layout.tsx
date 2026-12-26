"use client";

import { Box, useColorModeValue } from "@chakra-ui/react";
import { ReactNode, useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { Sidebar } from "./sidebar";
import { TitleBar } from "./title-bar";
import { MRBackground } from "./MRBackground";
import { ManagedBackground } from "./managed-background";
import { FloatingScrollbar } from "./floating-scrollbar";
import { useBackground } from "@/contexts/background-context";
import { useAppStartupCore } from "@/contexts/app-startup-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useUiStyle } from "@/contexts/ui-style-context";
import { DockShell } from "./shells/dock-shell";
import { ConsoleShell } from "./shells/console-shell";
import { MosaicShell } from "./shells/mosaic-shell";
import { PaperShell } from "./shells/paper-shell";
import { GlassShell } from "./shells/glass-shell";
import { PrismShell } from "./shells/prism-shell";
import { NovaShell } from "./shells/nova-shell";
import { AuroraShell } from "./shells/aurora-shell";
import { usePageReplay } from "./shells/shared";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { store } from "@/lib/store";
import { deriveSplashColors } from "@/lib/color-utils";
import { useEscBack } from "@/hooks/use-esc-back";
import { useVisibleInterval } from "@/hooks/use-visible-interval";
import { isPresetBackgroundVisible } from "@/lib/background-rotation";

export function useNavPosition() {
  const [navPosition, setNavPosition] = useState<"left" | "top">("left");

  useEffect(() => {
    (async () => {
      const nv = await store.get<string>("lunathbox_nav_position");
      if (nv === "top" || nv === "left") {
        setNavPosition(nv);
      } else {
        setNavPosition(localStorage.getItem("lunathbox_nav_position") === "top" ? "top" : "left");
      }
    })();
  }, []);

  useEffect(() => {
    const handler = (e: CustomEvent) => {
      setNavPosition(e.detail === "top" ? "top" : "left");
    };
    window.addEventListener("nav-position-changed", handler as EventListener);
    return () => {
      window.removeEventListener("nav-position-changed", handler as EventListener);
    };
  }, []);

  return navPosition;
}

interface MainLayoutProps {
  children: ReactNode;
  /**
   * 启动揭示阶段：
   *   startup —— 启动页期间，背景与主界面一律不挂载（启动期不铺壁纸，省 GPU 也不闪）
   *   bg      —— 初始化已完成，背景挂载解码但整组视觉隐藏
   *   ui      —— 背景就位后，壁纸与顶栏/页面同帧揭示，启动页同时淡出
   */
  phase?: "startup" | "bg" | "ui";
  /** 背景就位（首张壁纸解码上屏或确定取不到）时回调 */
  onBackgroundReady?: () => void;
}

export function MainLayout({ children, phase = "ui", onBackgroundReady }: MainLayoutProps) {
  const bgColor = useColorModeValue("#fafafa", "#0a0a0a");
  const {
    backgroundMode,
    backgroundModeUserChosen,
    customBgImages,
    activeBgIndex,
    dynamicBgVideo,
    activePresetIndex,
    presetBackgrounds,
    backgroundBlur,
    jellyBounceEnabled,
    carouselEnabled,
    carouselIntervalSec,
    mrColorMode,
    mrCustomColor,
    bgBrightness,
    bgSaturation,
    bgTopFadeStrength,
  } = useBackground();
  const { config } = useThemeColor();
  const navPosition = useNavPosition();
  const { style } = useUiStyle();
  useEscBack();
  const location = useLocation();
  const videoRef = useRef<HTMLVideoElement>(null);
  // 可见性复核函数（下面那个 effect 里定义），交给 useVisibleInterval 在可见时每 2s 调一次
  const visibilitySyncRef = useRef<(() => void) | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const { siteConfig } = useAppStartupCore();
  // 管理端下发的壁纸：home_background_url 是"默认壁纸"，background_images 是轮播列表。
  // 顺序很关键：默认壁纸必须排在最前。之前是 [...轮播, 默认]，于是首屏铺出来的是轮播列表
  // 的第一张（管理端放的是 AI 生成的大草原），用户看到"默认壁纸被换掉了"。
  // 现在首屏一定是 home_background_url（线上就是随包内置的预设1 教室图），
  // 轮播图只在用户自己开了"壁纸轮播"、且轮转到时才出现，不再冒充默认。
  const managedUrls = useMemo(() => {
    const list = Array.isArray(siteConfig.background_images) ? siteConfig.background_images : [];
    const single = siteConfig.home_background_url;
    const all = single ? [single, ...list] : [...list];
    return Array.from(
      new Set(all.filter((u): u is string => typeof u === "string" && u.length > 0)),
    );
  }, [siteConfig.background_images, siteConfig.home_background_url]);
  const idCounter = useRef(0);
  // 经典外壳的内容层：换页时只重放进入动画，不重挂载（其余五种风格在 ContentFrame 里同款处理）
  const pageRef = usePageReplay(location.pathname);

  // 启动揭示时序：startup 阶段什么都不铺；bg 阶段挂载背景但整组隐藏；ui 阶段背景与顶栏/页面同帧揭示
  const bgOn = phase !== "startup";
  const chromeOn = phase === "ui";
  // bg 阶段的最短停留：壁纸命中缓存时会瞬间就绪，不留一点时间的话启动页那 0.4s 淡出
  // 会被直接掐掉，看起来就是"啪"地跳进主界面。最长停留则兜住断网/图挂了的场景。
  const bgReadyNotBeforeRef = useRef(0);
  const onReadyRef = useRef(onBackgroundReady);
  onReadyRef.current = onBackgroundReady;
  const revealUi = useCallback(() => {
    const wait = Math.max(0, bgReadyNotBeforeRef.current - Date.now());
    window.setTimeout(() => onReadyRef.current?.(), wait);
  }, []);
  useEffect(() => {
    // CSS 靠这个标记决定"屏幕上确实有壁纸"时才启用毛玻璃，避免无壁纸时卡片发灰
    document.documentElement.dataset.bgOn = bgOn ? "1" : "0";
  }, [bgOn]);
  useEffect(() => {
    if (phase !== "bg") return;
    bgReadyNotBeforeRef.current = Date.now() + 420;
    // 兜底：壁纸一直加载不出来（断网、图挂了）也不能卡在只有背景的一步
    const timer = setTimeout(revealUi, 900);
    return () => clearTimeout(timer);
  }, [phase, revealUi]);

  // MR 背景配色：适配主题色（config.primaryColor）或自定义颜色，派生三通道霓虹色
  const mrColors = useMemo(() => {
    const baseColor = mrColorMode === "theme" ? config.primaryColor : mrCustomColor;
    return deriveSplashColors(baseColor);
  }, [mrColorMode, mrCustomColor, config.primaryColor]);

  const activeImage = customBgImages[activeBgIndex];
  const activePreset = presetBackgrounds[activePresetIndex];
  // 背景图层滤镜：模糊（原有）+ 亮度 + 饱和度（新增），与背景模糊同一层
  const bgLayerFilter = useMemo(() => {
    const parts = [
      backgroundBlur > 0 ? `blur(${backgroundBlur}px)` : "",
      bgBrightness !== 100 ? `brightness(${bgBrightness / 100})` : "",
      bgSaturation !== 100 ? `saturate(${bgSaturation / 100})` : "",
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(" ") : undefined;
  }, [backgroundBlur, bgBrightness, bgSaturation]);

  // 顶部渐隐强度写到根节点 CSS 变量，供 index.css 标题栏渐变读取（0–100，默认 50）
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--bg-top-fade-strength", String(bgTopFadeStrength));
    // 顶部遮罩峰值不透明度：强度 0–100 映射到 0–0.72
    root.style.setProperty("--bg-top-fade-alpha", (0.72 * Math.max(0, Math.min(100, bgTopFadeStrength)) / 100).toFixed(3));
  }, [bgTopFadeStrength]);

  const showImageBg = backgroundMode === "image" && activeImage;
  const showDynamicBg = backgroundMode === "dynamic" && dynamicBgVideo;
  const showMrBg = backgroundMode === "mr";
  // 托管背景出现条件：用户没主动挑过背景时全站兜底（首启自动写入的默认渐变不算主动挑）；
  // 用户自己选的图片/视频背景优先。全站统一，不再给首页开特例——
  // 首页与其余页面必须用同一个背景，否则会出现「首页一套、其他页另一套」。
  const userChoseOwnBg =
    backgroundMode === "image" ||
    backgroundMode === "dynamic" ||
    ((backgroundMode === "mr" || backgroundMode === "preset") && backgroundModeUserChosen);
  const showManagedBg = managedUrls.length > 0 && !userChoseOwnBg;
  // 托管壁纸可见时不再挂预设层：两套背景同时轮播既互相遮挡，也会持续触发全局重渲染。
  const showPresetBg =
    Boolean(activePreset) &&
    isPresetBackgroundVisible(backgroundMode, backgroundModeUserChosen, managedUrls.length);
  // 始终保存最新的"是否显示动态背景"，供窗口可见性监听使用（避免 effect 反复重订阅）
  const showDynamicBgRef = useRef(showDynamicBg);
  useEffect(() => {
    showDynamicBgRef.current = showDynamicBg;
  }, [showDynamicBg]);
  const videoSrc = useMemo(() => {
    if (!dynamicBgVideo) return null;
    return convertFileSrc(dynamicBgVideo);
  }, [dynamicBgVideo]);

  // 背景交叉淡化
  interface BgLayer {
    url: string;
    id: number;
    fading: boolean;
  }
  const [bgLayers, setBgLayers] = useState<BgLayer[]>([]);

  useEffect(() => {
    const src = showPresetBg ? (activePreset?.path ?? null) : showImageBg ? activeImage : null;

    if (!src) {
      setBgLayers([]);
      return;
    }

    const newId = ++idCounter.current;

    setBgLayers((prev) => [
      ...prev.map((l) => ({ ...l, fading: true })),
      { url: src, id: newId, fading: false },
    ]);

    // 动画完成后移除旧的图层
    const timer = setTimeout(() => {
      setBgLayers((prev) => prev.filter((l) => l.id === newId));
    }, 600);

    return () => clearTimeout(timer);
  }, [showPresetBg, activePresetIndex, showImageBg, activeBgIndex, activeImage, activePreset]);

  useEffect(() => {
    if (!dynamicBgVideo) {
      setVideoReady(false);
    } else {
      setVideoReady(false);
    }
  }, [dynamicBgVideo]);

  useEffect(() => {
    let bgColorToUse = bgColor;

    if (bgOn && (showImageBg || showPresetBg || showDynamicBg || showMrBg || showManagedBg)) {
      bgColorToUse = "transparent";
    }

    document.body.style.backgroundColor = bgColorToUse;

    return () => {
      document.body.style.backgroundColor = "";
    };
  }, [bgOn, showImageBg, showDynamicBg, showPresetBg, showMrBg, showManagedBg, bgColor]);

  useEffect(() => {
    // 窗口隐藏时保持暂停，避免切回动态背景后视频在托盘状态下继续解码
    if (videoRef.current && dynamicBgVideo && !document.hidden) {
      videoRef.current.play().catch(() => {});
    }
  }, [dynamicBgVideo, showDynamicBg]);

  // 窗口最小化 / 隐藏到托盘时暂停动态背景视频、并停掉 body 绘制，省 CPU/GPU。
  //
  // 这里出过一个很狠的事故（#35 白屏）：以前只要 Rust 报"窗口隐藏"就把 body 设成
  // content-visibility:hidden，而恢复只依赖 window-visibility-changed 这一条事件。
  // 用任务栏 / Alt+Tab / 全屏游戏退出唤回窗口时，那条事件根本不会发，body 就一直 hidden，
  // 用户看到的就是"挂着挂着再打开只剩一片白"（DOM 还在、文字却一行都画不出来）。
  // 现在三条路一起保证能自愈：
  //   1) 必须 Rust 说隐藏 + 浏览器自己也说隐藏（且窗口没焦点）才真的停绘；
  //   2) 每 2s 用页面自身的 visibilityState 复核，事件丢了也能翻回来；
  //   3) Rust 侧改为按窗口真实状态（is_visible/is_minimized）轮询广播可见性，不再只靠调用点。
  useEffect(() => {
    let rustHidden = false;

    // 两件事必须分开判：
    //   · 停 body 绘制 —— 只有"页面自己也说看不见"才做。判断错了就是永久白屏（#35 的教训：
    //     Rust 的 hide() 并不总让 Chromium 进入 hidden，于是清除用的 visibilitychange 根本不会来）。
    //   · 暂停背景视频 —— 看 Rust 的窗口状态就够了。判断错了最多是托盘里多解一会儿码、
    //     或唤回后 2 秒内画面是静止的，代价小得多。
    const sync = () => {
      const stopPaint = rustHidden && document.visibilityState === "hidden" && !document.hasFocus();
      document.body.style.contentVisibility = stopPaint ? "hidden" : "";

      if (!showDynamicBgRef.current) return;
      const video = videoRef.current;
      if (!video) return;
      if (rustHidden) {
        video.pause();
      } else {
        video.play().catch(() => {});
      }
    };

    const onVisibilityChange = () => sync();
    const onFocus = () => sync();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onFocus);
    // 2s 一次复核改为 useVisibleInterval：隐藏/失焦时暂停，恢复时立即补一次。
    // 旧的裸 setInterval 在托盘里也照跑，和游戏抢 CPU，且事件丢失时没有兜底节流。
    visibilitySyncRef.current = sync;

    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    listen<boolean>("window-visibility-changed", (e) => {
      rustHidden = !e.payload;
      sync();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    sync();
    return () => {
      disposed = true;
      visibilitySyncRef.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onFocus);
      unlisten?.();
      // 组件卸载（理论上只有热更新）时一定把绘制还回来，别把白屏留给下一帧
      document.body.style.contentVisibility = "";
    };
  }, []);

  // 顶部导航栏模式下，body 不滚动，内容区域自行管理滚动
  useEffect(() => {
    if (navPosition === "top") {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [navPosition]);

  // 果冻弹跳效果开关：在 body 上添加/移除 class，供全局 CSS 使用
  useEffect(() => {
    if (jellyBounceEnabled) {
      document.body.classList.add("jelly-bounce-enabled");
    } else {
      document.body.classList.remove("jelly-bounce-enabled");
      document.body.classList.remove("jelly-bounce-active");
    }
    return () => {
      document.body.classList.remove("jelly-bounce-enabled");
      document.body.classList.remove("jelly-bounce-active");
    };
  }, [jellyBounceEnabled]);

  // 路由切换时触发果冻弹跳动画：在 body 添加 .jelly-bounce-active，
  // 所有带 jelly-bounce-* className 的元素会播放动画。动画时长后移除 class。
  // 这样异步加载的内容（如三角洲改枪码列表）不会在挂载时触发动画，避免布局跳动。
  useEffect(() => {
    if (!jellyBounceEnabled) return;
    // 移除再添加以重新触发 CSS animation
    document.body.classList.remove("jelly-bounce-active");
    void document.body.offsetWidth; // 强制 reflow
    document.body.classList.add("jelly-bounce-active");
    const timer = setTimeout(() => {
      document.body.classList.remove("jelly-bounce-active");
    }, 200);
    return () => {
      clearTimeout(timer);
      document.body.classList.remove("jelly-bounce-active");
    };
  }, [location.pathname, jellyBounceEnabled]);

  useVisibleInterval(() => visibilitySyncRef.current?.(), 2000);

  // 滚动状态标记：滚动期间给 <html> 加 data-scrolling，滚停 120ms 后移除。
  // index.css 靠它临时摘掉卡片的 backdrop-filter —— 逐帧模糊是滚动掉帧的主因。
  // 用 document 捕获阶段的 scroll（scroll 事件不冒泡），六个外壳各自的内层滚动容器都能覆盖。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      if (document.documentElement.dataset.scrolling !== "1") {
        document.documentElement.dataset.scrolling = "1";
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        delete document.documentElement.dataset.scrolling;
      }, 120);
    };
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      if (timer) clearTimeout(timer);
      delete document.documentElement.dataset.scrolling;
    };
  }, []);

  const isNavTop = navPosition === "top";

  return (
    <Box position="relative" minHeight="100vh" bg="transparent">
      {/* 背景揭示门：bg 阶段壁纸挂载解码但整组视觉隐藏（opacity 0），
          ui 阶段与顶栏/页面同帧淡入——加载期间屏幕上只有启动页底色+转圈，
          不会先露壁纸或黑底。opacity 不改变 fixed 子层的包含块，仅合成组透明度。 */}
      <Box opacity={chromeOn ? 1 : 0} transition="opacity 0.4s ease-out" pointerEvents="none">
      {/* 背景交叉淡化层：用 <img> 而非 CSS background-image，
          原因：CSS value 有约 2MB 上限，大图 data URL 会被截断导致黑色。
          新图层不做挂载动画（早先的 bgFadeIn 无 fill-mode，合成器偶尔把它
          冻结在中途帧：整屏半透明灰、甚至停在 opacity:0 全黑），
          换图的淡入由旧图层 opacity→0 的过渡独自完成，观感仍是交叉淡化。 */}
      <Box>
        {(bgOn ? bgLayers : []).map((layer) => (
          <Box
            key={layer.id}
            position="fixed"
            top={0}
            left={0}
            right={0}
            bottom={0}
            zIndex={0}
            opacity={layer.fading ? 0 : 1}
            overflow="hidden"
            transition={layer.fading ? "opacity 0.4s ease-in-out" : undefined}
            /* 全屏壁纸层固定提升到合成层：不提升时 Chromium 会在首帧把
               这张图的光栅化推迟到下一次失效，表现为"启动/换风格后整屏发黑，
               内容浮在黑底上"（真机与开发模式都复现过）。 */
            transform="translateZ(0)"
          >
            <img
              /* 壁纸是全视口唯一背景，懒加载在这里只会让首帧黑屏，必须立即解码 */
              loading="eager"
              src={layer.url}
              alt=""
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                display: "block",
                filter: bgLayerFilter,
                willChange: bgLayerFilter ? "filter" : undefined,
              }}
            />
          </Box>
        ))}
      </Box>
      {bgOn && showDynamicBg && (
        <Box
          position="fixed"
          top={0}
          left={0}
          right={0}
          bottom={0}
          zIndex={0}
          overflow="hidden"
          opacity={videoReady ? 1 : 0}
          transition="opacity 0.6s ease-in"
        >
          <video
            ref={videoRef}
            src={videoSrc!}
            autoPlay
            muted
            loop
            playsInline
            preload="auto"
            onLoadedData={() => setVideoReady(true)}
            onError={(e) => console.error("视频加载失败:", e)}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              filter: bgLayerFilter,
            }}
          />
        </Box>
      )}
      {bgOn && showMrBg && !showManagedBg && (
        <MRBackground blur={backgroundBlur} colors={mrColors} />
      )}
      {bgOn && showManagedBg && (
        <ManagedBackground
          urls={managedUrls}
          blur={backgroundBlur}
          rotate={carouselEnabled}
          intervalSec={carouselIntervalSec}
          onReady={revealUi}
        />
      )}
      </Box>
      {/* 极简控制台（nova）不要原生的独立标题栏：它的搜索框、页面标题与窗口按钮
          全并进外壳自带的 44px 命令条里，这里必须跳过 TitleBar，
          否则会出现两条头部。其余七套风格照旧渲染 TitleBar。 */}
      {chromeOn && style !== "nova" && <TitleBar />}
      {chromeOn &&
        (style === "classic" ? (
          <>
            <Sidebar />
            <Box
              id="app-main-scroll"
              tabIndex={-1}
              outline="none"
              position="relative"
              zIndex={1}
              ml={isNavTop ? 0 : "96px"}
              pt={isNavTop ? "120px" : "56px"}
              pb={8}
              transition="margin 0.15s ease-out, padding 0.15s ease-out"
              px={8}
              pr="40px"
              overflowY="auto"
              overflowX="hidden"
              h="calc(100vh)"
              sx={{
                scrollbarGutter: "stable",
                "&::-webkit-scrollbar": {
                  width: "6px",
                  height: "6px",
                },
                "&::-webkit-scrollbar-track": {
                  background: "transparent",
                  margin: "10px 0",
                },
                "&::-webkit-scrollbar-thumb": {
                  background: config.primaryColor,
                  borderRadius: "3px",
                  minHeight: "40px",
                },
                "&::-webkit-scrollbar-thumb:hover": {
                  background: config.primaryColor,
                  opacity: 0.8,
                  filter: "brightness(0.9)",
                },
              }}
            >
              {/* 换页只重放进入动画，不重挂载子树（见 usePageReplay） */}
              <Box ref={pageRef} position="relative" minHeight="100%" className="lunathbox-page">
                {children}
              </Box>
            </Box>
          </>
        ) : style === "nova" ? (
          <NovaShell>{children}</NovaShell>
        ) : style === "aurora" ? (
          <AuroraShell>{children}</AuroraShell>
        ) : style === "dock" ? (
          <DockShell>{children}</DockShell>
        ) : style === "console" ? (
          <ConsoleShell>{children}</ConsoleShell>
        ) : style === "mosaic" ? (
          <MosaicShell>{children}</MosaicShell>
        ) : style === "paper" ? (
          <PaperShell>{children}</PaperShell>
        ) : style === "prism" ? (
          <PrismShell>{children}</PrismShell>
        ) : (
          <GlassShell>{children}</GlassShell>
        ))}
      {chromeOn && <FloatingScrollbar targetId="app-main-scroll" />}
    </Box>
  );
}
