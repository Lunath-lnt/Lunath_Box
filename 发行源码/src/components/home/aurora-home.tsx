import {
  Box,
  Button,
  Flex,
  Grid,
  HStack,
  Heading,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowUpRight,
  CheckCircle2,
  CircuitBoard,
  Cpu,
  Gauge,
  HardDrive,
  ListMusic,
  MemoryStick,
  Monitor,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Thermometer,
  Trash2,
  Undo2,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useSamplingDemand } from "@/hooks/use-sampling-demand";
import { useAuroraRefreshInterval } from "@/hooks/use-aurora-refresh";
import { useThemeColor } from "@/contexts/theme-color-context";
import { formatAuroraRefreshSeconds, startRecurringAuroraTask } from "@/lib/aurora-refresh";
import {
  evaluateAuroraHealth,
  summarizeAuroraHealth,
  type AuroraHealthMetrics,
  type AuroraIssueCode,
  type AuroraHistorySample,
  type AuroraTimelinePoint,
} from "@/lib/aurora-health";
import { normalizeSensorTemp } from "@/lib/hardware-metric";
import { hexToRgba } from "@/lib/color-utils";
import {
  useAuroraPreferences,

} from "@/lib/aurora-settings";

interface MonitorSample {
  t?: number | null;
  cpu?: number | null;
  memPct?: number | null;
  cpuTemp?: number | null;
  gpuTemp?: number | null;
  gpuUsage?: number | null;
}

interface MonitorDisk {
  totalGb?: number | null;
  freeGb?: number | null;
}

interface MonitorSnapshot {
  sample?: MonitorSample | null;
  disks?: MonitorDisk[] | null;
  totalMemGb?: number | null;
  usedMemGb?: number | null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const GRADE_COLOR: Record<string, string> = {
  excellent: "#18c98f",
  good: "#44c7ff",
  watch: "#f6ad3c",
  risk: "#ff5b65",
  unknown: "#8b93a7",
};

const ISSUE_META: Record<
  AuroraIssueCode,
  { key: string; shortKey: string; route: string }
> = {
  cpu_high: {
    key: "auroraHome.issueCpuHigh",
    shortKey: "auroraHome.issueCpuHighShort",
    route: "/monitor-center",
  },
  cpu_hot: {
    key: "auroraHome.issueCpuHot",
    shortKey: "auroraHome.issueCpuHotShort",
    route: "/monitor-center",
  },
  gpu_high: {
    key: "auroraHome.issueGpuHigh",
    shortKey: "auroraHome.issueGpuHighShort",
    route: "/monitor-center",
  },
  gpu_hot: {
    key: "auroraHome.issueGpuHot",
    shortKey: "auroraHome.issueGpuHotShort",
    route: "/monitor-center",
  },
  memory_high: {
    key: "auroraHome.issueMemoryHigh",
    shortKey: "auroraHome.issueMemoryHighShort",
    route: "/optimize/memory-cleanup",
  },
  disk_full: {
    key: "auroraHome.issueDiskFull",
    shortKey: "auroraHome.issueDiskFullShort",
    route: "/optimize/storage-clean",
  },
};

function formatPercent(value: number | null): string {
  return value == null ? "--" : `${Math.round(value)}%`;
}

function formatTemp(value: number | null): string {
  return value == null ? "--" : `${Math.round(value)}°C`;
}

function signalColor(value: number | null, warnAt: number, riskAt: number): string {
  if (value == null) return "#8b93a7";
  if (value >= riskAt) return "#ff5b65";
  if (value >= warnAt) return "#f6ad3c";
  return "#18c98f";
}

function MetricTile({
  label,
  value,
  detail,
  percent,
  color,
  icon: Icon,
  dense,
}: {
  label: string;
  value: string;
  detail: string;
  percent: number | null;
  color: string;
  icon: React.ElementType;
  dense?: boolean;
}) {
  const muted = useColorModeValue("gray.600", "gray.400");
  const track = useColorModeValue("rgba(15,23,42,0.08)", "rgba(255,255,255,0.1)");
  return (
    <Box
      className="lunath-aurora-metric"
      p={dense ? 3 : 4}
      minW={0}
      role="group"
      aria-label={label}
    >
      <Flex align="center" justify="space-between" gap={3}>
        <HStack spacing={2} minW={0}>
          <Box className="lunath-aurora-icon-chip" color={color}>
            <Icon size={17} />
          </Box>
          <Text fontSize="xs" fontWeight="700" className="lunath-aurora-muted">
            {label}
          </Text>
        </HStack>
        <Text fontSize="xl" fontWeight="750" className="lunath-aurora-strong" lineHeight="1">
          {value}
        </Text>
      </Flex>
      <Box mt={4} h="4px" borderRadius="full" bg={track} overflow="hidden">
        <Box
          h="100%"
          w={`${Math.max(0, Math.min(100, percent ?? 0))}%`}
          bg={color}
          borderRadius="full"
          transition="width 0.45s ease"
        />
      </Box>
      <Text mt={2} fontSize="xs" color={muted} noOfLines={1}>
        {detail}
      </Text>
    </Box>
  );
}

function HealthTimeline({
  points,
  color,
  ariaLabel,
}: {
  points: AuroraTimelinePoint[];
  color: string;
  ariaLabel: string;
}) {
  const gradientId = useId().replace(/:/g, "");
  const width = 360;
  const height = 72;
  const coordinates = points.map((point, index) => ({
    x: points.length === 1 ? width / 2 : (index / (points.length - 1)) * width,
    y: 6 + ((100 - Math.max(0, Math.min(100, point.score))) / 100) * 56,
  }));
  const linePath = coordinates
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
    .join(" ");
  const areaPath =
    coordinates.length > 0
      ? `${linePath} L ${coordinates[coordinates.length - 1].x.toFixed(2)} ${height} L ${coordinates[0].x.toFixed(2)} ${height} Z`
      : "";

  return (
    <Box className="lunath-aurora-timeline" mt={2}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        preserveAspectRatio="none"
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.26" />
            <stop offset="100%" stopColor={color} stopOpacity="0.015" />
          </linearGradient>
        </defs>
        {[20, 42, 64].map((y) => (
          <line
            key={y}
            x1="0"
            y1={y}
            x2={width}
            y2={y}
            stroke="currentColor"
            strokeOpacity="0.1"
            strokeDasharray="4 6"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {areaPath && <path d={areaPath} fill={`url(#${gradientId})`} />}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke={color}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {coordinates.length > 0 && (
          <circle
            cx={coordinates[coordinates.length - 1].x}
            cy={coordinates[coordinates.length - 1].y}
            r="3"
            fill={color}
            stroke="rgba(255,255,255,0.88)"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
    </Box>
  );
}

export function AuroraHome({
  greeting,
  active = true,
  extraContent,
}: {
  greeting: string;
  active?: boolean;
  extraContent?: ReactNode;
}) {
  useSamplingDemand("monitor", active);
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();
  const muted = useColorModeValue("gray.600", "gray.400");
  const strong = useColorModeValue("gray.900", "#f8fafc");
  const panelText = useColorModeValue("gray.700", "gray.200");
  const divider = useColorModeValue("blackAlpha.100", "whiteAlpha.100");

  const [telemetry, setTelemetry] = useState<AuroraHealthMetrics>({
    cpuUsage: null,
    cpuTemp: null,
    gpuUsage: null,
    gpuTemp: null,
    memoryUsage: null,
    diskUsage: null,
  });
  const [memory, setMemory] = useState<{ usedGb: number; totalGb: number } | null>(null);
  const [disk, setDisk] = useState<{ usedGb: number; totalGb: number } | null>(null);
  const [history, setHistory] = useState<AuroraHistorySample[]>([]);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [online, setOnline] = useState(true);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const mountedRef = useRef(true);
  const telemetryBusyRef = useRef(false);
  const historyBusyRef = useRef(false);
  const refreshIntervalMs = useAuroraRefreshInterval();
  const { density, sections } = useAuroraPreferences();
  const dense = density === "compact";
  const panelPadding = dense ? 3 : 5;

  const loadTelemetry = useCallback(async () => {
    if (telemetryBusyRef.current) return;
    telemetryBusyRef.current = true;
    try {
      const snapshot = await invoke<MonitorSnapshot>("monitor_snapshot");
      if (!mountedRef.current) return;
      const sample = snapshot?.sample ?? null;
      const totalMemGb = finite(snapshot?.totalMemGb);
      const usedMemGb = finite(snapshot?.usedMemGb);
      const memoryUsage =
        finite(sample?.memPct) ??
        (totalMemGb != null && totalMemGb > 0 && usedMemGb != null
          ? (usedMemGb / totalMemGb) * 100
          : null);

      const disks = Array.isArray(snapshot?.disks) ? snapshot.disks : [];
      const totalDiskGb = disks.reduce((sum, item) => sum + (finite(item?.totalGb) ?? 0), 0);
      const freeDiskGb = disks.reduce((sum, item) => sum + (finite(item?.freeGb) ?? 0), 0);
      const diskUsage =
        totalDiskGb > 0
          ? Math.max(0, Math.min(100, ((totalDiskGb - freeDiskGb) / totalDiskGb) * 100))
          : null;

      const nextTelemetry: AuroraHealthMetrics = {
        cpuUsage: finite(sample?.cpu),
        cpuTemp: normalizeSensorTemp(sample?.cpuTemp),
        gpuUsage: finite(sample?.gpuUsage),
        gpuTemp: normalizeSensorTemp(sample?.gpuTemp),
        memoryUsage,
        diskUsage,
      };
      setTelemetry(nextTelemetry);
      setMemory(
        totalMemGb != null && totalMemGb > 0 && usedMemGb != null
          ? { usedGb: usedMemGb, totalGb: totalMemGb }
          : null,
      );
      setDisk(
        totalDiskGb > 0
          ? { usedGb: Math.max(0, totalDiskGb - freeDiskGb), totalGb: totalDiskGb }
          : null,
      );
      const sampleTime = finite(sample?.t);
      setUpdatedAt(sampleTime != null && sampleTime > 0 ? sampleTime : Date.now());
      setOnline(Object.values(nextTelemetry).some((value) => value != null));
    } catch {
      if (mountedRef.current) setOnline(false);
    } finally {
      telemetryBusyRef.current = false;
    }
  }, []);

  const loadHistory = useCallback(async () => {
    if (historyBusyRef.current) return;
    historyBusyRef.current = true;
    try {
      const rows = await invoke<AuroraHistorySample[]>("monitor_history", {
        minutes: 30,
      });
      if (mountedRef.current) setHistory(Array.isArray(rows) ? rows : []);
    } catch {
      // 监控线程尚未写出首个历史点时保持空态，不伪造趋势。
    } finally {
      historyBusyRef.current = false;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (!active) {
      return () => {
        mountedRef.current = false;
      };
    }
    let stopTelemetry: (() => void) | null = null;
    let stopHistory: (() => void) | null = null;
    const startTimers = () => {
      void loadTelemetry();
      void loadHistory();
      stopTelemetry = startRecurringAuroraTask(loadTelemetry, refreshIntervalMs);
      stopHistory = startRecurringAuroraTask(loadHistory, Math.max(refreshIntervalMs, 15_000));
    };
    const stopTimers = () => {
      stopTelemetry?.();
      stopHistory?.();
      stopTelemetry = null;
      stopHistory = null;
    };
    if (!document.hidden) startTimers();
    const onVisibility = () => {
      if (document.hidden) {
        stopTimers();
      } else if (!stopTelemetry) {
        startTimers();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      mountedRef.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
      stopTimers();
    };
  }, [active, loadHistory, loadTelemetry, refreshIntervalMs]);

  const refreshNow = useCallback(async () => {
    if (!active || manualRefreshing) return;
    setManualRefreshing(true);
    try {
      await Promise.all([loadTelemetry(), loadHistory()]);
    } finally {
      if (mountedRef.current) setManualRefreshing(false);
    }
  }, [active, loadHistory, loadTelemetry, manualRefreshing]);

  const health = useMemo(() => evaluateAuroraHealth(telemetry), [telemetry]);
  const healthSummary = useMemo(() => summarizeAuroraHealth(history), [history]);
  const gradeColor = GRADE_COLOR[health.grade] || GRADE_COLOR.unknown;
  const gradeLabel = t(`auroraHome.grade${health.grade[0].toUpperCase()}${health.grade.slice(1)}`);
  const scoreAngle = health.score == null ? 0 : health.score * 3.6;
  const trendLabel = t(`auroraHome.trend${healthSummary.trend[0].toUpperCase()}${healthSummary.trend.slice(1)}`);
  const dominantIssue = healthSummary.dominantIssue
    ? ISSUE_META[healthSummary.dominantIssue.code]
    : null;
  const liveChecks = useMemo(
    () => [
      {
        key: "cpuLoad",
        label: t("auroraHome.checkCpuLoad"),
        value: formatPercent(telemetry.cpuUsage),
        color: signalColor(telemetry.cpuUsage, 78, 90),
      },
      {
        key: "cpuTemp",
        label: t("auroraHome.checkCpuTemp"),
        value: formatTemp(telemetry.cpuTemp),
        color: signalColor(telemetry.cpuTemp, 82, 90),
      },
      {
        key: "gpuLoad",
        label: t("auroraHome.checkGpuLoad"),
        value: formatPercent(telemetry.gpuUsage),
        color: signalColor(telemetry.gpuUsage, 85, 95),
      },
      {
        key: "gpuTemp",
        label: t("auroraHome.checkGpuTemp"),
        value: formatTemp(telemetry.gpuTemp),
        color: signalColor(telemetry.gpuTemp, 80, 88),
      },
      {
        key: "memory",
        label: t("auroraHome.checkMemory"),
        value: formatPercent(telemetry.memoryUsage),
        color: signalColor(telemetry.memoryUsage, 82, 92),
      },
      {
        key: "storage",
        label: t("auroraHome.checkStorage"),
        value: formatPercent(telemetry.diskUsage),
        color: signalColor(telemetry.diskUsage, 86, 94),
      },
    ],
    [telemetry, t],
  );

  const actions = useMemo(
    () => [
      { key: "boost", label: t("sidebar.boostCenter"), route: "/boost-center", icon: Zap },
      { key: "clean", label: t("storageClean.title"), route: "/optimize/storage-clean", icon: Trash2 },
      { key: "monitor", label: t("sidebar.monitorCenter"), route: "/monitor-center", icon: Gauge },
      { key: "checkup", label: t("checkup.title"), route: "/checkup", icon: Stethoscope },
      { key: "rollback", label: t("sidebar.restoreCenter"), route: "/optimize/rollback", icon: Undo2 },
      { key: "music", label: t("sidebar.music"), route: "/music", icon: ListMusic },
      { key: "hardware", label: t("sidebar.hardware"), route: "/hardware", icon: CircuitBoard },
      { key: "settings", label: t("sidebar.settings"), route: "/settings", icon: Settings },
    ],
    [t],
  );

  return (
    <VStack align="stretch" spacing={dense ? 3 : 7} pb={4} data-aurora-density={density}>
      {sections.hero && (
      <Flex
        className="lunath-aurora-hero"
        justify="space-between"
        align={{ base: "flex-start", lg: "flex-end" }}
        direction={{ base: "column", lg: "row" }}
        gap={5}
      >
        <Box minW={0}>
          <HStack spacing={2} mb={2}>
            <Sparkles size={15} color={activeColor} />
            <Text className="lunath-aurora-eyebrow">{t("auroraHome.eyebrow")}</Text>
          </HStack>
          <Heading
            size="2xl"
            color={strong}
            lineHeight="1.12"
            letterSpacing="-0.02em"
          >
            {greeting}
          </Heading>
          <Text mt={3} color={muted} fontSize="sm" maxW="42rem">
            {t("auroraHome.subtitle")}
          </Text>
        </Box>
        <HStack spacing={2} className="lunath-aurora-live" flexShrink={0}>
          <Box
            w="8px"
            h="8px"
            borderRadius="full"
            bg={online ? activeColor : "#f05b65"}
            boxShadow={online ? `0 0 0 5px ${hexToRgba(activeColor, 0.14)}` : "none"}
          />
          <Text fontSize="xs" fontWeight="700" color={panelText}>
            {online ? t("auroraHome.liveTelemetry") : t("auroraHome.offline")}
          </Text>
          <Text fontSize="xs" color={muted}>
            {updatedAt
              ? t("auroraHome.updatedAt", {
                  time: new Date(updatedAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                    hour12: false,
                  }),
                })
              : "--"}
          </Text>
          <Button
            size="xs"
            variant="ghost"
            px={1.5}
            minW={0}
            h="1.75rem"
            leftIcon={<RefreshCw size={12} className={manualRefreshing ? "spin" : ""} />}
            onClick={() => void refreshNow()}
            isDisabled={!active || manualRefreshing}
            color={panelText}
            aria-label={t("auroraHome.refreshNow")}
          >
            {t("auroraHome.refresh")}
          </Button>
        </HStack>
      </Flex>
      )}

      {sections.metrics && (
      <Grid
        templateColumns={{ base: "repeat(2, minmax(0, 1fr))", lg: "repeat(4, minmax(0, 1fr))" }}
        gap={3}
      >
        <MetricTile
          label={t("auroraHome.cpu")}
          value={formatPercent(telemetry.cpuUsage)}
          detail={formatTemp(telemetry.cpuTemp)}
          percent={telemetry.cpuUsage}
          color="#37a7ff"
          icon={Cpu}
          dense={dense}
        />
        <MetricTile
          label={t("auroraHome.gpu")}
          value={formatPercent(telemetry.gpuUsage)}
          detail={formatTemp(telemetry.gpuTemp)}
          percent={telemetry.gpuUsage}
          color="#21c98d"
          icon={Monitor}
          dense={dense}
        />
        <MetricTile
          label={t("auroraHome.memory")}
          value={formatPercent(telemetry.memoryUsage)}
          detail={memory ? `${memory.usedGb.toFixed(1)} / ${memory.totalGb.toFixed(1)} GB` : "--"}
          percent={telemetry.memoryUsage}
          color="#ffb13d"
          icon={MemoryStick}
          dense={dense}
        />
        <MetricTile
          label={t("auroraHome.storage")}
          value={formatPercent(telemetry.diskUsage)}
          detail={disk ? `${disk.usedGb.toFixed(0)} / ${disk.totalGb.toFixed(0)} GB` : "--"}
          percent={telemetry.diskUsage}
          color="#d96bff"
          icon={HardDrive}
          dense={dense}
        />
      </Grid>
      )}

      {sections.health && (
      <Grid templateColumns={{ base: "1fr", xl: "minmax(340px, 410px) minmax(0, 1fr)" }} gap={4}>
        <Flex className="lunath-aurora-panel" direction="column" gap={4} p={panelPadding}>
          <Flex align="center" gap={5}>
            <Box
              className="lunath-aurora-ring"
              style={{
                background: `conic-gradient(${gradeColor} ${scoreAngle}deg, rgba(127,127,127,0.16) ${scoreAngle}deg 360deg)`,
              }}
            >
              <Box className="lunath-aurora-ring-core">
                <Text fontSize="2xl" fontWeight="800" color={strong} lineHeight="1">
                  {health.score ?? "--"}
                </Text>
                <Text fontSize="0.625rem" fontWeight="700" color={muted}>
                  / 100
                </Text>
              </Box>
            </Box>
            <Box minW={0}>
              <Text fontSize="xs" fontWeight="700" className="lunath-aurora-eyebrow">
                {t("auroraHome.health")}
              </Text>
              <Text mt={1} fontSize="xl" fontWeight="750" color={gradeColor}>
                {gradeLabel}
              </Text>
              <Text mt={2} fontSize="xs" color={muted}>
                {health.score == null ? t("auroraHome.healthUnknown") : t("auroraHome.healthHint")}
              </Text>
            </Box>
          </Flex>

          <Box h="1px" bg={divider} />

          <Box>
            <HStack justify="space-between" gap={3}>
              <Text fontSize="xs" fontWeight="750" color={strong}>
                {t("auroraHome.healthHistory")}
              </Text>
              <Text fontSize="xs" fontWeight="700" color={gradeColor}>
                {trendLabel}
                {healthSummary.trendDelta != null && healthSummary.trend !== "steady"
                  ? ` ${healthSummary.trendDelta > 0 ? "+" : ""}${healthSummary.trendDelta}`
                  : ""}
              </Text>
            </HStack>

            {healthSummary.points.length >= 2 ? (
              <>
                <HealthTimeline
                  points={healthSummary.points}
                  color={activeColor}
                  ariaLabel={t("auroraHome.healthHistoryAria")}
                />
                <Grid templateColumns="repeat(3, minmax(0, 1fr))" gap={2} mt={2}>
                  {[
                    [t("auroraHome.historyAverage"), healthSummary.average],
                    [t("auroraHome.historyLowest"), healthSummary.lowest],
                    [t("auroraHome.historySamples"), healthSummary.sampleCount],
                  ].map(([label, value]) => (
                    <Box key={String(label)} className="lunath-aurora-stat" px={2.5} py={2}>
                      <Text fontSize="0.625rem" color={muted} noOfLines={1}>
                        {label}
                      </Text>
                      <Text mt={0.5} fontSize="sm" fontWeight="750" color={strong}>
                        {value ?? "--"}
                      </Text>
                    </Box>
                  ))}
                </Grid>
              </>
            ) : (
              <Box className="lunath-aurora-history-empty" mt={3}>
                <Text fontSize="sm" fontWeight="650" color={panelText}>
                  {t("auroraHome.historyEmptyTitle")}
                </Text>
                <Text mt={1} fontSize="xs" color={muted}>
                  {t("auroraHome.historyEmptyHint")}
                </Text>
              </Box>
            )}
          </Box>
        </Flex>

        <Box className="lunath-aurora-panel" p={panelPadding} minW={0}>
          <HStack justify="space-between" mb={3}>
            <HStack spacing={2}>
              <ShieldCheck size={17} color={activeColor} />
              <Text fontWeight="700" color={strong}>
                {t("auroraHome.recommendations")}
              </Text>
            </HStack>
            <Text fontSize="xs" color={muted}>
              {t("auroraHome.autoRefreshDynamic", {
                seconds: formatAuroraRefreshSeconds(refreshIntervalMs),
              })}
            </Text>
          </HStack>
          {health.score == null ? (
            <Text fontSize="sm" color={muted}>{t("auroraHome.healthUnknown")}</Text>
          ) : health.issues.length === 0 ? (
            <HStack spacing={3} py={2}>
              <CheckCircle2 size={20} color="#18c98f" />
              <Text fontSize="sm" color={panelText}>{t("auroraHome.allGood")}</Text>
            </HStack>
          ) : (
            <VStack align="stretch" spacing={1}>
              {health.issues.map((issue) => {
                const meta = ISSUE_META[issue.code];
                return (
                  <Flex
                    key={`${issue.code}-${issue.severity}`}
                    as="button"
                    align="center"
                    textAlign="left"
                    gap={3}
                    py={2.5}
                    px={3}
                    borderRadius="lg"
                    className="lunath-aurora-issue"
                    onClick={() => navigate(meta.route)}
                  >
                    <Box
                      w="8px"
                      h="8px"
                      borderRadius="full"
                      bg={issue.severity === "risk" ? "#ff5b65" : "#f6ad3c"}
                      flexShrink={0}
                    />
                    <Text flex={1} fontSize="sm" color={panelText}>
                      {t(meta.key)}
                    </Text>
                    <ArrowUpRight size={15} color={muted} />
                  </Flex>
                );
              })}
            </VStack>
          )}
          <Box h="1px" my={3} bg={divider} />
          <Text fontSize="0.66rem" fontWeight="750" color={muted} letterSpacing="0.06em">
            {t("auroraHome.liveChecks")}
          </Text>
          <Grid
            mt={2}
            templateColumns={{ base: "repeat(2, minmax(0, 1fr))", xl: "repeat(3, minmax(0, 1fr))" }}
            gap={2}
          >
            {liveChecks.map((check) => (
              <HStack
                key={check.key}
                spacing={2}
                className="lunath-aurora-check"
                justify="space-between"
                minW={0}
                px={2.5}
                py={2}
              >
                <HStack spacing={1.5} minW={0}>
                  <Box w="6px" h="6px" borderRadius="full" bg={check.color} flexShrink={0} />
                  <Text fontSize="xs" color={muted} noOfLines={1}>
                    {check.label}
                  </Text>
                </HStack>
                <Text fontSize="xs" fontWeight="750" color={strong} flexShrink={0}>
                  {check.value}
                </Text>
              </HStack>
            ))}
          </Grid>
          {dominantIssue && healthSummary.dominantIssue && (
            <>
              <Box h="1px" my={3} bg={divider} />
              <HStack spacing={2} color={muted} fontSize="xs" align="start">
                <Gauge size={14} color={activeColor} style={{ marginTop: 2 }} />
                <Text>
                  {t("auroraHome.dominantIssue", {
                    issue: t(dominantIssue.shortKey),
                    percent: Math.round(healthSummary.dominantIssue.share * 100),
                  })}
                </Text>
              </HStack>
            </>
          )}
        </Box>
      </Grid>
      )}

      {sections.quickActions && (
      <Box>
        <HStack justify="space-between" mb={3}>
          <HStack spacing={2}>
            <Zap size={17} color={activeColor} />
            <Text fontWeight="700" color={strong}>
              {t("auroraHome.quickActions")}
            </Text>
          </HStack>
          <Text fontSize="xs" color={muted}>
            {t("auroraHome.quickActionsHint")}
          </Text>
        </HStack>
        <Grid
          templateColumns={{ base: "repeat(2, minmax(0, 1fr))", md: "repeat(4, minmax(0, 1fr))" }}
          gap={3}
        >
          {actions.map((action) => (
            <Box
              key={action.key}
              as="button"
              className="lunath-aurora-action"
              onClick={() => navigate(action.route)}
            >
              <Box className="lunath-aurora-action-icon" style={{ color: activeColor }}>
                <action.icon size={19} />
              </Box>
              <Text fontSize="sm" fontWeight="650" color={strong} textAlign="left" noOfLines={1}>
                {action.label}
              </Text>
              <ArrowUpRight size={14} className="lunath-aurora-action-arrow" />
            </Box>
          ))}
        </Grid>
      </Box>
      )}

      <HStack spacing={2} color={muted} fontSize="xs" wrap="wrap">
        <Thermometer size={13} />
        <Text>{t("auroraHome.footerHint")}</Text>
        <Text>{t("auroraHome.refreshInterval", { seconds: formatAuroraRefreshSeconds(refreshIntervalMs) })}</Text>
      </HStack>

      {extraContent}
    </VStack>
  );
}
