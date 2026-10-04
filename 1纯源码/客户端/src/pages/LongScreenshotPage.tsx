/**
 * 长截图：把当前前台窗口逐屏滚动并拼成一张长图。
 *
 * 点开始后先倒计时几秒，用户把要截的窗口切到前台，程序才开始抓帧与注入滚轮；
 * 期间可以随时停止，停止或滚到底之后已经把抓到的部分拼好存盘，不会白跑。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, Spinner, useColorModeValue, useToast } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, CheckSquare, Copy, FolderOpen, MoveVertical, Square, Timer } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface LongShotResult {
  file_name: string;
  full_path: string;
  width: number;
  height: number;
  frames: number;
  size_bytes: number;
  saved_at: string;
  note: string;
}

const COUNTDOWN_SECONDS = 3;

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

export default function LongScreenshotPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const navPosition = useNavPosition();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const labelColor = useColorModeValue("gray.700", "#cccccc");
  const adaptiveTitle = useAdaptiveTextColor();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const [maxFrames, setMaxFrames] = useState<number>(40);
  const [wheelClicks, setWheelClicks] = useState<number>(3);
  const [countdown, setCountdown] = useState<number>(0);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<LongShotResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const stopCountdown = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setCountdown(0);
  }, []);

  useEffect(() => () => stopCountdown(), [stopCountdown]);

  // 后台跑的时候每 800ms 确认一次状态，避免线程结束后界面还停在"进行中"
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    const id = window.setInterval(() => {
      invoke<boolean>("long_screenshot_running")
        .then((busy) => {
          if (!cancelled && !busy) setRunning(false);
        })
        .catch(() => {});
    }, 800);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [running]);

  const startCapture = useCallback(async () => {
    setError(null);
    setResult(null);
    setRunning(true);
    try {
      const res = await invoke<LongShotResult>("take_long_screenshot", {
        maxFrames,
        wheelClicks: -wheelClicks,
      });
      setResult(res);
      toast({
        title: t("longShot.doneToast"),
        description: `${res.width} × ${res.height} · ${formatBytes(res.size_bytes)}`,
        status: "success",
        duration: 4000,
        isClosable: true,
      });
    } catch (err) {
      const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setRunning(false);
    }
  }, [maxFrames, wheelClicks, toast, t]);

  const handleStart = useCallback(() => {
    if (running || countdown > 0) return;
    setError(null);
    setResult(null);
    setCountdown(COUNTDOWN_SECONDS);
    timerRef.current = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          stopCountdown();
          void startCapture();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, [running, countdown, startCapture, stopCountdown]);

  const handleCancel = useCallback(() => {
    invoke("cancel_long_screenshot").catch(() => {});
  }, []);

  const handleAbort = useCallback(() => {
    if (countdown > 0) {
      stopCountdown();
      return;
    }
    handleCancel();
  }, [countdown, stopCountdown, handleCancel]);

  const copyPath = useCallback(async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.full_path);
      toast({ title: t("longShot.pathCopied"), status: "success", duration: 1500, isClosable: true });
    } catch {
      toast({ title: result.full_path, status: "info", duration: 4000, isClosable: true });
    }
  }, [result, toast, t]);

  const openDir = useCallback(() => {
    invoke("open_screenshot_dir").catch((err) => setError(String(err)));
  }, []);

  const busy = running || countdown > 0;

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <MoveVertical color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("longShot.title")}
              </Heading>
            </HStack>
          </HStack>
          <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={busy ? "green" : "gray"}>
            {busy ? t("longShot.badgeRunning") : t("longShot.badgeIdle")}
          </Badge>
        </HStack>

        <Text fontSize="sm" color={subColor} px={1}>
          {t("longShot.desc")}
        </Text>

        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={4}>
            <HStack spacing={3} wrap="wrap">
              <Box flex={1} minW="180px">
                <Text fontSize="xs" color={labelColor} mb={1}>
                  {t("longShot.maxFrames")}
                </Text>
                <CustomSelect
                  value={String(maxFrames)}
                  onChange={(v) => setMaxFrames(Number(v))}
                  options={[
                    { value: "20", label: t("longShot.frames20") },
                    { value: "40", label: t("longShot.frames40") },
                    { value: "80", label: t("longShot.frames80") },
                    { value: "120", label: t("longShot.frames120") },
                  ]}
                  width="160px"
                />
              </Box>
              <Box flex={1} minW="180px">
                <Text fontSize="xs" color={labelColor} mb={1}>
                  {t("longShot.wheelStep")}
                </Text>
                <CustomSelect
                  value={String(wheelClicks)}
                  onChange={(v) => setWheelClicks(Number(v))}
                  options={[
                    { value: "1", label: t("longShot.wheel1") },
                    { value: "3", label: t("longShot.wheel3") },
                    { value: "5", label: t("longShot.wheel5") },
                    { value: "8", label: t("longShot.wheel8") },
                  ]}
                  width="160px"
                />
              </Box>
            </HStack>

            <HStack spacing={3} wrap="wrap">
              <Button colorScheme="blue" onClick={handleStart} isDisabled={busy} minW="150px">
                <HStack spacing={2}>
                  <Timer size={16} />
                  <Text>
                    {countdown > 0 ? `${t("longShot.counting")} ${countdown}` : t("longShot.start")}
                  </Text>
                </HStack>
              </Button>
              <Button variant="outline" onClick={handleAbort} isDisabled={!busy}>
                <HStack spacing={2}>
                  <Square size={16} />
                  <Text>{t("longShot.stop")}</Text>
                </HStack>
              </Button>
            </HStack>

            <Text fontSize="xs" color={subColor}>
              {t("longShot.hint")}
            </Text>
          </VStack>
        </LiquidGlassCard>

        {running && (
          <LiquidGlassCard p={4}>
            <HStack spacing={3}>
              <Spinner size="sm" color="#22C55E" />
              <Text fontSize="sm" color={labelColor}>
                {t("longShot.capturing")}
              </Text>
            </HStack>
          </LiquidGlassCard>
        )}

        {result && (
          <LiquidGlassCard p={5}>
            <VStack align="stretch" spacing={3}>
              <HStack spacing={2}>
                <CheckSquare size={18} color="#22C55E" />
                <Text fontSize="md" fontWeight="semibold" color={adaptiveTitle.text}>
                  {t("longShot.resultTitle")}
                </Text>
              </HStack>
              <VStack align="stretch" spacing={1}>
                <Text fontSize="sm" color={labelColor} wordBreak="break-all">
                  {result.file_name}
                </Text>
                <Text fontSize="xs" color={subColor} wordBreak="break-all">
                  {result.full_path}
                </Text>
              </VStack>
              <HStack spacing={6} wrap="wrap">
                <Text fontSize="sm" color={labelColor}>
                  {result.width} × {result.height}
                </Text>
                <Text fontSize="sm" color={labelColor}>
                  {formatBytes(result.size_bytes)}
                </Text>
                <Text fontSize="sm" color={labelColor}>
                  {t("longShot.framesUsed", { count: result.frames })}
                </Text>
                <Text fontSize="sm" color={subColor}>
                  {result.saved_at}
                </Text>
              </HStack>
              {result.note && (
                <Text fontSize="xs" color={subColor}>
                  {result.note}
                </Text>
              )}
              <HStack spacing={2} wrap="wrap">
                <Button size="sm" variant="outline" onClick={copyPath}>
                  <HStack spacing={1}>
                    <Copy size={14} />
                    <Text>{t("longShot.copyPath")}</Text>
                  </HStack>
                </Button>
                <Button size="sm" variant="outline" onClick={openDir}>
                  <HStack spacing={1}>
                    <FolderOpen size={14} />
                    <Text>{t("longShot.openDir")}</Text>
                  </HStack>
                </Button>
              </HStack>
            </VStack>
          </LiquidGlassCard>
        )}

        {error && (
          <Text fontSize="sm" color="#E53E3E" px={1}>
            {error}
          </Text>
        )}
      </VStack>
    </Box>
  );
}
