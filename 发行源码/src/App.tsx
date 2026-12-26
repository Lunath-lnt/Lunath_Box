import { lazy, Suspense } from "react";
import { Routes, Route, useLocation, useNavigate, Navigate } from "react-router-dom";
import { Box, Center, Spinner, Text, VStack } from "@chakra-ui/react";
import { MainLayout } from "./components/ui/main-layout";
import { PageErrorBoundary } from "./components/ui/page-error-boundary";
const HomePage = lazy(() => import("./pages/HomePage"));
const NoticeCenterPage = lazy(() => import("./pages/NoticeCenterPage"));
const HardwarePage = lazy(() => import("./pages/HardwarePage"));
const ToolsPage = lazy(() => import("./pages/ToolsPage"));
const OptimizePage = lazy(() => import("./pages/OptimizePage"));
const MemoryLimitPage = lazy(() => import("./pages/MemoryLimitPage"));
const MemoryCleanupPage = lazy(() => import("./pages/MemoryCleanupPage"));
// v13：节省内存监控 · 新内存清理（排在旧内存清理后面）
const MemoryCleanupProPage = lazy(() => import("./pages/MemoryCleanupProPage"));
const AceOptimizePage = lazy(() => import("./pages/AntiCheatOptimizePage"));
const GameEnvPage = lazy(() => import("./pages/GameEnvPage"));
const DisplayFilterPage = lazy(() => import("./pages/DisplayFilterPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const CrosshairPage = lazy(() => import("./pages/CrosshairPage"));
const DiskHealthPage = lazy(() => import("./pages/DiskHealthPage"));
const OverlayPanelPage = lazy(() => import("./pages/OverlayPanelPage"));
// v13：三角洲板块整体下线，位置让给桌面动态壁纸
const WallpaperEnginePage = lazy(() => import("./pages/WallpaperEnginePage"));
const WallpaperEngineWindow = lazy(() => import("./pages/WallpaperEngineWindow"));
const MoodPage = lazy(() => import("./pages/MoodPage"));
const BuiltinToolsPage = lazy(() => import("./pages/BuiltinToolsPage"));
const CloudDrivePage = lazy(() => import("./pages/CloudDrivePage"));
const LanTransferPage = lazy(() => import("./pages/LanTransferPage"));
const DeltaForcePage = lazy(() => import("./pages/DeltaForcePage"));
const OtherGunCodePlatformsPage = lazy(() => import("./pages/OtherGunCodePlatformsPage"));
const DeltaForceRoulettePage = lazy(() => import("./pages/DeltaForceRoulettePage"));
const DeltaStatsPage = lazy(() => import("./pages/DeltaStatsPage"));
const GpuRenamePage = lazy(() => import("./pages/GpuRenamePage"));
const ResolutionConverterPage = lazy(() => import("./pages/ResolutionConverterPage"));
const ShaderCachePage = lazy(() => import("./pages/ShaderCachePage"));
const PowerManagementPage = lazy(() => import("./pages/PowerManagementPage"));
const StorageCleanPage = lazy(() => import("./pages/StorageCleanPage"));
const StartupManagerPage = lazy(() => import("./pages/StartupManagerPage"));
const ContextMenuManagerPage = lazy(() => import("./pages/ContextMenuManagerPage"));
const DownloadAcceleratorPage = lazy(() => import("./pages/DownloadAcceleratorPage"));
const SystemOptimizerGate = lazy(() => import("./pages/SystemOptimizerGate"));
const NetworkOptimizerPage = lazy(() => import("./pages/NetworkOptimizerPage"));
const PeripheralOptimizePage = lazy(() => import("./pages/PeripheralOptimizePage"));
const WindowsUpdatePage = lazy(() => import("./pages/WindowsUpdatePage"));
const DLSSPresetPage = lazy(() => import("./pages/DLSSPresetPage"));
const NvidiaDriverPage = lazy(() => import("./pages/NvidiaDriverPage"));
const NvidiaDriverDownloadPage = lazy(() => import("./pages/NvidiaDriverDownloadPage"));
const EpicFreePage = lazy(() => import("./pages/EpicFreePage"));
const SteamPage = lazy(() => import("./pages/SteamPage"));
const TrayMenuPage = lazy(() => import("./pages/TrayMenuPage"));
const DlPopupPage = lazy(() => import("./pages/DlPopupPage"));
const AccelFloatPage = lazy(() => import("./pages/AccelFloatPage"));
const DownloaderMiniPage = lazy(() => import("./pages/DownloaderMiniPage"));
const DesktopLyricsPage = lazy(() => import("./pages/DesktopLyricsPage"));
const VerticalOverlayPage = lazy(() => import("./pages/VerticalOverlayPage"));
const SensorMonitorPage = lazy(() => import("./pages/SensorMonitorPage"));
const RuntimeRepairPage = lazy(() => import("./pages/RuntimeRepairPage"));
const AppManagerPage = lazy(() => import("./pages/AppManagerPage"));
const VtxVirtualizationPage = lazy(() => import("./pages/VtxVirtualizationPage"));
const HiddenFeaturesPage = lazy(() => import("./pages/HiddenFeaturesPage"));
const AudioEqPage = lazy(() => import("./pages/AudioEqPage"));
const AutoclickerPage = lazy(() => import("./pages/AutoclickerPage"));
const MacroPage = lazy(() => import("./pages/MacroPage"));
const StartupProcessOptimizePage = lazy(() => import("./pages/GameProcessOptimizePage"));
const CpuSchedulerPage = lazy(() => import("./pages/CpuSchedulerPage"));
const SpeedTestPage = lazy(() => import("./pages/SpeedTestPage"));
const CustomPage = lazy(() => import("./pages/CustomPage"));
const NvidiaRecordingPage = lazy(() => import("./pages/NvidiaRecordingPage"));
const VacRepairPage = lazy(() => import("./pages/VacRepairPage"));
const TimeSyncPage = lazy(() => import("./pages/TimeSyncPage"));
const ScreenTestPage = lazy(() => import("./pages/ScreenTestPage"));
const BsodLogPage = lazy(() => import("./pages/BsodLogPage"));
const ColorPickerPage = lazy(() => import("./pages/ColorPickerPage"));
const OcrPage = lazy(() => import("./pages/OcrPage"));
const MousePollingPage = lazy(() => import("./pages/MousePollingPage"));
const AiImagePage = lazy(() => import("./pages/AiImagePage"));
const DiskBenchmarkPage = lazy(() => import("./pages/DiskBenchmarkPage"));
const DnsProbePage = lazy(() => import("./pages/DnsProbePage"));
const PingMonitorPage = lazy(() => import("./pages/PingMonitorPage"));
const SystemCheckupPage = lazy(() => import("./pages/SystemCheckupPage"));
const RollbackCenterPage = lazy(() => import("./pages/RollbackCenterPage"));
const ScreenshotPage = lazy(() => import("./pages/ScreenshotPage"));
const GuardKitPage = lazy(() => import("./pages/GuardKitPage"));
const FileKitPage = lazy(() => import("./pages/FileKitPage"));
const SysCheckPage = lazy(() => import("./pages/SysCheckPage"));
const CustomOptimizePage = lazy(() => import("./pages/CustomOptimizePage"));
const MonitorCenterPage = lazy(() => import("./pages/MonitorCenterPage"));
const SecurityCenterPage = lazy(() => import("./pages/SecurityCenterPage"));
const BoostCenterPage = lazy(() => import("./pages/BoostCenterPage"));
const OpsCenterPage = lazy(() => import("./pages/OpsCenterPage"));
const KeyRolloverPage = lazy(() => import("./pages/KeyRolloverPage"));
const PinWindowPage = lazy(() => import("./pages/PinWindowPage"));
const ClipboardHistoryPage = lazy(() => import("./pages/ClipboardHistoryPage"));
const ScreenOffPage = lazy(() => import("./pages/ScreenOffPage"));
const MemoryRankPage = lazy(() => import("./pages/MemoryRankPage"));
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { UpdateModal } from "./components/UpdateModal";
import { SplashScreen } from "./components/SplashScreen";
import { StartupAdModal } from "./components/ads/startup-ad-popup";
import { useAds } from "./hooks/use-ads";
import { useVisibleInterval } from "./hooks/use-visible-interval";
import { useEdgeSwipeNav } from "./hooks/use-edge-swipe-nav";
import { useAppStartupCore } from "./contexts/app-startup-context";
const MusicPage = lazy(() => import("./pages/MusicPage"));
// v13：独立音乐窗口（完整听歌生态，关闭只 hide 复用）
const MusicWindowPage = lazy(() => import("./pages/MusicWindowPage"));
import { ImportantAnnouncementModal } from "./components/ImportantAnnouncementModal";
import { DynamicIslandHost } from "./components/ui/dynamic-island";
import { EyeRestOverlay } from "./components/special/eye-rest-overlay";

const KeyboardTestPage = lazy(() => import("./pages/KeyboardTestPage"));
const EyeRestPage = lazy(() => import("./pages/EyeRestPage"));
import { AccelIslandBridge } from "./components/ui/accel-island-bridge";
import { IS_DEMO_BUILD } from "./lib/build-flags";
import { withTimeout } from "./lib/async-timeout";
import i18n from "@/lib/i18n";

/** 启动完成后展示一次开屏广告弹窗（ads 为空时不显示任何内容） */
function StartupAdHost({
  onVisibleChange,
  hidden,
}: {
  onVisibleChange?: (visible: boolean) => void;
  hidden?: boolean;
}) {
  const { splash } = useAds();
  return <StartupAdModal ads={splash} onVisibleChange={onVisibleChange} hidden={hidden} />;
}

function RouteLoadingFallback() {
  return (
    <Center minH="42vh" py={16}>
      <VStack spacing={3} color="gray.500">
        <Spinner size="md" thickness="2px" />
        <Text fontSize="sm">{i18n.t("syscheck.loading")}</Text>
      </VStack>
    </Center>
  );
}

/** 心跳附带编辑态：Rust 看门狗据此延长崩溃恢复观察窗口，避免打断用户输入。 */
function isEditingDocument(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  if (active.isContentEditable) return true;
  if (active.tagName === "TEXTAREA" || active.tagName === "SELECT") return true;
  if (active.tagName === "INPUT") {
    const type = (active as HTMLInputElement).type.toLowerCase();
    return ![
      "button",
      "checkbox",
      "color",
      "file",
      "hidden",
      "image",
      "radio",
      "range",
      "reset",
      "submit",
    ].includes(type);
  }
  return false;
}

function App() {
  const { isStartupComplete } = useAppStartupCore();
  const location = useLocation();
  const navigate = useNavigate();
  // 触屏边缘滑动：左边缘右滑前进，右边缘左滑返回；无历史时导航静默失效
  const handleEdgeSwipe = useCallback(
    (direction: "prev" | "next") => {
      if (direction === "prev") navigate(-1);
      else navigate(1);
    },
    [navigate],
  );
  useEdgeSwipeNav(handleEdgeSwipe);

  // S-01 三弹窗互斥门闩：优先级 公告 > 更新 > 广告。各组件把"想显示"上报到这里，
  // App 侧按优先级决定谁真正渲染；高优先级在场时低优先级不渲染（不是渲染后被盖住）。
  const [announcementVisible, setAnnouncementVisible] = useState(false);
  const [updateVisible, setUpdateVisible] = useState(false);
  const [adVisible, setAdVisible] = useState(false);

  // 优先级仲裁：公告在场压住更新；公告/更新任一在场压住广告。
  const announcementAllowed = announcementVisible;
  const updateAllowed = updateVisible && !announcementAllowed;
  const adAllowed = adVisible && !announcementAllowed && !updateAllowed;

  // 分体式下载器小窗（--downloader 启动）：不进完整启动流程（无启动页/主布局），
  // 直接渲染紧凑下载器。后端已把窗口缩成小窗并显示。
  // 注意：判定必须在所有 hooks 声明之后才能 early-return，否则 hooks 数量在
  // 第二帧骤减会直接违反 React 规则白屏。
  const [downloaderMode, setDownloaderMode] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    withTimeout(invoke<boolean>("is_downloader_mode"), 2000, "is_downloader_mode")
      .then((v) => { if (active) setDownloaderMode(Boolean(v)); })
      .catch((error) => {
        console.error("Failed to detect downloader mode; using full UI:", error);
        if (active) setDownloaderMode(false);
      });
    return () => { active = false; };
  }, []);

  // 启动揭示时序（v13.1.0 重做）：startup 与 bg 阶段屏幕上只有启动页
  // （演示站为底色+转圈），壁纸虽在 bg 阶段挂载解码但视觉隐藏；
  // 背景就位进入 ui 后，壁纸与顶栏/页面一起揭示，启动页同时淡出——
  // 不再出现「空布局黑底 → 壁纸单独露出 → 元素分批蹦」的三段式跳变。
  const [phase, setPhase] = useState<"startup" | "bg" | "ui">("startup");
  useEffect(() => {
    if (isStartupComplete) setPhase((p) => (p === "startup" ? "bg" : p));
    else setPhase("startup");
  }, [isStartupComplete]);
  const enterUi = useCallback(() => setPhase((p) => (p === "bg" ? "ui" : p)), []);
  // 启动页淡出（0.4s）结束后再卸载，避免淡出中途被抽掉闪一帧
  const [splashGone, setSplashGone] = useState(false);
  useEffect(() => {
    if (phase !== "ui") return;
    const t = setTimeout(() => setSplashGone(true), 450);
    return () => clearTimeout(t);
  }, [phase]);
  // bg 阶段预取首屏页面 chunk：ui 揭示时页面已缓存，元素与壁纸同帧出现
  useEffect(() => {
    if (phase !== "bg") return;
    if (location.pathname === "/") void import("./pages/HomePage");
    else if (location.pathname === "/tools") void import("./pages/ToolsPage");
  }, [phase, location.pathname]);
  // 首页/工具页按需挂载：首次只渲染当前路由，离开 10 分钟后再卸载；
  // 不再在冷启动时同时挂起工具页的四类栏目和网络/IPC 请求。
  const [homeMounted, setHomeMounted] = useState(() => location.pathname === "/");
  const [toolsMounted, setToolsMounted] = useState(() => location.pathname === "/tools");
  useEffect(() => {
    if (location.pathname === "/") {
      setHomeMounted(true);
      return;
    }
    const t = setTimeout(() => setHomeMounted(false), 10 * 60 * 1000);
    return () => clearTimeout(t);
  }, [location.pathname]);
  useEffect(() => {
    if (location.pathname === "/tools") {
      setToolsMounted(true);
      return;
    }
    const t = setTimeout(() => setToolsMounted(false), 10 * 60 * 1000);
    return () => clearTimeout(t);
  }, [location.pathname]);

  // 开机自启(--autostart)模式：后端已离屏预热加载本窗口，前端初始化完成后隐藏到托盘，
  // 复用 minimize_to_tray 正确更新后端可见性并触发 EcoQoS。
  useEffect(() => {
    (async () => {
      try {
        const autostart = await invoke<boolean>("is_autostart_mode");
        if (autostart) await invoke("minimize_to_tray");
      } catch (e) {
        console.error("autostart hide check failed:", e);
        // 自愈：自启模式下隐藏偶发失败，2 秒后重试一次
        const w = window as unknown as { __lunathboxAutostartRetry?: boolean };
        if (!w.__lunathboxAutostartRetry) {
          w.__lunathboxAutostartRetry = true;
          setTimeout(() => {
            invoke("minimize_to_tray").catch(() => {});
          }, 2000);
        }
      }
    })();
  }, []);

  // 白屏诊断心跳（#35）：每 5 秒告诉后端「渲染进程还活着、JS 还跑得动」，并带上可见性 / 编辑态。
  // 后端只把心跳用于诊断和崩溃恢复确认；普通心跳超时不会直接 Reload，避免打断编辑或瞬时卡顿。
  // 必须挂在 early-return 之前：下载器小窗同样跑在 main 窗口里，也要跳心跳，
  // 否则看门狗会把正常的小窗当成"渲染进程死了"连环自愈。
  const beat = useCallback(() => {
    invoke("webview_beat", {
      pageVisible: document.visibilityState === "visible",
      editing: isEditingDocument(),
    }).catch(() => {});
  }, []);
  // v13.2.0：心跳改为可见性节流。窗口隐藏/失焦时不再每 5 秒空跳一次 IPC，
  // 切回前台立即补一跳，看门狗语义不变（它只关心"可见时有没有心跳"）。
  useVisibleInterval(beat, 5000);
  useEffect(() => {
    beat();
  }, [beat]);

  // ===== 以下为各独立窗口形态的 early-return（全部 hooks 已声明完毕）=====

  // 分体式下载器小窗：判定未回来前先不渲染，避免闪一下完整版启动流程
  if (downloaderMode === null) {
    return null;
  }
  // 下载器模式下，独立窗口路由（任务弹窗/悬浮窗等）必须照常渲染：
  // 任务弹窗由后端在下载器模式下同样创建，不能被 mini 页吞掉
  if (downloaderMode && !location.pathname.startsWith("/dl-popup") && !location.pathname.startsWith("/accel-float")) {
    return (
      <Suspense fallback={null}>
        <DownloaderMiniPage />
      </Suspense>
    );
  }

  // Tray menu: render standalone, no main layout
  if (location.pathname === "/tray-menu") {
    return (<Suspense fallback={null}><TrayMenuPage /></Suspense>);
  }

  // 下载任务弹窗（NDM 式）：每个任务一个独立小窗
  if (location.pathname === "/dl-popup") {
    return (<Suspense fallback={null}><DlPopupPage /></Suspense>);
  }

  // 下载悬浮窗：鼠标穿透聚合条，常驻右下角
  if (location.pathname === "/accel-float") {
    return (<Suspense fallback={null}><AccelFloatPage /></Suspense>);
  }

  // Desktop lyrics window: render standalone, no main layout
  if (location.pathname === "/desktop-lyrics") {
    return (<Suspense fallback={null}><DesktopLyricsPage /></Suspense>);
  }

  // 动态壁纸引擎窗口：独立 WebView2，渲染时不套主界面（全屏只放视频）
  if (location.pathname === "/wallpaper-engine-window") {
    return (<Suspense fallback={null}><WallpaperEngineWindow /></Suspense>);
  }

  // 独立音乐窗口：完整听歌生态，同样不套主界面
  if (location.pathname === "/music-window") {
    return (<Suspense fallback={null}><MusicWindowPage /></Suspense>);
  }

  // 解锁按钮已内嵌到桌面歌词窗口,不再使用独立窗口

  // Vertical overlay window: standalone, no main layout
  if (location.pathname === "/vertical-overlay") {
    return (<Suspense fallback={null}><VerticalOverlayPage /></Suspense>);
  }

  // Sensor monitor window: standalone, no main layout
  if (location.pathname === "/sensor-monitor") {
    return (<Suspense fallback={null}><SensorMonitorPage /></Suspense>);
  }

  // Mood window: standalone, no main layout（仅原生客户端；网页演示站不提供心境路由）
  if (!IS_DEMO_BUILD && location.pathname === "/mood") {
    return (<Suspense fallback={null}><MoodPage /></Suspense>);
  }

  return (
    <>
        {/* 启动页留到 ui 淡出结束后再卸载：ui 阶段壁纸与主界面已一起就位，
            启动页 0.4s 淡出是与完整场景交叉淡入，不会露出半成品画面。 */}
        {!splashGone && <SplashScreen reveal={phase === "ui"} plain={IS_DEMO_BUILD} />}
        {phase === "ui" && (
          <StartupAdHost onVisibleChange={setAdVisible} hidden={!adAllowed} />
        )}
        {IS_DEMO_BUILD && (
          <Box
            position="fixed"
            bottom="6px"
            left="50%"
            transform="translateX(-50%)"
            zIndex={10000}
            px={3}
            py={1}
            borderRadius="full"
            bg="rgba(0,0,0,0.62)"
            color="white"
            fontSize="0.6875rem"
            pointerEvents="none"
            boxShadow="0 4px 16px rgba(0,0,0,0.25)"
          >
            {i18n.t("demo.banner")}</Box>
        )}
        {/* <MiniMusicPlayer /> */}
        <MainLayout phase={phase} onBackgroundReady={enterUi}>
          {/* 主界面在背景就位之后才挂载：启动期不渲染页面树，冷启动明显更稳 */}
          {phase === "ui" && (
          <>
          {/* 主页常驻挂载：路由切换只隐藏、不卸载，避免每次回到主页重新加载硬件信息与快捷启动 */}
          {homeMounted && (
          <Box display={location.pathname === "/" ? "block" : "none"}>
            <PageErrorBoundary>
              <HomePage />
            </PageErrorBoundary>
          </Box>
          )}
          {/* 工具页常驻挂载：路由切换只隐藏、不卸载，避免每次进入工具页时各栏目（官方/社区/第三方）重新加载 */}
          {toolsMounted && (
          <Box display={location.pathname === "/tools" ? "block" : "none"}>
            <PageErrorBoundary>
              <ToolsPage />
            </PageErrorBoundary>
          </Box>
          )}
          {location.pathname !== "/" && location.pathname !== "/tools" && (
              <PageErrorBoundary resetKey={location.pathname}>
              <Suspense fallback={<RouteLoadingFallback />}>
              <Routes location={location}>
                  <Route
                    path="/notice"
                    element={
                      <NoticeCenterPage />
                    }
                  />
                  <Route
                    path="/hardware"
                    element={
                      <HardwarePage />
                    }
                  />
                  <Route
                    path="/builtin-tools"
                    element={
                      <BuiltinToolsPage />
                    }
                  />
                  <Route
                    path="/builtin-tools/cloud-drive"
                    element={
                      <CloudDrivePage />
                    }
                  />
                  <Route
                    path="/builtin-tools/lan-transfer"
                    element={
                      <LanTransferPage />
                    }
                  />
                  <Route
                    path="/delta-force"
                    element={
                      <DeltaForcePage />
                    }
                  />
                  <Route
                    path="/delta-force/other-platforms"
                    element={
                      <OtherGunCodePlatformsPage />
                    }
                  />
                  <Route
                    path="/delta-force/random-equipment"
                    element={
                      <DeltaForceRoulettePage />
                    }
                  />
                  <Route
                    path="/delta-force/stats"
                    element={
                      <DeltaStatsPage />
                    }
                  />
                  <Route
                    path="/optimization"
                    element={
                      <OptimizePage />
                    }
                  />
                  <Route
                    path="/optimize"
                    element={
                      <OptimizePage />
                    }
                  />
                  <Route
                    path="/optimize/memory-cleanup"
                    element={
                      <MemoryCleanupPage />
                    }
                  />
                  <Route
                    path="/optimize/memory-cleanup-pro"
                    element={
                      <MemoryCleanupProPage />
                    }
                  />
                  <Route
                    path="/optimize/ace-optimize"
                    element={
                      <AceOptimizePage />
                    }
                  />
                  <Route
                    path="/optimize/game-env"
                    element={
                      <GameEnvPage />
                    }
                  />
                  <Route
                    path="/optimize/game-process-optimize"
                    element={<Navigate to="/optimize/startup-process-optimize" replace />}
                  />
                  <Route
                    path="/optimize/startup-process-optimize"
                    element={
                      <StartupProcessOptimizePage />
                    }
                  />
                  <Route
                    path="/optimize/memory-limit"
                    element={
                      <MemoryLimitPage />
                    }
                  />
                  <Route
                    path="/display-filter"
                    element={
                      <DisplayFilterPage />
                    }
                  />
                  <Route
                    path="/settings"
                    element={
                      <SettingsPage />
                    }
                  />
                  <Route
                    path="/crosshair"
                    element={
                      <CrosshairPage />
                    }
                  />
                  <Route
                    path="/autoclicker"
                    element={
                      <AutoclickerPage />
                    }
                  />
                  <Route
                    path="/macro"
                    element={
                      <MacroPage />
                    }
                  />
                  <Route
                    path="/keyboard-test"
                    element={
                      <KeyboardTestPage />
                    }
                  />
                  <Route
                    path="/eye-rest"
                    element={
                      <EyeRestPage />
                    }
                  />
                  <Route
                    path="/disk-health"
                    element={
                      <DiskHealthPage />
                    }
                  />
                  <Route
                    path="/overlay-panel"
                    element={
                      <OverlayPanelPage />
                    }
                  />
                  <Route
                    path="/wallpaper-engine"
                    element={
                      <WallpaperEnginePage />
                    }
                  />
                  <Route
                    path="/gpu-rename"
                    element={
                      <GpuRenamePage />
                    }
                  />
                  <Route
                    path="/resolution-converter"
                    element={
                      <ResolutionConverterPage />
                    }
                  />
                  <Route
                    path="/optimize/shader-cache"
                    element={
                      <ShaderCachePage />
                    }
                  />
                  <Route
                    path="/optimize/power-management"
                    element={
                      <PowerManagementPage />
                    }
                  />
                  <Route
                    path="/optimize/storage-clean"
                    element={
                      <StorageCleanPage />
                    }
                  />
                  <Route
                    path="/optimize/startup-manager"
                    element={
                      <StartupManagerPage />
                    }
                  />
                  <Route
                    path="/optimize/system-optimizer"
                    element={
                      <SystemOptimizerGate />
                    }
                  />
                  {/* 旧链接兼容：始终显示 2.0，点「经典」会存成经典版并跳回上一条路由 */}
                  <Route
                    path="/optimize/system-optimizer-v2"
                    element={
                      <SystemOptimizerGate forceVersion="v2" />
                    }
                  />
                  <Route
                    path="/optimize/network-optimizer"
                    element={
                      <NetworkOptimizerPage />
                    }
                  />
                  <Route
                    path="/optimize/peripheral-optimize"
                    element={
                      <PeripheralOptimizePage />
                    }
                  />
                  <Route
                    path="/optimize/windows-update"
                    element={
                      <WindowsUpdatePage />
                    }
                  />
                  <Route
                    path="/optimize/cpu-scheduler"
                    element={
                      <CpuSchedulerPage />
                    }
                  />
                  <Route
                    path="/dlss-preset"
                    element={
                      <DLSSPresetPage />
                    }
                  />
                  <Route
                    path="/audio-eq"
                    element={
                      <AudioEqPage />
                    }
                  />
                  <Route
                    path="/nvidia-driver"
                    element={
                      <NvidiaDriverPage />
                    }
                  />
                  <Route
                    path="/nvidia-driver-download"
                    element={
                      <NvidiaDriverDownloadPage />
                    }
                  />
                  <Route
                    path="/steam"
                    element={
                      <SteamPage />
                    }
                  />
                  <Route
                    path="/epic-free"
                    element={
                      <EpicFreePage />
                    }
                  />
                  <Route
                    path="/music"
                    element={
                      <MusicPage />
                    }
                  />
                  <Route
                    path="/custom"
                    element={
                      <CustomPage />
                    }
                  />
                  <Route
                    path="/speedtest"
                    element={
                      <SpeedTestPage />
                    }
                  />
                  <Route
                    path="/runtime-repair"
                    element={
                      <RuntimeRepairPage />
                    }
                  />
                  <Route
                    path="/app-manager"
                    element={
                      <AppManagerPage />
                    }
                  />
                  <Route
                    path="/vtx-virtualization"
                    element={
                      <VtxVirtualizationPage />
                    }
                  />
                  <Route
                    path="/hidden-features"
                    element={
                      <HiddenFeaturesPage />
                    }
                  />
                  <Route
                    path="/context-menu"
                    element={
                      <ContextMenuManagerPage />
                    }
                  />
                  <Route
                    path="/download-accelerator"
                    element={
                      <DownloadAcceleratorPage />
                    }
                  />
                  <Route
                    path="/nvidia-recording"
                    element={
                      <NvidiaRecordingPage />
                    }
                  />
                  <Route
                    path="/vac-repair"
                    element={
                      <VacRepairPage />
                    }
                  />
                  <Route
                    path="/time-sync"
                    element={
                      <TimeSyncPage />
                    }
                  />
                  <Route
                    path="/screen-test"
                    element={
                      <ScreenTestPage />
                    }
                  />
                  <Route
                    path="/bsod-log"
                    element={
                      <BsodLogPage />
                    }
                  />
                  <Route
                    path="/color-picker"
                    element={
                      <ColorPickerPage />
                    }
                  />
                  <Route
                    path="/ocr"
                    element={
                      <OcrPage />
                    }
                  />
                  <Route
                    path="/ai-image"
                    element={
                      <AiImagePage />
                    }
                  />
                  <Route
                    path="/long-screenshot"
                    element={<Navigate to="/screenshot?tab=long" replace />}
                  />
                  <Route
                    path="/mouse-polling"
                    element={
                      <MousePollingPage />
                    }
                  />
                  <Route
                    path="/disk-benchmark"
                    element={
                      <DiskBenchmarkPage />
                    }
                  />
                  <Route
                    path="/dns-probe"
                    element={
                      <DnsProbePage />
                    }
                  />
                  <Route
                    path="/optimize/ping-monitor"
                    element={
                      <PingMonitorPage />
                    }
                  />
                  <Route path="/optimize/checkup" element={<Navigate to="/checkup" replace />} />
                  <Route
                    path="/optimize/rollback"
                    element={
                      <RollbackCenterPage />
                    }
                  />
                  <Route
                    path="/checkup"
                    element={
                      <SystemCheckupPage />
                    }
                  />
                  <Route
                    path="/custom-optimize"
                    element={
                      <CustomOptimizePage />
                    }
                  />
                  <Route
                    path="/sys-check"
                    element={
                      <SysCheckPage />
                    }
                  />
                  <Route
                    path="/file-kit"
                    element={
                      <FileKitPage />
                    }
                  />
                  <Route
                    path="/guard-kit"
                    element={
                      <GuardKitPage />
                    }
                  />
                  <Route
                    path="/monitor-center"
                    element={
                      <MonitorCenterPage />
                    }
                  />
                  <Route
                    path="/security-center"
                    element={
                      <SecurityCenterPage />
                    }
                  />
                  <Route
                    path="/boost-center"
                    element={
                      <BoostCenterPage />
                    }
                  />
                  <Route
                    path="/ops-center"
                    element={
                      <OpsCenterPage />
                    }
                  />
                  <Route
                    path="/screenshot"
                    element={
                      <ScreenshotPage />
                    }
                  />
                  <Route
                    path="/key-rollover"
                    element={
                      <KeyRolloverPage />
                    }
                  />
                  <Route
                    path="/pin-window"
                    element={
                      <PinWindowPage />
                    }
                  />
                  <Route
                    path="/clipboard-history"
                    element={
                      <ClipboardHistoryPage />
                    }
                  />
                  <Route
                    path="/optimize/screen-off"
                    element={
                      <ScreenOffPage />
                    }
                  />
                  <Route
                    path="/optimize/memory-rank"
                    element={
                      <MemoryRankPage />
                    }
                  />
                  {/* 兜底：任何没登记的路径都回老家。之前没有这条，地址栏一旦落到不存在的
                      路径（后台链接写错、外部唤起带了怪参数），主页被 display:none 藏起来、
                      Routes 又匹配不到任何东西，整窗就是一片空白。 */}
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
                </Suspense>
              </PageErrorBoundary>
          )}
          </>
          )}
        </MainLayout>

        <EyeRestOverlay />
        <UpdateModal onVisibleChange={setUpdateVisible} hidden={!updateAllowed} />
        <ImportantAnnouncementModal onVisibleChange={setAnnouncementVisible} />
        <DynamicIslandHost />
        <AccelIslandBridge />
    </>
  );
}

export default App;
