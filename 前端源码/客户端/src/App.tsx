import { lazy, Suspense } from "react";
import { Routes, Route, useLocation, Navigate } from "react-router-dom";
import { Box } from "@chakra-ui/react";
import { MainLayout } from "./components/ui/main-layout";
import { PageErrorBoundary } from "./components/ui/page-error-boundary";
const HomePage = lazy(() => import("./pages/HomePage"));
const HardwarePage = lazy(() => import("./pages/HardwarePage"));
const ToolsPage = lazy(() => import("./pages/ToolsPage"));
const OptimizePage = lazy(() => import("./pages/OptimizePage"));
const MemoryLimitPage = lazy(() => import("./pages/MemoryLimitPage"));
const MemoryCleanupPage = lazy(() => import("./pages/MemoryCleanupPage"));
const AceOptimizePage = lazy(() => import("./pages/AntiCheatOptimizePage"));
const GameEnvPage = lazy(() => import("./pages/GameEnvPage"));
const DisplayFilterPage = lazy(() => import("./pages/DisplayFilterPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const CrosshairPage = lazy(() => import("./pages/CrosshairPage"));
const DiskHealthPage = lazy(() => import("./pages/DiskHealthPage"));
const OverlayPanelPage = lazy(() => import("./pages/OverlayPanelPage"));
const DeltaForcePage = lazy(() => import("./pages/DeltaForcePage"));
const OtherGunCodePlatformsPage = lazy(() => import("./pages/OtherGunCodePlatformsPage"));
const DeltaForceRoulettePage = lazy(() => import("./pages/DeltaForceRoulettePage"));
const DeltaStatsPage = lazy(() => import("./pages/DeltaStatsPage"));
const MoodPage = lazy(() => import("./pages/MoodPage"));
const BuiltinToolsPage = lazy(() => import("./pages/BuiltinToolsPage"));
const GpuRenamePage = lazy(() => import("./pages/GpuRenamePage"));
const ResolutionConverterPage = lazy(() => import("./pages/ResolutionConverterPage"));
const ShaderCachePage = lazy(() => import("./pages/ShaderCachePage"));
const PowerManagementPage = lazy(() => import("./pages/PowerManagementPage"));
const StorageCleanPage = lazy(() => import("./pages/StorageCleanPage"));
const StartupManagerPage = lazy(() => import("./pages/StartupManagerPage"));
const ContextMenuManagerPage = lazy(() => import("./pages/ContextMenuManagerPage"));
const DownloadAcceleratorPage = lazy(() => import("./pages/DownloadAcceleratorPage"));
const SystemOptimizerPage = lazy(() => import("./pages/SystemOptimizerPage"));
const NetworkOptimizerPage = lazy(() => import("./pages/NetworkOptimizerPage"));
const PeripheralOptimizePage = lazy(() => import("./pages/PeripheralOptimizePage"));
const WindowsUpdatePage = lazy(() => import("./pages/WindowsUpdatePage"));
const DLSSPresetPage = lazy(() => import("./pages/DLSSPresetPage"));
const NvidiaDriverPage = lazy(() => import("./pages/NvidiaDriverPage"));
const NvidiaDriverDownloadPage = lazy(() => import("./pages/NvidiaDriverDownloadPage"));
const EpicFreePage = lazy(() => import("./pages/EpicFreePage"));
const SteamPage = lazy(() => import("./pages/SteamPage"));
const TrayMenuPage = lazy(() => import("./pages/TrayMenuPage"));
const DesktopLyricsPage = lazy(() => import("./pages/DesktopLyricsPage"));
const VerticalOverlayPage = lazy(() => import("./pages/VerticalOverlayPage"));
const SensorMonitorPage = lazy(() => import("./pages/SensorMonitorPage"));
const RuntimeRepairPage = lazy(() => import("./pages/RuntimeRepairPage"));
const AppManagerPage = lazy(() => import("./pages/AppManagerPage"));
const VtxVirtualizationPage = lazy(() => import("./pages/VtxVirtualizationPage"));
const HiddenFeaturesPage = lazy(() => import("./pages/HiddenFeaturesPage"));
const AudioEqPage = lazy(() => import("./pages/AudioEqPage"));
const AutoClickerPage = lazy(() => import("./pages/AutoClickerPage"));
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
import { useAppStartup } from "./contexts/app-startup-context";
import { MusicProvider } from "./contexts/music-context";
const MusicPage = lazy(() => import("./pages/MusicPage"));
import { ImportantAnnouncementModal } from "./components/ImportantAnnouncementModal";
import { DynamicIslandHost } from "./components/ui/dynamic-island";
import { EyeRestOverlay } from "./components/special/eye-rest-overlay";

const KeyboardTestPage = lazy(() => import("./pages/KeyboardTestPage"));
const EyeRestPage = lazy(() => import("./pages/EyeRestPage"));
import { AccelIslandBridge } from "./components/ui/accel-island-bridge";

/** 启动完成后展示一次开屏广告弹窗（ads 为空时不显示任何内容） */
function StartupAdHost() {
  const { splash } = useAds();
  return <StartupAdModal ads={splash} />;
}

function App() {
  const { isStartupComplete } = useAppStartup();
  const location = useLocation();

  // 启动揭示时序：startup(只有启动页，背景与主界面都不挂载)
  //   → bg(初始化彻底完成，先把背景铺出来)
  //   → ui(背景就位，再进入主界面)
  const [phase, setPhase] = useState<"startup" | "bg" | "ui">("startup");
  useEffect(() => {
    if (isStartupComplete) setPhase((p) => (p === "startup" ? "bg" : p));
    else setPhase("startup");
  }, [isStartupComplete]);
  const enterUi = useCallback(() => setPhase((p) => (p === "bg" ? "ui" : p)), []);

  // Tray menu: render standalone, no main layout
  if (location.pathname === "/tray-menu") {
    return (<Suspense fallback={null}><TrayMenuPage /></Suspense>);
  }

  // Desktop lyrics window: render standalone, no main layout
  if (location.pathname === "/desktop-lyrics") {
    return (<Suspense fallback={null}><DesktopLyricsPage /></Suspense>);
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

  // Mood window: standalone, no main layout（主页「心境」卡片点击打开独立窗口）
  if (location.pathname === "/mood") {
    return (<Suspense fallback={null}><MoodPage /></Suspense>);
  }

  // 开机自启(--autostart)模式：后端已离屏预热加载本窗口，前端初始化完成后隐藏到托盘，
  // 复用 minimize_to_tray 正确更新后端可见性并触发 EcoQoS。
  useEffect(() => {
    (async () => {
      try {
        const autostart = await invoke<boolean>("is_autostart_mode");
        if (autostart) await invoke("minimize_to_tray");
      } catch (e) {
        console.error("autostart hide check failed:", e);
      }
    })();
  }, []);

  // 白屏兜底心跳（#35）：每 5 秒告诉后端「渲染进程还活着、JS 还跑得动」，并带上页面自报的可见性。
  // 后端发现窗口可见却 30 秒没心跳（渲染进程崩了 / JS 死循环卡死），就把主窗口 Reload 拉回来。
  useEffect(() => {
    const beat = () => {
      invoke("webview_beat", { pageVisible: document.visibilityState === "visible" }).catch(
        () => {},
      );
    };
    beat();
    const timer = window.setInterval(beat, 5000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <MusicProvider>
      <>
        {/* 启动页留到 ui 阶段再卸载：bg 阶段它正好用自带的 0.4s 淡出与新铺出的背景交叉淡入，
            不会出现"啪"地跳一下。主界面依旧只在完全启动成功后挂载。 */}
        {phase !== "ui" && <SplashScreen />}
        {phase === "ui" && <StartupAdHost />}
        {/* <MiniMusicPlayer /> */}
        <MainLayout phase={phase} onBackgroundReady={enterUi}>
          {/* 主界面在背景就位之后才挂载：启动期不渲染页面树，冷启动明显更稳 */}
          {phase === "ui" && (
          <>
          {/* 主页常驻挂载：路由切换只隐藏、不卸载，避免每次回到主页重新加载硬件信息与快捷启动 */}
          <Box display={location.pathname === "/" ? "block" : "none"}>
            <PageErrorBoundary>
              <HomePage />
            </PageErrorBoundary>
          </Box>
          {/* 工具页常驻挂载：路由切换只隐藏、不卸载，避免每次进入工具页时各栏目（官方/社区/第三方）重新加载 */}
          <Box display={location.pathname === "/tools" ? "block" : "none"}>
            <PageErrorBoundary>
              <ToolsPage />
            </PageErrorBoundary>
          </Box>
          {location.pathname !== "/" && location.pathname !== "/tools" && (
              <PageErrorBoundary resetKey={location.pathname}>
              <Suspense fallback={null}>
              <Routes location={location}>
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
                      <AutoClickerPage />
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
                      <SystemOptimizerPage />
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
                  <Route
                    path="/optimize/checkup"
                    element={
                      <SystemCheckupPage />
                    }
                  />
                  <Route
                    path="/optimize/rollback"
                    element={
                      <RollbackCenterPage />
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
        <UpdateModal />
        <ImportantAnnouncementModal />
        <DynamicIslandHost />
        <AccelIslandBridge />
      </>
    </MusicProvider>
  );
}

export default App;
