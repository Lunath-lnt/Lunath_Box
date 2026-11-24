import { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge,
  Box,
  Button,
  HStack,
  Heading,
  Progress,
  SimpleGrid,
  Slider,
  SliderFilledTrack,
  SliderThumb,
  SliderTrack,
  Switch,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  BatteryCharging,
  Film,
  FolderOpen,
  Gauge,
  Maximize,
  Monitor,
  Moon,
  Play,
  RotateCcw,
  Square,
  Volume2,
  Zap,
} from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useThemeColor } from "@/contexts/theme-color-context";
import {
  DEFAULT_WALLPAPER_SETTINGS,
  closeWallpaperEngine,
  getWallpaperSettings,
  isWallpaperEngineRunning,
  openWallpaperEngine,
  pickWallpaperVideo,
  prepareWallpaperVideo,
  saveWallpaperSettings,
  type PolicyAction,
  type WallpaperSettings,
} from "@/lib/wallpaper";
import { transcodeVideoToFile } from "@/lib/video-transcode";

/** 分辨率预设：把视频重新编码成另一个文件（像剪辑软件的「导出为」） */
const RESOLUTION_PRESETS = [
  { label: "1280 × 720 (720P)", value: "1280x720" },
  { label: "1920 × 1080 (1080P)", value: "1920x1080" },
  { label: "2560 × 1440 (2K)", value: "2560x1440" },
  { label: "3840 × 2160 (4K)", value: "3840x2160" },
  { label: "1280 × 800 (16:10)", value: "1280x800" },
  { label: "3440 × 1440 (带鱼屏)", value: "3440x1440" },
];

const FIT_OPTIONS = [
  { value: "cover", label: "铺满裁切（推荐）" },
  { value: "contain", label: "完整显示（留黑边）" },
  { value: "fill", label: "拉伸填满" },
];
const FPS_OPTIONS = [
  { value: "0", label: "跟随原始帧率" },
  { value: "24", label: "24 帧" },
  { value: "30", label: "30 帧" },
  { value: "60", label: "60 帧" },
];
const EXPORT_FPS_OPTIONS = FPS_OPTIONS.filter((option) => option.value !== "0");
const BITRATE_OPTIONS = [
  { value: "4", label: "4 Mbps（小）" },
  { value: "8", label: "8 Mbps（推荐）" },
  { value: "16", label: "16 Mbps（高）" },
  { value: "30", label: "30 Mbps（极高）" },
];

const ACTION_LABEL: Record<PolicyAction, string> = {
  keep: "保持运行",
  pause: "暂停",
  stop: "停止",
};

/** 四项性能策略：每种条件都能单独选 保持运行 / 暂停 / 停止 */
const POLICY_ROWS: Array<{
  key: "policyBattery" | "policyLocked" | "policyFullscreen" | "policyAudio";
  label: string;
  icon: React.ReactNode;
}> = [
  {
    key: "policyBattery",
    label: "使用电池时",
    icon: <BatteryCharging size={16} />,
  },
  {
    key: "policyLocked",
    label: "电脑熄屏 / 锁屏时",
    icon: <Moon size={16} />,
  },
  {
    key: "policyFullscreen",
    label: "有应用全屏时",
    icon: <Maximize size={16} />,
  },
  {
    key: "policyAudio",
    label: "系统播放声音时",
    icon: <Volume2 size={16} />,
  },
];

export default function WallpaperEnginePage() {
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const labelColor = useColorModeValue("gray.700", "#e5e5e5");
  const borderColor = useColorModeValue("gray.200", "#333333");

  const [settings, setSettings] = useState<WallpaperSettings>(DEFAULT_WALLPAPER_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [running, setRunning] = useState(false);
  const [meta, setMeta] = useState<{ w: number; h: number; duration: number } | null>(null);
  const [busy, setBusy] = useState("");
  const [exportResolution, setExportResolution] = useState("1920x1080");
  const [exportFps, setExportFps] = useState("30");
  const [exportBitrate, setExportBitrate] = useState("8");
  const [exporting, setExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [exportMsg, setExportMsg] = useState("");
  const [pageError, setPageError] = useState("");
  const [prepMsg, setPrepMsg] = useState("");
  const saveTimer = useRef(0);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ stage: string; percent: number | null }>("wallpaper-video-preparation-progress", (event) => {
      const { stage, percent } = event.payload;
      setPrepMsg(percent != null ? `${stage} ${Math.round(percent)}%` : stage);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    (async () => {
      const s = await getWallpaperSettings();
      setSettings(s);
      setRunning(await isWallpaperEngineRunning());
      setLoaded(true);
    })().catch(() => {
      setPageError("壁纸设置暂时无法读取，请重新打开此页重试。");
      setLoaded(true);
    });
  }, []);

  // 运行状态以引擎窗口的真实存活为准：开机自启/保存设置拉起窗口比页面挂载晚，
  // 只在挂载时查一次会一直显示“未运行”（概率性）；这里每 2 秒同步一次。
  useEffect(() => {
    let disposed = false;
    const sync = async () => {
      try {
        const alive = await isWallpaperEngineRunning();
        if (!disposed) setRunning(alive);
      } catch {
        /* ignore */
      }
    };
    void sync();
    const timer = window.setInterval(sync, 2000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  /** 改设置：本地即时生效 + 400ms 防抖落盘（避免拖音量条时疯狂写盘） */
  const patch = useCallback((next: Partial<WallpaperSettings>) => {
    setSettings((prev) => {
      const merged = { ...prev, ...next };
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        void saveWallpaperSettings(merged).catch(() => setPageError("设置未能保存，请重试。"));
      }, 400);
      return merged;
    });
  }, []);

  // 读视频元信息（分辨率/时长）用于展示
  useEffect(() => {
    if (!settings.videoPath) {
      setMeta(null);
      return;
    }
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.src = convertFileSrc(settings.videoPath);
    const onMeta = () => {
      setMeta({
        w: probe.videoWidth,
        h: probe.videoHeight,
        duration: Number.isFinite(probe.duration) ? probe.duration : 0,
      });
    };
    probe.addEventListener("loadedmetadata", onMeta, { once: true });
    probe.addEventListener("error", () => setMeta(null), { once: true });
    return () => {
      probe.removeAttribute("src");
    };
  }, [settings.videoPath]);

  const handlePick = useCallback(async () => {
    setBusy("pick");
    setPageError("");
    setPrepMsg("正在打开视频选择器…");
    try {
      const { sourcePath, prepared } = await pickWallpaperVideo(settings.fpsCap);
      if (!prepared) return;
      const next: Partial<WallpaperSettings> = {
        videoPath: prepared.videoPath,
        sourcePath,
        prepared: prepared.prepared,
        enabled: true,
      };
      patch(next);
      await saveWallpaperSettings({ ...settings, ...next });
      await openWallpaperEngine();
      setRunning(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("未选择") && !message.includes("已取消")) {
        setPageError("视频未能导入：" + message);
      }
    } finally {
      setBusy("");
      setPrepMsg("");
    }
  }, [patch, settings]);

  /** 改帧率：按新帧率重新生成成品文件（存在视频目录 Lunath_Box_Wallpaper），播放成品而不是实时抽帧 */
  const handleFpsChange = useCallback(async (value: string) => {
    const cap = Number(value);
    const source = settings.sourcePath || settings.videoPath;
    if (!source) {
      patch({ fpsCap: cap });
      return;
    }
    setBusy("pick");
    setPageError("");
    setPrepMsg(cap > 0 ? `正在生成 ${cap} fps 成品…` : "正在生成原始帧率成品…");
    try {
      const prepared = await prepareWallpaperVideo(source, false, cap);
      const next: Partial<WallpaperSettings> = {
        fpsCap: cap,
        videoPath: prepared.videoPath,
        sourcePath: source,
        prepared: prepared.prepared,
      };
      patch(next);
      await saveWallpaperSettings({ ...settings, ...next });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setPageError("帧率成品生成失败：" + message);
    } finally {
      setBusy("");
      setPrepMsg("");
    }
  }, [patch, settings]);

  const handleToggleEngine = useCallback(async () => {
    setBusy("engine");
    setPageError("");
    try {
      if (!running && !settings.videoPath) {
        setPageError("请先导入一段视频。");
        return;
      }
      if (running) {
        await closeWallpaperEngine();
        const next: Partial<WallpaperSettings> = { enabled: false };
        patch(next);
        setRunning(false);
      } else {
        const merged = { ...settings, enabled: true };
        await saveWallpaperSettings(merged);
        await openWallpaperEngine();
        setRunning(true);
      }
    } catch (error) {
      setPageError("壁纸状态未能切换：" + (error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy("");
    }
  }, [patch, running, settings]);

  const handleExport = useCallback(async () => {
    if (!settings.videoPath || exporting) return;
    const [wStr, hStr] = exportResolution.split("x");
    setExporting(true);
    setExportPct(0);
    setExportMsg("准备转码…");
    try {
      const out = await transcodeVideoToFile(settings.videoPath, "wallpaper_" + Date.now(), {
        width: Number(wStr),
        height: Number(hStr),
        fps: Number(exportFps),
        bitrateMbps: Number(exportBitrate),
        keepAudio: !settings.muted,
        onProgress: (pct, msg) => {
          setExportPct(pct);
          setExportMsg(msg);
        },
      });
      setExportMsg("已导出到 " + out);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setExportMsg(message === "已取消" ? "已取消导出" : "转码失败：" + message);
    } finally {
      setExporting(false);
    }
  }, [exportBitrate, exportFps, exportResolution, exporting, settings.muted, settings.videoPath]);

  if (!loaded) {
    return (
      <Box p={6}>
        <Text color={subColor}>正在读取动态壁纸设置…</Text>
      </Box>
    );
  }

  return (
    <Box p={6} overflowY="auto" h="full">
      <VStack align="stretch" spacing={5} maxW="min(70rem, 100%)" mx="auto">
        {pageError && <Box role="alert" p={3} borderRadius="lg" bg="red.500" color="white" fontSize="sm">{pageError}</Box>}
        <HStack justify="space-between" align="flex-start" flexWrap="wrap" gap={3}>
          <Box>
            <Heading size="md" color={labelColor}>
              桌面动态壁纸
            </Heading>
            <Text color={subColor} fontSize="sm" mt={1}>
              把喜欢的视频铺到桌面，不遮挡图标。
            </Text>
          </Box>
          <HStack spacing={3}>
            <Badge
              px={2}
              py={0.5}
              borderRadius="full"
              fontSize="xs"
              color={running ? "green.400" : "gray.400"}
              bg={running ? "rgba(72,187,120,0.15)" : "rgba(128,128,128,0.15)"}
            >
              {running ? "壁纸运行中" : "壁纸未运行"}
            </Badge>
            <Button
              size="sm"
              colorScheme={running ? "red" : "teal"}
              variant={running ? "outline" : "solid"}
              isLoading={busy === "engine"}
              leftIcon={running ? <Square size={14} /> : <Play size={14} />}
              onClick={handleToggleEngine}
            >
              {running ? "停止壁纸" : "启动壁纸"}
            </Button>
          </HStack>
        </HStack>

        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={4}>
            <HStack spacing={2}>
              <Film size={16} color={activeColor} />
              <Text fontWeight="medium" color={labelColor}>
                壁纸视频
              </Text>
            </HStack>
            <HStack spacing={3} flexWrap="wrap">
              <Button
                size="sm"
                variant="outline"
                colorScheme="teal"
                leftIcon={<FolderOpen size={14} />}
                isLoading={busy === "pick"}
                onClick={handlePick}
              >
                {busy === "pick" ? "处理视频…" : "导入视频"}
              </Button>
              <Text fontSize="sm" color={settings.videoPath ? labelColor : subColor} wordBreak="break-all">
                {settings.videoPath || "选择常见格式的视频，不兼容时自动转换。"}
              </Text>
              {settings.prepared && (
                <Text fontSize="xs" color={subColor}>
                  已生成成品（{settings.fpsCap > 0 ? `${settings.fpsCap} fps` : "原始帧率"}），播放时直接解码，不再实时抽帧。
                </Text>
              )}
            </HStack>
            {busy === "pick" && prepMsg && <Progress size="xs" colorScheme="teal" isIndeterminate />}
            {busy === "pick" && prepMsg && <Text fontSize="xs" color={subColor}>{prepMsg}</Text>}
            {meta && (
              <HStack spacing={6} fontSize="sm" color={subColor} flexWrap="wrap">
                <Text>
                  原始分辨率 {meta.w} × {meta.h}
                </Text>
                <Text>时长 {meta.duration.toFixed(1)} 秒</Text>

              </HStack>
            )}
            <SimpleGrid columns={{ base: 1, md: 3 }} spacing={4}>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  填充方式
                </Text>
                <CustomSelect aria-label="填充方式" width="100%" value={settings.fitMode} onChange={(value) => patch({ fitMode: value as WallpaperSettings["fitMode"] })} options={FIT_OPTIONS} />
              </Box>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  播放帧率
                </Text>
                <CustomSelect aria-label="播放帧率" width="100%" value={String(settings.fpsCap)} onChange={handleFpsChange} options={FPS_OPTIONS} disabled={busy === "pick"} />
              </Box>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  声音
                </Text>
                <HStack spacing={3} h="2rem">
                  <Switch isChecked={!settings.muted} onChange={(e) => patch({ muted: !e.target.checked })} />
                  <Text fontSize="sm" color={subColor}>
                    {settings.muted ? "静音" : "有声"}
                  </Text>
                </HStack>
              </Box>
            </SimpleGrid>
            {!settings.muted && (
              <HStack spacing={3} className="lunathbox-panel">
                <Text fontSize="sm" color={subColor} minW="2.5rem">
                  音量
                </Text>
                <Slider value={settings.volume * 100} onChange={(v) => patch({ volume: v / 100 })} max={100} flex={1}>
                  <SliderTrack>
                    <SliderFilledTrack bg={activeColor} />
                  </SliderTrack>
                  <SliderThumb />
                </Slider>
                <Text fontSize="sm" color={subColor} minW="2.75rem" textAlign="right">
                  {Math.round(settings.volume * 100)}%
                </Text>
              </HStack>
            )}
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={4}>
            <HStack spacing={2}>
              <Gauge size={16} color={activeColor} />
              <Text fontWeight="medium" color={labelColor}>
                分辨率转码导出
              </Text>

            </HStack>
            <SimpleGrid columns={{ base: 1, md: 3 }} spacing={4}>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  目标分辨率
                </Text>
                <CustomSelect aria-label="目标分辨率" width="100%" value={exportResolution} onChange={setExportResolution} options={RESOLUTION_PRESETS} />
              </Box>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  导出帧率
                </Text>
                <CustomSelect aria-label="导出帧率" width="100%" value={exportFps} onChange={setExportFps} options={EXPORT_FPS_OPTIONS} />
              </Box>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  视频码率
                </Text>
                <CustomSelect aria-label="视频码率" width="100%" value={exportBitrate} onChange={setExportBitrate} options={BITRATE_OPTIONS} />
              </Box>
            </SimpleGrid>
            {exporting && <Progress value={exportPct} size="xs" borderRadius="full" colorScheme="teal" />}
            {exportMsg && (
              <Text fontSize="xs" color={subColor} wordBreak="break-all">
                {exportMsg}
              </Text>
            )}
            <HStack spacing={3}>
              <Button
                size="sm"
                colorScheme="teal"
                leftIcon={<Film size={14} />}
                isLoading={exporting}
                isDisabled={!settings.videoPath}
                onClick={handleExport}
              >
                导出为新文件
              </Button>
              {exporting && <Text fontSize="sm" color={subColor}>导出时会另存新文件，不会覆盖原视频。</Text>}
            </HStack>
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={2}>
            <HStack spacing={2} mb={1}>
              <Zap size={16} color={activeColor} />
              <Text fontWeight="medium" color={labelColor}>
                性能策略
              </Text>

            </HStack>
            {POLICY_ROWS.map((row) => (
              <HStack
                key={row.key}
                justify="space-between"
                flexWrap="wrap"
                gap={2}
                py={2}
                borderBottom="1px solid"
                borderColor={borderColor}
              >
                <HStack spacing={2} color={labelColor} minW="min(15rem, 100%)">
                  {row.icon}
                  <VStack align="start" spacing={0}>
                    <Text fontSize="sm" fontWeight="medium">
                      {row.label}
                    </Text>

                  </VStack>
                </HStack>
                <HStack spacing={1}>
                  {(["keep", "pause", "stop"] as PolicyAction[]).map((action) => (
                    <Button
                      key={action}
                      size="xs"
                      variant={settings[row.key] === action ? "solid" : "outline"}
                      colorScheme={settings[row.key] === action ? "teal" : "gray"}
                      onClick={() => patch({ [row.key]: action } as Partial<WallpaperSettings>)}
                    >
                      {ACTION_LABEL[action]}
                    </Button>
                  ))}
                </HStack>
              </HStack>
            ))}
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={4}>
            <HStack spacing={2}>
              <Monitor size={16} color={activeColor} />
              <Text fontWeight="medium" color={labelColor}>
                运行与启动
              </Text>
            </HStack>
            <HStack justify="space-between" flexWrap="wrap" gap={2}>
              <Box>
                <Text fontSize="sm" color={labelColor}>
                  低功耗档（极致优化）
                </Text>
              </Box>
              <Switch isChecked={settings.lowPower} onChange={(e) => patch({ lowPower: e.target.checked })} />
            </HStack>
            <HStack justify="space-between" flexWrap="wrap" gap={2}>
              <Box>
                <Text fontSize="sm" color={labelColor}>
                  允许硬件加速解码
                </Text>
              </Box>
              <Switch
                isChecked={settings.hardwareAccel}
                onChange={(e) => patch({ hardwareAccel: e.target.checked })}
              />
            </HStack>
            <HStack justify="space-between" flexWrap="wrap" gap={2}>
              <Box>
                <Text fontSize="sm" color={labelColor}>
                  启动程序时同时启动动态壁纸
                </Text>
              </Box>
              <Switch
                isChecked={settings.autostartWithApp}
                onChange={(e) => patch({ autostartWithApp: e.target.checked })}
              />
            </HStack>
            <HStack justify="space-between" flexWrap="wrap" gap={2}>
              <Box>
                <Text fontSize="sm" color={labelColor}>
                  退出主程序时保留动态壁纸运行
                </Text>
              </Box>
              <Switch
                isChecked={settings.keepAfterMainExit}
                onChange={(e) => patch({ keepAfterMainExit: e.target.checked })}
              />
            </HStack>
            <HStack spacing={3} pt={1}>
              <Button
                size="sm"
                variant="outline"
                leftIcon={<RotateCcw size={14} />}
                onClick={() => {
                  const next = { ...DEFAULT_WALLPAPER_SETTINGS, videoPath: settings.videoPath };
                  setSettings(next);
                  void saveWallpaperSettings(next).catch(() => setPageError("默认设置未能保存，请重试。"));
                }}
              >
                恢复默认策略
              </Button>

            </HStack>
          </VStack>
        </LiquidGlassCard>
      </VStack>
    </Box>
  );
}
