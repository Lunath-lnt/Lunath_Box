/**
 * 网络延迟监测：后端每个目标一条线程并发 ICMP 采样（600ms 一个点，保留 120 点），
 * 前端每 600ms 拉一次快照，画曲线并给出平均/最小/最大/抖动/丢包。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Input, Badge, Tooltip, useColorModeValue } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Plus, Radio, Server, Square, Trash2 } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";
import { store } from "@/lib/store";

interface PingTargetInput {
  id: string;
  name: string;
  host: string;
}

interface PingTargetStatus extends PingTargetInput {
  resolvedIp: string | null;
  lastLatencyMs: number | null;
  avgMs: number;
  minMs: number;
  maxMs: number;
  jitterMs: number;
  sent: number;
  lost: number;
  lossPercent: number;
  series: (number | null)[];
  error: string | null;
}

interface Snapshot {
  running: boolean;
  intervalMs: number;
  maxSamples: number;
  targets: PingTargetStatus[];
}

const STORE_KEY = "lunathbox_ping_monitor_targets";
const LS_KEY = "lunathbox_ping_monitor_targets";
const POLL_MS = 600;
const MAX_TARGETS = 8;

// 内置默认目标：域名走国内可达且 ICMP 放行的公共站点
const DEFAULT_TARGETS: PingTargetInput[] = [
  { id: "baidu", name: "默认网络", host: "www.baidu.com" },
  { id: "qq", name: "骨干网络", host: "www.qq.com" },
  { id: "game", name: "游戏服务器", host: "game.qq.com" },
  { id: "dns", name: "公共 DNS", host: "223.5.5.5" },
];

function loadTargets(): PingTargetInput[] {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const list: PingTargetInput[] = JSON.parse(raw);
      if (Array.isArray(list) && list.length > 0) return list.slice(0, MAX_TARGETS);
    }
  } catch { /* 用默认列表 */ }
  return DEFAULT_TARGETS;
}

function saveTargets(list: PingTargetInput[]) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(list));
    store.set(STORE_KEY, list).then(() => store.save());
  } catch { /* 存储失败不影响监测 */ }
}

/** 120 点环形序列 -> 折线，丢包点断开 */
function Sparkline({ series, color }: { series: (number | null)[]; color: string }) {
  const track = useColorModeValue("gray.200", "whiteAlpha.200");
  const values = series.filter((v): v is number => v !== null);
  if (values.length < 2) {
    return (
      <Box h="44px" borderRadius="sm" bg={track} opacity={0.35} />
    );
  }
  const max = Math.max(...values) * 1.15 || 1;
  const min = 0;
  const step = 120 / Math.max(1, series.length - 1);
  const segments: string[] = [];
  let current: string[] = [];
  series.forEach((v, i) => {
    if (v === null) {
      if (current.length > 1) segments.push(current.join(" "));
      current = [];
      return;
    }
    const x = i * step;
    const y = 40 - ((v - min) / (max - min)) * 36;
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  });
  if (current.length > 1) segments.push(current.join(" "));

  return (
    <Box as="svg" w="100%" h="44px" viewBox="0 0 120 44" preserveAspectRatio="none">
      {segments.map((pts, i) => (
        <polyline key={i} points={pts} fill="none" stroke={color} strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
      ))}
    </Box>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color: string }) {
  const subColor = useColorModeValue("gray.500", "#888888");
  return (
    <Box flex={1} minW={0} textAlign="center">
      <Text fontSize="sm" fontWeight="bold" color={color} noOfLines={1} style={{ fontVariantNumeric: "tabular-nums" }}>
        {value}
      </Text>
      <Text fontSize="0.625rem" color={subColor} noOfLines={1}>
        {label}
      </Text>
    </Box>
  );
}

export default function PingMonitorPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");

  const [targets, setTargets] = useState<PingTargetInput[]>(() => loadTargets());
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftHost, setDraftHost] = useState("");
  const [draftName, setDraftName] = useState("");
  const [adding, setAdding] = useState(false);

  const targetsRef = useRef<PingTargetInput[]>(targets);
  useEffect(() => {
    targetsRef.current = targets;
  }, [targets]);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const start = useCallback(
    async (list: PingTargetInput[]): Promise<boolean> => {
      if (list.length === 0) {
        await invoke("stop_ping_monitor").catch(() => {});
        setSnap(null);
        setRunning(false);
        return true;
      }
      setError(null);
      try {
        await invoke("start_ping_monitor", { targets: list });
        setRunning(true);
        return true;
      } catch (err) {
        console.error("start ping monitor failed:", err);
        setError(String(err));
        setRunning(false);
        return false;
      }
    },
    [],
  );

  const stop = useCallback(async () => {
    try {
      await invoke("stop_ping_monitor");
    } catch (err) {
      console.error("stop ping monitor failed:", err);
    }
    setRunning(false);
  }, []);

  // 进入页面自动开始监测（与时间校准页一致，不需要手动点）
  useEffect(() => {
    start(targetsRef.current);
    return () => {
      invoke("stop_ping_monitor").catch(() => {});
    };
    // 只在挂载时启动一次；目标增删由下面的 effect 重新下发
  }, [start]);

  // 轮询快照
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    const tick = () => {
      invoke<Snapshot>("get_ping_monitor_snapshot")
        .then((s) => !cancelled && setSnap(s))
        .catch((err) => {
          if (cancelled) return;
          console.error("get ping snapshot failed:", err);
        });
    };
    tick();
    const id = window.setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [running]);

  // 目标变了就重新下发一轮（先停再起，清空旧曲线）
  const applyTargets = useCallback(
    async (list: PingTargetInput[]) => {
      const previous = targetsRef.current;
      const wasRunning = running;
      setTargets(list);
      saveTargets(list);
      if (!wasRunning) return;
      await invoke("stop_ping_monitor").catch(() => {});
      const ok = await start(list);
      if (!ok) {
        setTargets(previous);
        saveTargets(previous);
        await start(previous);
      }
    },
    [running, start],
  );

  const addTarget = useCallback(async () => {
    const host = draftHost.trim();
    if (!host || adding) return;
    if (targetsRef.current.length >= MAX_TARGETS) {
      setError(t("pingMonitor.maxTargets", { max: MAX_TARGETS }));
      return;
    }
    if (targetsRef.current.some((x) => x.host === host)) {
      setError(t("pingMonitor.duplicate"));
      return;
    }
    setAdding(true);
    setError(null);
    try {
      await invoke<number>("ping_monitor_probe", { host });
      const id = `custom-${Date.now()}`;
      const name = draftName.trim() || host;
      await applyTargets([...targetsRef.current, { id, name, host }]);
      setDraftHost("");
      setDraftName("");
    } catch (err) {
      setError(String(err));
    } finally {
      setAdding(false);
    }
  }, [draftHost, draftName, adding, applyTargets, t]);

  const removeTarget = useCallback(
    (id: string) => {
      applyTargets(targetsRef.current.filter((x) => x.id !== id));
    },
    [applyTargets],
  );

  const statusOf = (v: number) => (v < 30 ? "#38A169" : v < 80 ? "#DD6B20" : "#E53E3E");

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <Radio color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("pingMonitor.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={running ? "green" : "gray"}>
              {running ? t("pingMonitor.monitoring") : t("pingMonitor.stopped")}
            </Badge>
            {running ? (
              <Button size="sm" leftIcon={<Square size={13} />} variant="outline" onClick={stop}>
                {t("pingMonitor.stop")}
              </Button>
            ) : (
              <Button size="sm" leftIcon={<Radio size={13} />} colorScheme="blue" onClick={() => start(targets)}>
                {t("pingMonitor.start")}
              </Button>
            )}
          </HStack>
        </HStack>

        {error && (
          <Text fontSize="sm" color="#E53E3E">
            {error}
          </Text>
        )}

        <Box display="grid" gridTemplateColumns={{ base: "1fr", xl: "1fr 1fr" }} gap={3}>
          {(snap?.targets.length ? snap.targets : targets).map((item) => {
            const s = item as PingTargetStatus;
            const last = typeof s.lastLatencyMs === "number" ? s.lastLatencyMs : null;
            const hasLatency = s.sent > s.lost;
            const lossColor = s.lossPercent > 5 ? "#E53E3E" : s.lossPercent > 0 ? "#DD6B20" : "#38A169";
            return (
              <LiquidGlassCard key={s.id} p={3}>
                <VStack spacing={2} align="stretch">
                  <HStack justify="space-between" spacing={2}>
                    <HStack spacing={1.5} minW={0}>
                      <Box color={activeColor} flexShrink={0}>
                        <Server size={14} />
                      </Box>
                      <VStack align="start" spacing={0} minW={0}>
                        <Text fontWeight="semibold" fontSize="sm" color={mainTextColor} noOfLines={1}>
                          {t("pingMonitor.preset." + s.id, s.name)}
                        </Text>
                        <Text fontSize="xs" color={subColor} noOfLines={1}>
                          {s.host}
                          {s.resolvedIp ? ` · ${s.resolvedIp}` : ""}
                        </Text>
                      </VStack>
                    </HStack>
                    <HStack spacing={1.5} flexShrink={0}>
                      <Tooltip label={t("pingMonitor.remove")}>
                        <IconButton
                          aria-label={t("pingMonitor.remove")}
                          icon={<Trash2 size={14} />}
                          size="xs"
                          variant="ghost"
                          onClick={() => removeTarget(s.id)}
                        />
                      </Tooltip>
                    </HStack>
                  </HStack>

                  <HStack align="end" spacing={3}>
                    <VStack align="start" spacing={0} flexShrink={0}>
                      <Text
                        fontSize="3xl"
                        fontWeight="bold"
                        color={last === null ? subColor : statusOf(last)}
                        lineHeight="1"
                        style={{ fontVariantNumeric: "tabular-nums" }}
                      >
                        {last === null ? "--" : last.toFixed(0)}
                      </Text>
                      <Text fontSize="0.625rem" color={subColor}>
                        {t("pingMonitor.ms")}
                      </Text>
                    </VStack>
                    <Box flex={1} minW={0}>
                      <Sparkline series={s.series ?? []} color={activeColor} />
                    </Box>
                  </HStack>

                  <HStack spacing={0} align="stretch">
                    <Stat label={t("pingMonitor.avg")} value={hasLatency ? s.avgMs.toFixed(1) : "--"} color={mainTextColor} />
                    <Stat label={t("pingMonitor.min")} value={hasLatency ? s.minMs.toFixed(0) : "--"} color="#38A169" />
                    <Stat label={t("pingMonitor.max")} value={hasLatency ? s.maxMs.toFixed(0) : "--"} color="#DD6B20" />
                    <Stat label={t("pingMonitor.jitter")} value={hasLatency ? s.jitterMs.toFixed(1) : "--"} color={mainTextColor} />
                    <Stat label={t("pingMonitor.loss")} value={s.sent ? `${s.lossPercent.toFixed(1)}%` : "--"} color={lossColor} />
                  </HStack>

                  {s.error && (
                    <Text fontSize="xs" color="#E53E3E" noOfLines={1} title={s.error}>
                      {s.error}
                    </Text>
                  )}
                </VStack>
              </LiquidGlassCard>
            );
          })}
        </Box>

        <LiquidGlassCard p={3}>
          <VStack align="stretch" spacing={2}>
            <Text fontSize="xs" color={subColor}>
              {t("pingMonitor.addTarget")}
            </Text>
            <HStack spacing={2} flexWrap="wrap">
              <Input
                size="sm"
                w={{ base: "100%", md: "200px" }}
                placeholder={t("pingMonitor.namePlaceholder")}
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                bg={useColorModeValue("white", "blackAlpha.300")}
                borderColor={useColorModeValue("gray.200", "whiteAlpha.200")}
              />
              <Input
                size="sm"
                w={{ base: "100%", md: "240px" }}
                placeholder={t("pingMonitor.hostPlaceholder")}
                value={draftHost}
                onChange={(e) => setDraftHost(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addTarget();
                }}
                bg={useColorModeValue("white", "blackAlpha.300")}
                borderColor={useColorModeValue("gray.200", "whiteAlpha.200")}
              />
              <Button size="sm" leftIcon={<Plus size={13} />} colorScheme="blue" isLoading={adding} loadingText={t("pingMonitor.testing")} onClick={addTarget} isDisabled={!draftHost.trim()}>
                {t("pingMonitor.add")}
              </Button>
            </HStack>
          </VStack>
        </LiquidGlassCard>

        <Text fontSize="xs" color={subColor}>
          {t("pingMonitor.note")}
        </Text>
      </VStack>
    </Box>
  );
}
