/**
 * 截图板块：普通截图与长截图合并在同一页，用顶部标签切换。
 *
 * 快捷键截图：全局热键抓光标所在显示器的整屏像素，按所选清晰度落盘。
 * 截图与写盘都在 Rust 工作线程完成，主窗口隐藏时按热键同样出图。
 * 长截图见 LongScreenshotPanel，两种截图共用同一个保存目录。
 */
import {
  Box,
  Text,
  Heading,
  VStack,
  HStack,
  IconButton,
  Button,
  Badge,
  Switch,
  Slider,
  SliderTrack,
  SliderFilledTrack,
  SliderThumb,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Camera, FolderOpen, Image as ImageIcon, MoveVertical, Settings2 } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { HotkeyRecorder } from "@/components/hotkey-recorder";
import LongScreenshotPanel from "@/components/long-screenshot-panel";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";
import { store } from "@/lib/store";

interface SavedShot {
  fileName: string;
  fullPath: string;
  width: number;
  height: number;
  sizeBytes: number;
  savedAt: string;
  format: string;
}

interface ScreenshotOptions {
  format: string;
  jpegQuality: number;
  saveDir: string;
  defaultDir: string;
  last: SavedShot | null;
  savedCount: number;
}

/// 组合键上限：修饰键最多三个 + 一个主键
const MAX_HOTKEY_KEYS = 4;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function qualityLabel(t: (k: string) => string, q: number): string {
  if (q >= 96) return t("screenshot.qualityMax");
  if (q >= 86) return t("screenshot.qualityHigh");
  return t("screenshot.qualityStd");
}

export default function ScreenshotPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const [searchParams, setSearchParams] = useSearchParams();

  // 长截图是本页的第二个标签，用查询串记住，切风格重挂载后不会弹回普通截图
  const tab = searchParams.get("tab") === "long" ? "long" : "shot";
  const tabs = useMemo(
    () => [
      { id: "shot", label: t("screenshot.tabShot"), icon: <Camera size={14} /> },
      { id: "long", label: t("screenshot.tabLong"), icon: <MoveVertical size={14} /> },
    ],
    [t]
  );

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const sliderBg = useColorModeValue("gray.200", "whiteAlpha.200");

  const [opts, setOpts] = useState<ScreenshotOptions | null>(null);
  const [hotkey, setHotkey] = useState("");
  const [hotkeyEnabled, setHotkeyEnabled] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const loadOptions = useCallback(async () => {
    try {
      setOpts(await invoke<ScreenshotOptions>("get_screenshot_options"));
    } catch (err) {
      console.error("get screenshot options failed:", err);
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    loadOptions();
    (async () => {
      try {
        setHotkey(await invoke<string>("get_screenshot_hotkey"));
        setHotkeyEnabled(await invoke<boolean>("get_screenshot_hotkey_enabled"));
      } catch (err) {
        console.error("load screenshot hotkey failed:", err);
      }
    })();
  }, [loadOptions]);

  // 热键截图的结果由 Rust 侧广播：窗口隐藏时按下，回到本页也能看到提示
  useEffect(() => {
    const unsubs = [
      listen<SavedShot>("screenshot:saved", (e) => {
        setOpts((prev) => (prev ? { ...prev, last: e.payload, savedCount: prev.savedCount + 1 } : prev));
        toast({
          title: t("screenshot.savedToast", { file: e.payload.fileName }),
          status: "success",
          duration: 2500,
          isClosable: true,
        });
      }),
      listen<string>("screenshot:failed", (e) => {
        toast({
          title: t("screenshot.failedToast", { reason: e.payload }),
          status: "error",
          duration: 4000,
          isClosable: true,
        });
      }),
    ];
    return () => {
      unsubs.forEach((p) => p.then((fn) => fn()).catch(() => {}));
    };
  }, [t, toast]);

  const persistOptions = useCallback(
    async (format: string, jpegQuality: number, saveDir: string) => {
      try {
        setOpts(await invoke<ScreenshotOptions>("set_screenshot_options", { format, jpegQuality, saveDir }));
        // 同步写 settings.json，Rust 启动时按这份配置恢复清晰度与目录
        await store.set("screenshot-format", format);
        await store.set("screenshot-jpeg-quality", jpegQuality);
        await store.set("screenshot-save-dir", saveDir);
        await store.save();
      } catch (err) {
        console.error("set screenshot options failed:", err);
        setError(String(err));
      }
    },
    []
  );

  const saveHotkey = useCallback(
    async (shortcut: string) => {
      setError(null);
      try {
        await invoke("set_screenshot_hotkey", { shortcut });
        setHotkey(shortcut);
        await store.set("screenshot-hotkey", shortcut);
        await store.save();
      } catch (err) {
        console.error("set screenshot hotkey failed:", err);
        setError(String(err));
      }
    },
    []
  );

  const toggleHotkey = useCallback(
    async (enabled: boolean) => {
      setError(null);
      try {
        await invoke("set_screenshot_hotkey_enabled", { enabled });
        setHotkeyEnabled(enabled);
        await store.set("screenshot-hotkey-enabled", enabled);
        await store.save();
      } catch (err) {
        console.error("set screenshot hotkey enabled failed:", err);
        setError(String(err));
      }
    },
    []
  );

  const captureNow = useCallback(async () => {
    setCapturing(true);
    setError(null);
    try {
      const shot = await invoke<SavedShot>("take_screenshot");
      setOpts((prev) => (prev ? { ...prev, last: shot, savedCount: prev.savedCount + 1 } : prev));
      toast({
        title: t("screenshot.savedToast", { file: shot.fileName }),
        status: "success",
        duration: 2500,
        isClosable: true,
      });
    } catch (err) {
      console.error("take screenshot failed:", err);
      setError(String(err));
    } finally {
      setCapturing(false);
    }
  }, [t, toast]);

  const chooseDir = useCallback(async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        directory: true,
        multiple: false,
        title: t("screenshot.chooseDir"),
        defaultPath: opts?.saveDir || opts?.defaultDir,
      });
      if (typeof picked !== "string") return;
      await persistOptions(opts?.format ?? "png", opts?.jpegQuality ?? 90, picked);
    } catch (err) {
      console.error("choose screenshot dir failed:", err);
      setError(String(err));
    }
  }, [opts, persistOptions, t]);

  const format = opts?.format ?? "png";
  const quality = opts?.jpegQuality ?? 90;
  const last = opts?.last ?? null;

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <Camera color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("screenshot.title")}
              </Heading>
            </HStack>
          </HStack>
          {tab === "shot" && (
            <Button size="sm" leftIcon={<ImageIcon size={13} />} colorScheme="blue" isLoading={capturing} loadingText={t("screenshot.capturing")} onClick={captureNow}>
              {t("screenshot.captureNow")}
            </Button>
          )}
        </HStack>

        <HStack spacing={2}>
          {tabs.map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={tab === item.id ? "solid" : "outline"}
              colorScheme="blue"
              leftIcon={item.icon}
              onClick={() => setSearchParams(item.id === "long" ? { tab: "long" } : {}, { replace: true })}
            >
              {item.label}
            </Button>
          ))}
        </HStack>

        {error && (
          <Text fontSize="sm" color="#E53E3E">
            {error}
          </Text>
        )}

        {tab === "long" && <LongScreenshotPanel />}

        {tab === "shot" && (
          <VStack align="stretch" spacing={4}>
        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={3}>
            <HStack justify="space-between" flexWrap="wrap">
              <HStack spacing={2}>
                <Settings2 size={16} color={activeColor} />
                <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
                  {t("screenshot.hotkeyLabel")}
                </Text>
              </HStack>
              <HStack spacing={3}>
                <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={hotkey && hotkeyEnabled ? "green" : "gray"}>
                  {hotkeyEnabled ? t("screenshot.enabled") : t("screenshot.disabled")}
                </Badge>
                <Switch
                  size="sm"
                  isChecked={hotkeyEnabled}
                  onChange={(e) => toggleHotkey(e.target.checked)}
                  colorScheme="blue"
                />
              </HStack>
            </HStack>
            <HotkeyRecorder value={hotkey} onChange={saveHotkey} maxKeys={MAX_HOTKEY_KEYS} />
            <Text fontSize="xs" color={subColor}>
              {t("screenshot.hotkeyHint", { max: MAX_HOTKEY_KEYS })}
            </Text>
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={3}>
            <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
              {t("screenshot.clarityLabel")}
            </Text>
            <HStack spacing={2} flexWrap="wrap">
              <Button
                size="sm"
                variant={format === "png" ? "solid" : "outline"}
                colorScheme="blue"
                onClick={() => persistOptions("png", quality, opts?.saveDir ?? "")}
              >
                {t("screenshot.png")}
              </Button>
              <Button
                size="sm"
                variant={format === "jpeg" ? "solid" : "outline"}
                colorScheme="blue"
                onClick={() => persistOptions("jpeg", quality, opts?.saveDir ?? "")}
              >
                {t("screenshot.jpeg")}
              </Button>
            </HStack>
            <Text fontSize="xs" color={subColor}>
              {format === "png" ? t("screenshot.pngDesc") : t("screenshot.jpegDesc")}
            </Text>

            {format === "jpeg" && (
              <VStack align="stretch" spacing={2}>
                <HStack justify="space-between">
                  <Text fontSize="xs" color={subColor}>
                    {t("screenshot.qualityLabel")}
                  </Text>
                  <Text fontSize="xs" fontWeight="bold" color={activeColor}>
                    {quality} · {qualityLabel(t, quality)}
                  </Text>
                </HStack>
                <Slider
                  min={60}
                  max={100}
                  step={1}
                  value={quality}
                  onChangeEnd={(v) => persistOptions(format, v, opts?.saveDir ?? "")}
                  onChange={(v) => setOpts((prev) => (prev ? { ...prev, jpegQuality: v } : prev))}
                >
                  <SliderTrack bg={sliderBg}>
                    <SliderFilledTrack bg={activeColor} />
                  </SliderTrack>
                  <SliderThumb boxSize={4} />
                </Slider>
              </VStack>
            )}
          </VStack>
        </LiquidGlassCard>

        </VStack>
        )}

        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={3}>
            <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
              {t("screenshot.dirLabel")}
            </Text>
            <Box
              p={3}
              borderRadius="lg"
              border="1px solid"
              borderColor={borderColor}
              fontSize="xs"
              wordBreak="break-all"
              color={mainTextColor}
            >
              {opts?.saveDir || opts?.defaultDir || t("screenshot.dirLoading")}
            </Box>
            {!opts?.saveDir && opts?.defaultDir && (
              <Text fontSize="xs" color={subColor}>
                {t("screenshot.usingDefaultDir")}
              </Text>
            )}
            <HStack spacing={2} flexWrap="wrap">
              <Button size="sm" variant="outline" leftIcon={<FolderOpen size={13} />} onClick={chooseDir}>
                {t("screenshot.chooseDir")}
              </Button>
              <Button size="sm" variant="outline" leftIcon={<FolderOpen size={13} />} onClick={() => invoke("open_screenshot_dir").catch((err) => setError(String(err)))}>
                {t("screenshot.openDir")}
              </Button>
              {opts?.saveDir && (
                <Button size="sm" variant="ghost" onClick={() => persistOptions(format, quality, "")}>
                  {t("screenshot.restoreDefaultDir")}
                </Button>
              )}
            </HStack>
          </VStack>
        </LiquidGlassCard>

        {tab === "shot" && (
          <VStack align="stretch" spacing={4}>
        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={2}>
            <HStack justify="space-between">
              <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
                {t("screenshot.lastLabel")}
              </Text>
              <Text fontSize="xs" color={subColor}>
                {t("screenshot.sessionCount", { n: opts?.savedCount ?? 0 })}
              </Text>
            </HStack>
            {last ? (
              <VStack align="stretch" spacing={1}>
                <Text fontSize="sm" color={mainTextColor} wordBreak="break-all">
                  {last.fileName}
                </Text>
                <Text fontSize="xs" color={subColor}>
                  {last.width} × {last.height} · {formatBytes(last.sizeBytes)} · {last.savedAt}
                </Text>
                <Text fontSize="xs" color={subColor} wordBreak="break-all">
                  {last.fullPath}
                </Text>
              </VStack>
            ) : (
              <Text fontSize="sm" color={subColor}>
                {t("screenshot.noLast")}
              </Text>
            )}
          </VStack>
        </LiquidGlassCard>

        <Text fontSize="xs" color={subColor}>
          {t("screenshot.note")}
        </Text>
          </VStack>
        )}
      </VStack>
    </Box>
  );
}
