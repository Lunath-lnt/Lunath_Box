import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Box,
  Button,
  HStack,
  Heading,
  Progress,
  Select,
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
import { useThemeColor } from "@/contexts/theme-color-context";
import {
  DEFAULT_WALLPAPER_SETTINGS,
  closeWallpaperEngine,
  effectiveFpsCap,
  getWallpaperSettings,
  isWallpaperEngineRunning,
  openWallpaperEngine,
  pickWallpaperVideo,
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

const ACTION_LABEL: Record<PolicyAction, string> = {
  keep: "保持运行",
  pause: "暂停",
  stop: "停止",
};

/** 四项性能策略：每种条件都能单独选 保持运行 / 暂停 / 停止 */
const POLICY_ROWS: Array<{
  key: "policyBattery" | "policyLocked" | "policyFullscreen" | "policyAudio";
  label: string;
  desc: string;
  icon: React.ReactNode;
}> = [
  {
    key: "policyBattery",
    label: "使用电池时",
    desc: "笔记本拔掉电源后按此策略执行，省电优先",
    icon: <BatteryCharging size={16} />,
  },
  {
    key: "policyLocked",
    label: "电脑熄屏 / 锁屏时",
    desc: "屏幕没人看的时候没必要继续解码",
    icon: <Moon size={16} />,
  },
  {
    key: "policyFullscreen",
    label: "有应用全屏时",
    desc: "全屏游戏或播放器在前台时让出资源",
    icon: <Maximize size={16} />,
  },
  {
    key: "policyAudio",
    label: "系统播放声音时",
    desc: "其他应用正在出声（默认输出设备有音量峰值）",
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
  const saveTimer = useRef(0);

  useEffect(() => {
    (async () => {
      const s = await getWallpaperSettings();
      setSettings(s);
      setRunning(await isWallpaperEngineRunning());
      setLoaded(true);
    })().catch(() => setLoaded(true));
  }, []);

  /** 改设置：本地即时生效 + 400ms 防抖落盘（避免拖音量条时疯狂写盘） */
  const patch = useCallback((next: Partial<WallpaperSettings>) => {
    setSettings((prev) => {
      const merged = { ...prev, ...next };
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        void saveWallpaperSettings(merged).catch(() => {});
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
    try {
      const path = await pickWallpaperVideo();
      const next: Partial<WallpaperSettings> = { videoPath: path, enabled: true };
      patch(next);
      await saveWallpaperSettings({ ...settings, ...next });
      await openWallpaperEngine();
      setRunning(true);
    } catch {
      // 用户取消选择：不需要提示
    } finally {
      setBusy("");
    }
  }, [patch, settings]);

  const handleToggleEngine = useCallback(async () => {
    setBusy("engine");
    try {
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
      setExportMsg("转码失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setExporting(false);
    }
  }, [exportBitrate, exportFps, exportResolution, exporting, settings.muted, settings.videoPath]);

  const fpsText = useMemo(() => {
    const cap = effectiveFpsCap(settings);
    if (settings.lowPower) return cap > 0 ? "低功耗档 · 上限 " + cap + " 帧" : "低功耗档 · 上限 30 帧";
    return cap > 0 ? "上限 " + cap + " 帧（canvas 抽帧）" : "跟随原始帧率（video 直出，最省）";
  }, [settings]);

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
        <HStack justify="space-between" align="flex-start" flexWrap="wrap" gap={3}>
          <Box>
            <Heading size="md" color={labelColor}>
              桌面动态壁纸
            </Heading>
            <Text color={subColor} fontSize="sm" mt={1}>
              独立组件播放，不占主程序内存；常驻桌面图标层之下，不遮挡、不抢焦点。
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
                导入视频
              </Button>
              <Text fontSize="sm" color={settings.videoPath ? labelColor : subColor} wordBreak="break-all">
                {settings.videoPath || "未选择视频（支持 mp4 / webm / mkv / mov）"}
              </Text>
            </HStack>
            {meta && (
              <HStack spacing={6} fontSize="sm" color={subColor} flexWrap="wrap">
                <Text>
                  原始分辨率 {meta.w} × {meta.h}
                </Text>
                <Text>时长 {meta.duration.toFixed(1)} 秒</Text>
                <Text>{fpsText}</Text>
              </HStack>
            )}
            <SimpleGrid columns={{ base: 1, md: 3 }} spacing={4}>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  填充方式
                </Text>
                <Select
                  size="sm"
                  value={settings.fitMode}
                  onChange={(e) => patch({ fitMode: e.target.value as WallpaperSettings["fitMode"] })}
                >
                  <option value="cover">铺满裁切（推荐）</option>
                  <option value="contain">完整显示（留黑边）</option>
                  <option value="fill">拉伸填满</option>
                </Select>
              </Box>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  播放帧率
                </Text>
                <Select
                  size="sm"
                  value={String(settings.fpsCap)}
                  onChange={(e) => patch({ fpsCap: Number(e.target.value) })}
                >
                  <option value="0">跟随原始帧率</option>
                  <option value="24">24 帧</option>
                  <option value="30">30 帧</option>
                  <option value="60">60 帧</option>
                </Select>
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
              <HStack spacing={3}>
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
              <Text fontSize="xs" color={subColor}>
                （按目标分辨率重新编码并保存为另一个文件，不覆盖原视频）
              </Text>
            </HStack>
            <SimpleGrid columns={{ base: 1, md: 3 }} spacing={4}>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  目标分辨率
                </Text>
                <Select size="sm" value={exportResolution} onChange={(e) => setExportResolution(e.target.value)}>
                  {RESOLUTION_PRESETS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </Select>
              </Box>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  导出帧率
                </Text>
                <Select size="sm" value={exportFps} onChange={(e) => setExportFps(e.target.value)}>
                  <option value="24">24 帧</option>
                  <option value="30">30 帧</option>
                  <option value="60">60 帧</option>
                </Select>
              </Box>
              <Box>
                <Text fontSize="sm" color={labelColor} mb={1}>
                  视频码率
                </Text>
                <Select size="sm" value={exportBitrate} onChange={(e) => setExportBitrate(e.target.value)}>
                  <option value="4">4 Mbps（小）</option>
                  <option value="8">8 Mbps（推荐）</option>
                  <option value="16">16 Mbps（高）</option>
                  <option value="30">30 Mbps（极高）</option>
                </Select>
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
              <Text fontSize="xs" color={subColor}>
                转码按视频真实时长进行（例如 30 秒视频约需 30 秒），期间请不要关闭程序。
              </Text>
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
              <Text fontSize="xs" color={subColor}>
                （满足条件时执行的动作用户自选，条件同时成立按 熄屏 → 全屏 → 电池 → 声音 取一个）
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
                    <Text fontSize="xs" color={subColor}>
                      {row.desc}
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
                <Text fontSize="xs" color={subColor}>
                  强制帧率上限 30 帧并优先 video 直出，笔记本电池模式下最省
                </Text>
              </Box>
              <Switch isChecked={settings.lowPower} onChange={(e) => patch({ lowPower: e.target.checked })} />
            </HStack>
            <HStack justify="space-between" flexWrap="wrap" gap={2}>
              <Box>
                <Text fontSize="sm" color={labelColor}>
                  允许硬件加速解码
                </Text>
                <Text fontSize="xs" color={subColor}>
                  默认开启；关闭后显存占用更低，但 CPU 占用会上升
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
                <Text fontSize="xs" color={subColor}>
                  开机自启/手动打开程序时自动把壁纸挂到桌面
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
                <Text fontSize="xs" color={subColor}>
                  关掉主窗口后程序留在托盘，壁纸继续播放；从托盘退出才会真正结束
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
                  void saveWallpaperSettings(next).catch(() => {});
                }}
              >
                恢复默认策略
              </Button>
              <Text fontSize="xs" color={subColor}>
                不会删除已导入的视频文件
              </Text>
            </HStack>
          </VStack>
        </LiquidGlassCard>
      </VStack>
    </Box>
  );
}
