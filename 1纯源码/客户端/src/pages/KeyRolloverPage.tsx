/**
 * 键盘无冲检测：全局钩子统计同时按下的键数，用来验证键盘的 N 键无冲（NKRO）。
 * 后端只记虚拟键码与次数，不拼字符、不写日志，停止检测即清空。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, useColorModeValue } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ListChecks, Play, RotateCcw, Square } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface KeyCount {
  vk: number;
  count: number;
}

interface KeyboardProbeStats {
  running: boolean;
  pressed: number[];
  counts: KeyCount[];
  totalPresses: number;
  maxSimultaneous: number;
  recentKeys: number[];
}

const POLL_MS = 120;
const TOP_LIMIT = 12;

/// 虚拟键码 → 键面标签。低级钩子对左右修饰键给出 160-165，主键盘与数字键区分开。
const VK_LABEL: Record<number, string> = {
  8: "Backspace", 9: "Tab", 13: "Enter", 16: "Shift", 17: "Ctrl", 18: "Alt",
  19: "Pause", 20: "Caps", 27: "Esc", 32: "Space", 33: "PgUp", 34: "PgDn",
  35: "End", 36: "Home", 37: "←", 38: "↑", 39: "→", 40: "↓", 44: "PrtSc",
  45: "Insert", 46: "Del", 91: "Win", 92: "Win R", 93: "Menu", 94: "Sleep",
  106: "Num *", 107: "Num +", 109: "Num -", 110: "Num .", 111: "Num /",
  144: "NumLk", 145: "ScrLk", 160: "LShift", 161: "RShift", 162: "LCtrl",
  163: "RCtrl", 164: "LAlt", 165: "RAlt", 186: ";", 187: "=", 188: ",",
  189: "-", 190: ".", 191: "/", 192: "`", 219: "[", 220: "\\", 221: "]",
  222: "'", 223: "#",
};
for (let i = 0; i < 26; i++) VK_LABEL[65 + i] = String.fromCharCode(65 + i);
for (let i = 0; i < 10; i++) {
  VK_LABEL[48 + i] = String(i);
  VK_LABEL[96 + i] = `Num${i}`;
}
for (let i = 1; i <= 24; i++) VK_LABEL[111 + i] = `F${i}`;

function vkLabel(vk: number): string {
  return VK_LABEL[vk] ?? `VK-${vk}`;
}

/// 常见无冲档位：把峰值吸附到 2/6/10/14/24/NKRO 里最接近且不超过它的一档
function rolloverTier(max: number, t: (k: string) => string): string {
  if (max <= 0) return t("rollover.tierNone");
  if (max >= 14) return t("rollover.tierFull");
  if (max >= 10) return t("rollover.tier10");
  if (max >= 6) return t("rollover.tier6");
  if (max >= 2) return t("rollover.tier2");
  return t("rollover.tier1");
}

export default function KeyRolloverPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const chipBg = useColorModeValue("gray.100", "whiteAlpha.200");

  const [stats, setStats] = useState<KeyboardProbeStats | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const start = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    try {
      await invoke("start_keyboard_probe");
      setRunning(true);
    } catch (err) {
      console.error("start keyboard probe failed:", err);
      setError(String(err));
      setRunning(false);
    } finally {
      busyRef.current = false;
    }
  }, []);

  const stop = useCallback(async () => {
    try {
      await invoke("stop_keyboard_probe");
    } catch (err) {
      console.error("stop keyboard probe failed:", err);
    }
    setRunning(false);
    setStats(null);
  }, []);

  const reset = useCallback(async () => {
    try {
      await invoke("reset_keyboard_probe");
      setStats(await invoke<KeyboardProbeStats>("get_keyboard_probe_stats"));
    } catch (err) {
      console.error("reset keyboard probe failed:", err);
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    const tick = () => {
      invoke<KeyboardProbeStats>("get_keyboard_probe_stats")
        .then((s) => !cancelled && setStats(s))
        .catch((err) => {
          if (cancelled) return;
          console.error("get keyboard probe stats failed:", err);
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

  // 离开页面卸钩子：全局键盘钩子一直挂着既影响性能也不合适
  useEffect(() => {
    return () => {
      if (running) invoke("stop_keyboard_probe").catch(() => {});
    };
  }, [running]);

  const pressed = stats?.pressed ?? [];
  const top = [...(stats?.counts ?? [])].sort((a, b) => b.count - a.count).slice(0, TOP_LIMIT);
  const recent = [...(stats?.recentKeys ?? [])].reverse();
  const max = stats?.maxSimultaneous ?? 0;

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <ListChecks color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("rollover.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={running ? "green" : "gray"}>
              {running ? t("rollover.probing") : t("rollover.idle")}
            </Badge>
            {running && (
              <Button size="sm" leftIcon={<RotateCcw size={13} />} variant="outline" onClick={reset}>
                {t("rollover.reset")}
              </Button>
            )}
            {running ? (
              <Button size="sm" leftIcon={<Square size={13} />} variant="outline" onClick={stop}>
                {t("rollover.stop")}
              </Button>
            ) : (
              <Button size="sm" leftIcon={<Play size={13} />} colorScheme="blue" onClick={start}>
                {t("rollover.start")}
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
              color={max > 0 ? activeColor : subColor}
              lineHeight="1"
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {max > 0 ? max : "--"}
            </Text>
            <Text fontSize="sm" color={subColor}>
              {t("rollover.maxSimultaneous")}
            </Text>
            <Text fontSize="sm" color={activeColor} fontWeight="medium">
              {rolloverTier(max, t)}
            </Text>
            <Text fontSize="xs" color={subColor} mt={1}>
              {running ? t("rollover.pressHint") : t("rollover.startHint")}
            </Text>
          </VStack>
        </LiquidGlassCard>

        <Box display="grid" gridTemplateColumns={{ base: "1fr 1fr", md: "repeat(3, 1fr)" }} gap={3}>
          {[
            { label: t("rollover.pressedNow"), value: String(pressed.length) },
            { label: t("rollover.totalPresses"), value: stats ? String(stats.totalPresses) : "--" },
            { label: t("rollover.keysUsed"), value: stats ? String(stats.counts.length) : "--" },
          ].map((cell) => (
            <LiquidGlassCard key={cell.label} p={3}>
              <VStack spacing={0.5} align="start">
                <Text fontSize="lg" fontWeight="bold" color={mainTextColor} style={{ fontVariantNumeric: "tabular-nums" }}>
                  {cell.value}
                </Text>
                <Text fontSize="xs" color={subColor} noOfLines={1}>
                  {cell.label}
                </Text>
              </VStack>
            </LiquidGlassCard>
          ))}
        </Box>

        <LiquidGlassCard p={4}>
          <VStack align="stretch" spacing={2}>
            <HStack justify="space-between">
              <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
                {t("rollover.pressedKeys")}
              </Text>
              <Text fontSize="xs" color={subColor}>
                {t("rollover.pressedKeysHint")}
              </Text>
            </HStack>
            {pressed.length === 0 ? (
              <Text fontSize="xs" color={subColor}>
                {t("rollover.nothingPressed")}
              </Text>
            ) : (
              <HStack spacing={1.5} flexWrap="wrap">
                {pressed.map((vk) => (
                  <Box key={vk} px={2} py={1} borderRadius="md" bg={activeColor} color="white" fontSize="xs" fontWeight="bold">
                    {vkLabel(vk)}
                  </Box>
                ))}
              </HStack>
            )}
          </VStack>
        </LiquidGlassCard>

        <Box display="grid" gridTemplateColumns={{ base: "1fr", md: "1fr 1fr" }} gap={3}>
          <LiquidGlassCard p={4}>
            <VStack align="stretch" spacing={2}>
              <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
                {t("rollover.recent")}
              </Text>
              {recent.length === 0 ? (
                <Text fontSize="xs" color={subColor}>
                  {t("rollover.noData")}
                </Text>
              ) : (
                <HStack spacing={1.5} flexWrap="wrap">
                  {recent.map((vk, i) => (
                    <Box key={`${vk}-${i}`} px={2} py={0.5} borderRadius="md" bg={chipBg} color={mainTextColor} fontSize="xs">
                      {vkLabel(vk)}
                    </Box>
                  ))}
                </HStack>
              )}
            </VStack>
          </LiquidGlassCard>

          <LiquidGlassCard p={4}>
            <VStack align="stretch" spacing={2}>
              <HStack justify="space-between">
                <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
                  {t("rollover.topKeys")}
                </Text>
                <Text fontSize="xs" color={subColor}>
                  {t("rollover.topKeysHint", { n: TOP_LIMIT })}
                </Text>
              </HStack>
              {top.length === 0 ? (
                <Text fontSize="xs" color={subColor}>
                  {t("rollover.noData")}
                </Text>
              ) : (
                <Box display="grid" gridTemplateColumns="repeat(2, 1fr)" gap={1.5}>
                  {top.map((item) => (
                    <HStack key={item.vk} justify="space-between" spacing={2}>
                      <Text fontSize="xs" color={mainTextColor} noOfLines={1}>
                        {vkLabel(item.vk)}
                      </Text>
                      <Text fontSize="xs" color={subColor} style={{ fontVariantNumeric: "tabular-nums" }}>
                        {item.count}
                      </Text>
                    </HStack>
                  ))}
                </Box>
              )}
            </VStack>
          </LiquidGlassCard>
        </Box>

        <Text fontSize="xs" color={subColor}>
          {t("rollover.note")}
        </Text>
      </VStack>
    </Box>
  );
}
