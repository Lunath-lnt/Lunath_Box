/**
 * 息屏助手：手动或倒计时向系统广播「关闭显示器」指令（WM_SYSCOMMAND / SC_MONITORPOWER）。
 * 只关屏幕，不睡眠、不关机、不休眠硬盘；动一下鼠标或按键即可恢复。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, Input, useColorModeValue } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Clock, MonitorOff, X } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface ScreenOffState {
  scheduled: boolean;
  remainingSeconds: number;
  targetMinutes: number;
  lastOffAt: string | null;
  lastTrigger: string | null;
}

const PRESETS = [5, 10, 15, 30, 45, 60];
const MAX_MINUTES = 720;

function mmss(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function ScreenOffPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");

  const [state, setState] = useState<ScreenOffState | null>(null);
  const [minutes, setMinutes] = useState(15);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tickingRef = useRef(false);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const pull = useCallback(async () => {
    try {
      setState(await invoke<ScreenOffState>("get_screen_off_state"));
    } catch (err) {
      console.error("get screen off state failed:", err);
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    pull();
  }, [pull]);

  // 定时中每秒刷新倒计时；页面切走就停，后端线程仍会按时关屏
  useEffect(() => {
    if (!state?.scheduled) return;
    if (tickingRef.current) return;
    tickingRef.current = true;
    const id = setInterval(pull, 1000);
    return () => {
      tickingRef.current = false;
      clearInterval(id);
    };
  }, [state?.scheduled, pull]);

  const run = useCallback(
    async (cmd: string, args?: Record<string, unknown>) => {
      setBusy(true);
      setError(null);
      try {
        const next = await invoke<ScreenOffState>(cmd, args);
        setState(next);
      } catch (err) {
        console.error(`${cmd} failed:`, err);
        setError(String(err));
      } finally {
        setBusy(false);
      }
    },
    []
  );

  const scheduled = state?.scheduled ?? false;
  const remaining = state?.remainingSeconds ?? 0;

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <MonitorOff color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("screenOff.title")}
              </Heading>
            </HStack>
          </HStack>
          <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={scheduled ? "orange" : "gray"}>
            {scheduled ? t("screenOff.counting") : t("screenOff.idle")}
          </Badge>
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
              color={scheduled ? activeColor : subColor}
              lineHeight="1"
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {scheduled ? mmss(remaining) : "--:--"}
            </Text>
            <Text fontSize="sm" color={subColor}>
              {scheduled ? t("screenOff.remaining") : t("screenOff.notScheduled")}
            </Text>
            {scheduled && (
              <Button size="sm" variant="outline" leftIcon={<X size={13} />} onClick={() => run("cancel_monitor_off")}>
                {t("screenOff.cancel")}
              </Button>
            )}
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={3}>
            <HStack spacing={2}>
              <Clock size={16} color={activeColor} />
              <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
                {t("screenOff.scheduleLabel")}
              </Text>
            </HStack>
            <HStack spacing={2} flexWrap="wrap">
              {PRESETS.map((m) => (
                <Button
                  key={m}
                  size="sm"
                  variant={minutes === m ? "solid" : "outline"}
                  colorScheme="blue"
                  onClick={() => setMinutes(m)}
                >
                  {t("screenOff.minutes", { n: m })}
                </Button>
              ))}
            </HStack>
            <HStack spacing={2} flexWrap="wrap">
              <Input
                type="number"
                min={1}
                max={MAX_MINUTES}
                size="sm"
                maxW="120px"
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
                borderRadius="lg"
                border="1px solid"
                borderColor={borderColor}
              />
              <Button
                size="sm"
                colorScheme="blue"
                isLoading={busy && scheduled}
                isDisabled={!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_MINUTES}
                onClick={() => run("schedule_monitor_off", { minutes })}
              >
                {t("screenOff.startTimer")}
              </Button>
              <Button size="sm" variant="outline" leftIcon={<MonitorOff size={13} />} isLoading={busy && !scheduled} onClick={() => run("turn_monitor_off_now")}>
                {t("screenOff.offNow")}
              </Button>
            </HStack>
            <Text fontSize="xs" color={subColor}>
              {t("screenOff.rangeHint", { max: MAX_MINUTES })}
            </Text>
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={4}>
          <VStack align="stretch" spacing={1}>
            <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
              {t("screenOff.historyLabel")}
            </Text>
            {state?.lastOffAt ? (
              <Text fontSize="xs" color={subColor}>
                {state.lastOffAt} ·{" "}
                {state.lastTrigger === "timer" ? t("screenOff.triggerTimer") : t("screenOff.triggerManual")}
              </Text>
            ) : (
              <Text fontSize="xs" color={subColor}>
                {t("screenOff.noHistory")}
              </Text>
            )}
          </VStack>
        </LiquidGlassCard>

        <Text fontSize="xs" color={subColor}>
          {t("screenOff.note")}
        </Text>
      </VStack>
    </Box>
  );
}
