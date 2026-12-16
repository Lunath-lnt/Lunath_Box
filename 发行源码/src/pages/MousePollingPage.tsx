/**
 * 鼠标回报率探测：后端装一个 WH_MOUSE_LL 钩子采样鼠标移动事件的时间间隔，
 * 前端每 300ms 取一次快照，算出回报率并吸附到常见档位。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, useColorModeValue } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Mouse, Play, Square } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface MouseProbeStats {
  running: boolean;
  sessionEvents: number;
  windowEvents: number;
  estimatedHz: number;
  peakHz: number;
  medianIntervalMs: number;
  /** 相邻间隔标准差（ms），越小越稳 */
  jitterMs: number;
  /** 间隔 95 分位（ms），反映卡顿时的最坏体感 */
  p95Ms: number;
  /** 超过「标称周期 × 1.5」的间隔次数，即迟到/丢帧采样数 */
  lateIntervals: number;
  idleMs: number;
  recentIntervals: number[];
}

const POLL_MS = 300;
const COMMON_RATES = [125, 250, 500, 1000, 2000, 4000, 8000];
const IDLE_MS = 1200;

function snapRate(hz: number): number {
  if (hz <= 0) return 0;
  return COMMON_RATES.reduce(
    (best, rate) => (Math.abs(rate - hz) < Math.abs(best - hz) ? rate : best),
    COMMON_RATES[0],
  );
}

export default function MousePollingPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const barColor = useColorModeValue("gray.200", "whiteAlpha.200");

  const [stats, setStats] = useState<MouseProbeStats | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const stop = useCallback(async () => {
    try {
      await invoke("stop_mouse_probe");
    } catch (err) {
      console.error("stop mouse probe failed:", err);
    }
    setRunning(false);
    setStats(null);
  }, []);

  const start = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    try {
      await invoke("start_mouse_probe");
      setRunning(true);
    } catch (err) {
      console.error("start mouse probe failed:", err);
      setError(String(err));
      setRunning(false);
    } finally {
      busyRef.current = false;
    }
  }, []);

  // 采样读数轮询
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    const tick = () => {
      invoke<MouseProbeStats>("get_mouse_probe_stats")
        .then((s) => !cancelled && setStats(s))
        .catch((err) => {
          if (cancelled) return;
          console.error("get mouse probe stats failed:", err);
          setError(String(err));
        });
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [running]);

  // 离开页面就卸钩子，避免后台一直挂着全局钩子
  useEffect(() => {
    return () => {
      if (running) {
        invoke("stop_mouse_probe").catch(() => {});
      }
    };
  }, [running]);

  const estimated = stats?.estimatedHz ?? 0;
  const snapped = snapRate(estimated);
  const idle = !stats || stats.idleMs > IDLE_MS;
  const intervals = stats ? [...stats.recentIntervals].reverse() : [];
  const maxInterval = intervals.length ? Math.max(...intervals) : 0;

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <Mouse color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("mousePolling.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Badge
              px={2}
              py={0.5}
              borderRadius="full"
              fontSize="xs"
              colorScheme={running ? "green" : "gray"}
            >
              {running ? t("mousePolling.probing") : t("mousePolling.idle")}
            </Badge>
            {running ? (
              <Button size="sm" leftIcon={<Square size={13} />} variant="outline" onClick={() => stop()}>
                {t("mousePolling.stop")}
              </Button>
            ) : (
              <Button size="sm" leftIcon={<Play size={13} />} colorScheme="blue" onClick={() => start()}>
                {t("mousePolling.start")}
              </Button>
            )}
          </HStack>
        </HStack>

        {error && (
          <Text fontSize="sm" color="#E53E3E">
            {error}
          </Text>
        )}

        <LiquidGlassCard p={5}>
          <VStack spacing={1} align="center">
            <Text
              fontSize={{ base: "5xl", lg: "6xl" }}
              fontWeight="bold"
              color={running && !idle ? activeColor : subColor}
              lineHeight="1"
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {running && estimated > 0 ? Math.round(estimated) : "--"}
            </Text>
            <Text fontSize="sm" color={subColor}>
              {t("mousePolling.hz")}
            </Text>
            {running && snapped > 0 && (
              <Text fontSize="sm" color={activeColor} fontWeight="medium">
                {t("mousePolling.nearest")} ≈ {snapped} Hz
              </Text>
            )}
            <Text fontSize="xs" color={subColor} mt={1}>
              {running
                ? idle
                  ? t("mousePolling.moveMouse")
                  : t("mousePolling.moving")
                : t("mousePolling.startHint")}
            </Text>
          </VStack>
        </LiquidGlassCard>

        <Box display="grid" gridTemplateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }} gap={3}>
          {[
            { label: t("mousePolling.median"), value: stats && stats.medianIntervalMs > 0 ? `${stats.medianIntervalMs.toFixed(3)} ms` : "--" },
            { label: t("mousePolling.peak"), value: stats && stats.peakHz > 0 ? `${Math.round(stats.peakHz)} Hz` : "--" },
            { label: t("mousePolling.windowEvents"), value: stats ? String(stats.windowEvents) : "--" },
            { label: t("mousePolling.sessionEvents"), value: stats ? String(stats.sessionEvents) : "--" },
            { label: t("mousePolling.jitter"), value: stats && stats.jitterMs > 0 ? `${stats.jitterMs.toFixed(3)} ms` : "--" },
            { label: t("mousePolling.p95"), value: stats && stats.p95Ms > 0 ? `${stats.p95Ms.toFixed(3)} ms` : "--" },
            { label: t("mousePolling.lateIntervals"), value: stats ? String(stats.lateIntervals) : "--" },
          ].map((cell) => (
            <LiquidGlassCard key={cell.label} p={3}>
              <VStack spacing={0.5} align="start">
                <Text
                  fontSize="lg"
                  fontWeight="bold"
                  color={mainTextColor}
                  noOfLines={1}
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {cell.value}
                </Text>
                <Text fontSize="xs" color={subColor} noOfLines={1}>
                  {cell.label}
                </Text>
              </VStack>
            </LiquidGlassCard>
          ))}
        </Box>

        <LiquidGlassCard p={3}>
          <VStack align="stretch" spacing={2}>
            <HStack justify="space-between">
              <Text fontSize="xs" color={subColor}>
                {t("mousePolling.intervalSeries")}
              </Text>
              <Text fontSize="xs" color={subColor}>
                {t("mousePolling.intervalUnit")}
              </Text>
            </HStack>
            <Box h="96px" display="flex" alignItems="flex-end" gap="2px">
              {intervals.length === 0 ? (
                <Text fontSize="xs" color={subColor}>
                  {t("mousePolling.noData")}
                </Text>
              ) : (
                intervals.map((v, i) => (
                  <Box
                    key={i}
                    flex={1}
                    minW="2px"
                    h={`${Math.max(4, (v / (maxInterval || 1)) * 100)}%`}
                    bg={i === intervals.length - 1 ? activeColor : barColor}
                    borderRadius="1px"
                  />
                ))
              )}
            </Box>
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={3}>
          <VStack align="stretch" spacing={1}>
            <Text fontSize="xs" fontWeight="semibold" color={mainTextColor}>
              {t("mousePolling.lateNoteTitle")}
            </Text>
            <Text fontSize="xs" color={subColor}>
              {t("mousePolling.lateNote")}
            </Text>
          </VStack>
        </LiquidGlassCard>

        <Text fontSize="xs" color={subColor}>
          {t("mousePolling.note")}
        </Text>
      </VStack>
    </Box>
  );
}
