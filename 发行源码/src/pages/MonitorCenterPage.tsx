/**
 * 监控中心：实时看板 / 历史趋势 / 占用排行 / 内存泄漏 / 告警与阈值。
 *
 * 数据来自后端 monitor_center 的常驻采样线程（2 秒一个点）。
 * 温度、风扇、GPU 占用取自传感器缓存（LunathBoxMonitor），未装 PawnIO 时显示「不可用」；
 * 网络按进程归属需要内核级抓包，后端没做，所以网络只给系统总量与阈值告警。
 */
import {
  Badge,
  Box,
  Button,
  Divider,
  HStack,
  Heading,
  IconButton,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  NumberInput,
  NumberInputField,
  SimpleGrid,
  Spinner,
  Switch,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Table,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tooltip,
  Tr,
  VStack,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { useSamplingDemand } from "@/hooks/use-sampling-demand";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BatteryCharging,
  HardDrive,
  MemoryStick,
  Network,
  RefreshCw,
  RotateCw,
  Save,
  Thermometer,
  Trash2,
  TrendingUp,
} from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";
import i18n from "@/lib/i18n";

interface Sample {
  t: number;
  cpu: number | null;
  memPct: number | null;
  cpuTemp: number | null;
  gpuTemp: number | null;
  gpuUsage: number | null;
  cpuFan: number | null;
  gpuFan: number | null;
  ssdTemp: number | null;
  cpuPower: number | null;
  gpuPower: number | null;
  netDown: number | null;
  netUp: number | null;
  diskRead: number | null;
  diskWrite: number | null;
  tcpRetrans: number | null;
  ipDiscards: number | null;
}

interface ProcRow {
  pid: number;
  name: string;
  exe: string;
  cpu: number;
  cpuRaw: number;
  memMb: number;
  diskReadMbs: number;
  diskWriteMbs: number;
  startTime: number;
}

interface DiskRow {
  name: string;
  mount: string;
  totalGb: number;
  freeGb: number;
  freePct: number;
  removable: boolean;
}

interface MonitorAlert {
  id: string;
  t: number;
  level: string;
  kind: string;
  title: string;
  detail: string;
  evidence: string[];
}

interface LeakFinding {
  pid: number;
  name: string;
  exe: string;
  minutes: number;
  growthMb: number;
  rateMbPerMin: number;
  monotonic: number;
  currentMb: number;
  samples: number;
  whitelisted: boolean;
}

interface MonitorConfig {
  alertsEnabled: boolean;
  cpuTempWarn: number;
  cpuTempCrit: number;
  gpuTempWarn: number;
  gpuTempCrit: number;
  ssdTempWarn: number;
  memWarnPct: number;
  diskIoFactor: number;
  diskIoFloorMbs: number;
  netUpWarnMbs: number;
  netDownWarnMbs: number;
  retransWarnPct: number;
  ipDiscardWarnPps: number;
  pingLossWarnPct: number;
  pingAvgWarnMs: number;
  leakMinGrowthMb: number;
  leakMinMinutes: number;
  diskFreeWarnPct: number;
  autoRestartEnabled: boolean;
  autoRestartWhitelist: string[];
}

interface Snapshot {
  sample: Sample;
  procs: ProcRow[];
  disks: DiskRow[];
  totalMemGb: number;
  usedMemGb: number;
  cpuCores: number;
  uptimeSec: number;
  alerts: MonitorAlert[];
  config: MonitorConfig;
}

interface FanRow {
  hardware: string;
  name: string;
  /// Fan 为转速，Control 为风扇控制百分比
  kind: string;
  value: number;
  unit: string;
}

interface BatteryInfo {
  present: boolean;
  name: string;
  manufacturer: string;
  deviceId: string;
  chargePct: number | null;
  status: string;
  onAc: boolean;
  designMwh: number | null;
  fullMwh: number | null;
  healthPct: number | null;
  wearPct: number | null;
  cycles: number | null;
  temperatureC: number | null;
  thresholdSupported: boolean;
  thresholdNote: string;
  vendorProperties: string[];
  advisories: string[];
}

interface ChargeGuardConfig {
  enabled: boolean;
  warnLow: number;
  stopHigh: number;
  lastNotice: string;
  lastAt: number;
}

interface ChargeGuardState {
  config: ChargeGuardConfig;
  chargePct: number | null;
  onAc: boolean;
  notice: string;
  writeNote: string;
}

interface BatteryPoint {
  t: number;
  charge: number | null;
  healthPct: number | null;
  cycles: number | null;
  onAc: boolean;
}

const POLL_MS = 2000;
const EMPTY_SAMPLE: Sample = {
  t: 0,
  cpu: null,
  memPct: null,
  cpuTemp: null,
  gpuTemp: null,
  gpuUsage: null,
  cpuFan: null,
  gpuFan: null,
  ssdTemp: null,
  cpuPower: null,
  gpuPower: null,
  netDown: null,
  netUp: null,
  diskRead: null,
  diskWrite: null,
  tcpRetrans: null,
  ipDiscards: null,
};

const DEFAULT_CONFIG: MonitorConfig = {
  alertsEnabled: true,
  cpuTempWarn: 85,
  cpuTempCrit: 95,
  gpuTempWarn: 83,
  gpuTempCrit: 90,
  ssdTempWarn: 65,
  memWarnPct: 90,
  diskIoFactor: 3,
  diskIoFloorMbs: 20,
  netUpWarnMbs: 5,
  netDownWarnMbs: 50,
  retransWarnPct: 1.5,
  ipDiscardWarnPps: 100,
  pingLossWarnPct: 5,
  pingAvgWarnMs: 120,
  leakMinGrowthMb: 200,
  leakMinMinutes: 10,
  diskFreeWarnPct: 8,
  autoRestartEnabled: false,
  autoRestartWhitelist: [],
};

const LEVEL_COLOR: Record<string, string> = {
  critical: "red",
  warn: "orange",
  info: "blue",
};

function fmt(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "--";
  return v.toFixed(digits);
}

function clockOf(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => (n < 10 ? "0" + n : String(n));
  return p(d.getHours()) + ":" + p(d.getMinutes());
}

function durationOf(sec: number): string {
  if (!sec) return "--";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? i18n.t("monitorCenter.durationHm", { h, m }) : i18n.t("monitorCenter.durationM", { m });
}

/** 单值走势小图：没有数据时画一条基线，不报错。 */
function Sparkline({ values, color, width = 120, height = 34 }: { values: number[]; color: string; width?: number; height?: number }) {
  const pts = values.filter((v) => Number.isFinite(v));
  if (pts.length < 2) return <Box w={width} h={height} />;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const step = width / (pts.length - 1);
  const d = pts.map((v, i) => (i === 0 ? "M" : "L") + (i * step).toFixed(1) + " " + (height - ((v - min) / span) * (height - 4) - 2).toFixed(1)).join(" ");
  return (
    <svg width={width} height={height} viewBox={"0 0 " + width + " " + height}>
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

interface Series {
  name: string;
  color: string;
  values: (number | null)[];
}

/** 多序列折线图：空值断线，不插值，避免把没有的温度画成 0。 */
function LineChart({ series, height = 220, labels }: { series: Series[]; height?: number; labels: string[] }) {
  const width = 720;
  const pad = { l: 42, r: 12, t: 12, b: 22 };
  const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null && Number.isFinite(v));
  if (all.length < 2) return null;
  let min = Math.min(...all);
  let max = Math.max(...all);
  const pad2 = (max - min) * 0.1 || 1;
  min = Math.max(0, min - pad2);
  max = max + pad2;
  const span = max - min || 1;
  const n = series[0]?.values.length ?? 0;
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const xOf = (i: number) => pad.l + (n <= 1 ? 0 : (i * innerW) / (n - 1));
  const yOf = (v: number) => pad.t + innerH - ((v - min) / span) * innerH;
  const gridLines = [min, min + span / 2, max];
  return (
    <Box overflowX="auto">
      <svg width={width} height={height} viewBox={"0 0 " + width + " " + height}>
        {gridLines.map((g, i) => (
          <g key={i}>
            <line x1={pad.l} x2={width - pad.r} y1={yOf(g)} y2={yOf(g)} stroke="currentColor" strokeOpacity={0.12} strokeWidth={1} />
            <text x={4} y={yOf(g) + 4} fontSize={10} fill="currentColor" fillOpacity={0.55}>
              {g.toFixed(0)}
            </text>
          </g>
        ))}
        {series.map((s) => {
          let d = "";
          let open = false;
          s.values.forEach((v, i) => {
            if (v === null || !Number.isFinite(v)) {
              open = false;
              return;
            }
            d += (open ? "L" : "M") + xOf(i).toFixed(1) + " " + yOf(v).toFixed(1) + " ";
            open = true;
          });
          return <path key={s.name} d={d} fill="none" stroke={s.color} strokeWidth={1.6} strokeLinejoin="round" />;
        })}
        {labels.map((l, i) => (
          <text key={i} x={i === 0 ? pad.l : width - pad.r} y={height - 6} fontSize={10} textAnchor={i === 0 ? "start" : "end"} fill="currentColor" fillOpacity={0.55}>
            {l}
          </text>
        ))}
      </svg>
    </Box>
  );
}

function StatCard({ icon, label, value, unit, color, hint }: { icon: ReactNode; label: string; value: string; unit?: string; color: string; hint?: string }) {
  const sub = useColorModeValue("gray.500", "#8b8b8b");
  const card = (
    <LiquidGlassCard p={3} h="100%">
      <VStack align="start" spacing={1}>
        <HStack spacing={2} color={color}>
          {icon}
          <Text fontSize="xs" color={sub}>
            {label}
          </Text>
        </HStack>
        <HStack spacing={1} align="baseline">
          <Text fontSize="2xl" fontWeight="700" lineHeight="1.1">
            {value}
          </Text>
          {unit ? (
            <Text fontSize="xs" color={sub}>
              {unit}
            </Text>
          ) : null}
        </HStack>
      </VStack>
    </LiquidGlassCard>
  );
  return hint ? <Tooltip label={hint}>{card}</Tooltip> : card;
}

export default function MonitorCenterPage() {
  useSamplingDemand("monitor");
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();
  const sub = useColorModeValue("gray.500", "#8b8b8b");
  const line = useColorModeValue("gray.200", "whiteAlpha.200");
  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";
  // 分隔线颜色：必须在组件里取 —— 模块顶层调 useColorModeValue 属于非法 Hook 调用，
  // React 会抛 #321（Invalid hook call），整页渲染失败。
  const guardDivider = useColorModeValue("blackAlpha.200", "whiteAlpha.200");

  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [history, setHistory] = useState<Sample[]>([]);
  const [range, setRange] = useState(30);
  const [leaks, setLeaks] = useState<LeakFinding[]>([]);
  const [rankBy, setRankBy] = useState("cpu");
  const [rank, setRank] = useState<ProcRow[]>([]);
  const [cfg, setCfg] = useState<MonitorConfig>(DEFAULT_CONFIG);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [whitelistDraft, setWhitelistDraft] = useState("");
  const [pending, setPending] = useState<LeakFinding | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [fans, setFans] = useState<FanRow[]>([]);
  const [battery, setBattery] = useState<BatteryInfo | null>(null);
  const [chargeGuard, setChargeGuard] = useState<ChargeGuardState | null>(null);
  const [batteryHistory, setBatteryHistory] = useState<BatteryPoint[]>([]);
  const alive = useRef(true);

  const sample = snap?.sample ?? EMPTY_SAMPLE;

  // 实时快照：2 秒一次，跟后端采样同频
  useEffect(() => {
    alive.current = true;
    const load = async () => {
      try {
        const s = await invoke<Snapshot>("monitor_snapshot");
        if (!alive.current) return;
        setSnap(s);
        setCfg((prev) => (dirty ? prev : s.config));
      } catch {
        // 采样线程还没落第一个点时会失败，忽略即可
      }
    };
    load();
    const id = window.setInterval(load, POLL_MS);
    return () => {
      alive.current = false;
      window.clearInterval(id);
    };
  }, [dirty]);

  const loadHistory = useCallback(async (minutes: number) => {
    try {
      setHistory(await invoke<Sample[]>("monitor_history", { minutes }));
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    loadHistory(range);
    const id = window.setInterval(() => loadHistory(range), 15000);
    return () => window.clearInterval(id);
  }, [range, loadHistory]);

  const loadRank = useCallback(async (by: string) => {
    try {
      setRank(await invoke<ProcRow[]>("monitor_top_processes", { by, limit: 40 }));
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    loadRank(rankBy);
    const id = window.setInterval(() => loadRank(rankBy), POLL_MS);
    return () => window.clearInterval(id);
  }, [rankBy, loadRank]);

  const loadLeaks = useCallback(async () => {
    try {
      setLeaks(await invoke<LeakFinding[]>("monitor_leaks"));
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    loadLeaks();
    const id = window.setInterval(loadLeaks, 10000);
    return () => window.clearInterval(id);
  }, [loadLeaks]);

  // 后端判定出告警时主动弹一次，不靠轮询
  useEffect(() => {
    const un = listen<MonitorAlert>("monitor-alert", (e) => {
      const a = e.payload;
      toast({
        title: a.title,
        description: a.detail,
        status: a.level === "critical" ? "error" : "warning",
        duration: 8000,
        isClosable: true,
      });
    });
    return () => {
      un.then((f) => f());
    };
  }, [toast]);

  const loadFans = useCallback(async () => {
    try {
      setFans(await invoke<FanRow[]>("monitor_fan_sensors"));
    } catch {
      /* 传感器未就绪时忽略 */
    }
  }, []);

  const saveChargeGuard = async (patch: { warnLow?: number; stopHigh?: number }) => {
    if (!chargeGuard) return;
    const warnLow = patch.warnLow ?? chargeGuard.config.warnLow;
    const stopHigh = patch.stopHigh ?? chargeGuard.config.stopHigh;
    try {
      setChargeGuard(await invoke<ChargeGuardState>("charge_guard_set", { warnLow, stopHigh }));
    } catch (e) {
      toast({ title: String(e), status: "error", duration: 5000 });
    }
  };

  const turnOffChargeGuard = async () => {
    try {
      setChargeGuard(await invoke<ChargeGuardState>("charge_guard_off"));
    } catch (e) {
      toast({ title: String(e), status: "error", duration: 5000 });
    }
  };

  const loadBattery = useCallback(async () => {
    try {
      setChargeGuard(await invoke<ChargeGuardState>("charge_guard_get").catch(() => null));
    setBattery(await invoke<BatteryInfo>("battery_info"));
      setBatteryHistory(await invoke<BatteryPoint[]>("battery_history"));
    } catch {
      /* 无电池或 WMI 不可用时忽略 */
    }
  }, []);

  useEffect(() => {
    loadFans();
    const id = window.setInterval(loadFans, 10000);
    return () => window.clearInterval(id);
  }, [loadFans]);

  useEffect(() => {
    loadBattery();
    const id = window.setInterval(loadBattery, 60000);
    return () => window.clearInterval(id);
  }, [loadBattery]);

  const saveCfg = useCallback(async () => {
    setSaving(true);
    try {
      const next = await invoke<MonitorConfig>("monitor_set_config", { cfg });
      setCfg(next);
      setDirty(false);
      toast({ title: t("monitorCenter.saved"), status: "success", duration: 2000, isClosable: true });
    } catch (e) {
      toast({ title: t("monitorCenter.saveFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    } finally {
      setSaving(false);
    }
  }, [cfg, t, toast]);

  const doRestart = useCallback(async () => {
    if (!pending) return;
    setRestarting(true);
    try {
      const msg = await invoke<string>("monitor_restart_process", { pid: pending.pid });
      toast({ title: msg, status: "success", duration: 3000, isClosable: true });
      setPending(null);
      loadLeaks();
    } catch (e) {
      toast({ title: t("monitorCenter.restartFail"), description: String(e), status: "error", duration: 5000, isClosable: true });
    } finally {
      setRestarting(false);
    }
  }, [pending, t, toast, loadLeaks]);

  const clearAlerts = useCallback(async () => {
    try {
      await invoke("monitor_clear_alerts");
      const s = await invoke<Snapshot>("monitor_snapshot");
      setSnap(s);
      toast({ title: t("monitorCenter.cleared"), status: "success", duration: 2000, isClosable: true });
    } catch {
      /* 忽略 */
    }
  }, [t, toast]);

  const cpuHistory = useMemo(() => history.map((h) => h.cpu ?? NaN).filter((v) => Number.isFinite(v)), [history]);
  const tempHistory = useMemo(() => history.map((h) => h.cpuTemp ?? NaN).filter((v) => Number.isFinite(v)), [history]);
  const netHistory = useMemo(
    () => history.map((h) => ((h.netDown ?? 0) + (h.netUp ?? 0))).filter((v) => Number.isFinite(v)),
    [history],
  );

  const series: Series[] = useMemo(() => {
    const out: Series[] = [];
    const push = (name: string, color: string, pick: (s: Sample) => number | null) => {
      out.push({ name, color, values: history.map((h) => pick(h)) });
    };
    push(t("monitorCenter.cpuTemp"), "#E53E3E", (s) => s.cpuTemp);
    push(t("monitorCenter.gpuTemp"), "#38A169", (s) => s.gpuTemp);
    push(t("monitorCenter.ssdTemp"), "#805AD5", (s) => s.ssdTemp);
    push(t("monitorCenter.cpu"), "#3182CE", (s) => s.cpu);
    push(t("monitorCenter.memory"), "#DD6B20", (s) => s.memPct);
    push(t("monitorCenter.tcpRetrans"), "#D53F8C", (s) => s.tcpRetrans);
    return out;
  }, [history, t]);

  const labels = history.length
    ? [clockOf(history[0].t), clockOf(history[history.length - 1].t)]
    : ["--", "--"];

  const levelText = (lv: string) =>
    lv === "critical" ? t("monitorCenter.levelCritical") : lv === "warn" ? t("monitorCenter.levelWarn") : t("monitorCenter.levelInfo");
  const kindText = (k: string) => {
    const map: Record<string, string> = {
      temp: t("monitorCenter.kindTemp"),
      fan: t("monitorCenter.kindFan"),
      diskIo: t("monitorCenter.kindDiskIo"),
      diskSpace: t("monitorCenter.kindDiskSpace"),
      memory: t("monitorCenter.kindMemory"),
      net: t("monitorCenter.kindNet"),
      leak: t("monitorCenter.kindLeak"),
    };
    return map[k] ?? k;
  };

  const rankValue = (r: ProcRow) => {
    if (rankBy === "memory") return fmt(r.memMb, 0) + " MB";
    if (rankBy === "diskRead") return fmt(r.diskReadMbs, 2) + " MB/s";
    if (rankBy === "diskWrite") return fmt(r.diskWriteMbs, 2) + " MB/s";
    if (rankBy === "disk") return fmt(r.diskReadMbs + r.diskWriteMbs, 2) + " MB/s";
    return fmt(r.cpu, 1) + " %";
  };

  const numField = (label: string, key: keyof MonitorConfig, step = 1) => (
    <HStack justify="space-between" spacing={3}>
      <Text fontSize="sm">{label}</Text>
      <NumberInput
        size="sm"
        maxW="min(6.875rem, 100%)"
        value={String(cfg[key] as number)}
        step={step}
        onChange={(_, v) => {
          setDirty(true);
          setCfg((prev) => ({ ...prev, [key]: Number.isFinite(v) ? v : 0 }));
        }}
      >
        <NumberInputField textAlign="right" />
      </NumberInput>
    </HStack>
  );

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap" spacing={3}>
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <Activity color={activeColor} size={20} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("monitorCenter.title")}
              </Heading>
            </HStack>
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={sample.t > 0 ? "green" : "gray"}>
              {sample.t > 0 ? t("monitorCenter.sampling") : t("monitorCenter.idle")}
            </Badge>
          </HStack>
          <Text fontSize="xs" color={sub} maxW="min(27.5rem, 100%)" textAlign="right">
            {t("monitorCenter.scopeNote")}
          </Text>
        </HStack>

        <Tabs colorScheme="blue" variant="soft-rounded" isLazy>
          <TabList flexWrap="wrap" gap={1}>
            <Tab fontSize="sm">{t("monitorCenter.tabDashboard")}</Tab>
            <Tab fontSize="sm">{t("monitorCenter.tabTrend")}</Tab>
            <Tab fontSize="sm">{t("monitorCenter.tabRank")}</Tab>
            <Tab fontSize="sm">{t("monitorCenter.tabLeaks")}</Tab>
            <Tab fontSize="sm">{t("monitorCenter.tabAlerts")}</Tab>
            <Tab fontSize="sm">{t("monitorCenter.tabBattery")}</Tab>
          </TabList>

          <TabPanels>
            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <SimpleGrid columns={{ base: 2, md: 3, xl: 5 }} spacing={3}>
                  <StatCard icon={<Activity size={14} />} label={t("monitorCenter.cpu")} value={fmt(sample.cpu, 0)} unit="%" color="#3182CE" />
                  <StatCard
                    icon={<MemoryStick size={14} />}
                    label={t("monitorCenter.memory")}
                    value={fmt(sample.memPct, 0)}
                    unit="%"
                    color="#DD6B20"
                    hint={snap ? fmt(snap.usedMemGb, 1) + " / " + fmt(snap.totalMemGb, 1) + " GB" : undefined}
                  />
                  <StatCard icon={<Thermometer size={14} />} label={t("monitorCenter.cpuTemp")} value={fmt(sample.cpuTemp, 0)} unit="C" color="#E53E3E" />
                  <StatCard icon={<Thermometer size={14} />} label={t("monitorCenter.gpuTemp")} value={fmt(sample.gpuTemp, 0)} unit="C" color="#38A169" />
                  <StatCard icon={<Thermometer size={14} />} label={t("monitorCenter.ssdTemp")} value={fmt(sample.ssdTemp, 0)} unit="C" color="#805AD5" />
                  <StatCard icon={<RefreshCw size={14} />} label={t("monitorCenter.cpuFan")} value={fmt(sample.cpuFan, 0)} unit="rpm" color="#00A3C4" />
                  <StatCard icon={<RefreshCw size={14} />} label={t("monitorCenter.gpuFan")} value={fmt(sample.gpuFan, 0)} unit="rpm" color="#00A3C4" />
                  <StatCard icon={<Network size={14} />} label={t("monitorCenter.netDown")} value={fmt(sample.netDown, 2)} unit="MB/s" color="#0EA5E9" />
                  <StatCard icon={<Network size={14} />} label={t("monitorCenter.netUp")} value={fmt(sample.netUp, 2)} unit="MB/s" color="#0EA5E9" />
                  <StatCard
                    icon={<HardDrive size={14} />}
                    label={t("monitorCenter.diskRw")}
                    value={fmt((sample.diskRead ?? 0) + (sample.diskWrite ?? 0), 1)}
                    unit="MB/s"
                    color="#3182CE"
                    hint={t("monitorCenter.diskRead") + " " + fmt(sample.diskRead, 1) + " / " + t("monitorCenter.diskWrite") + " " + fmt(sample.diskWrite, 1) + " MB/s"}
                  />
                  <StatCard icon={<Network size={14} />} label={t("monitorCenter.tcpRetrans")} value={fmt(sample.tcpRetrans, 2)} unit="%" color="#D53F8C" hint={t("monitorCenter.retransHint")} />
                  <StatCard icon={<AlertTriangle size={14} />} label={t("monitorCenter.ipDiscards")} value={fmt(sample.ipDiscards, 0)} unit="/s" color="#DD6B20" hint={t("monitorCenter.discardHint")} />
                </SimpleGrid>

                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={3}>
                    <HStack justify="space-between">
                      <Text fontSize="sm" fontWeight="600">
                        {t("monitorCenter.trendShort")}
                      </Text>
                      <Text fontSize="xs" color={sub}>
                        {snap ? t("monitorCenter.cores") + " " + snap.cpuCores + " · " + t("monitorCenter.uptime") + " " + durationOf(snap.uptimeSec) : ""}
                      </Text>
                    </HStack>
                    <HStack spacing={6} flexWrap="wrap">
                      <HStack spacing={2}>
                        <Text fontSize="xs" color={sub}>
                          {t("monitorCenter.cpu")}
                        </Text>
                        <Sparkline values={cpuHistory} color="#3182CE" />
                      </HStack>
                      <HStack spacing={2}>
                        <Text fontSize="xs" color={sub}>
                          {t("monitorCenter.cpuTemp")}
                        </Text>
                        <Sparkline values={tempHistory} color="#E53E3E" />
                      </HStack>
                      <HStack spacing={2}>
                        <Text fontSize="xs" color={sub}>
                          {t("monitorCenter.netTotal")}
                        </Text>
                        <Sparkline values={netHistory} color="#0EA5E9" />
                      </HStack>
                    </HStack>
                  </VStack>
                </LiquidGlassCard>

                <SimpleGrid columns={{ base: 1, lg: 3 }} spacing={4}>
                  <LiquidGlassCard p={4}>
                    <VStack align="stretch" spacing={2}>
                      <Text fontSize="sm" fontWeight="600">
                        {t("monitorCenter.disks")}
                      </Text>
                      {snap?.disks.length ? (
                        snap.disks.map((d) => (
                          <HStack key={d.mount} justify="space-between" fontSize="sm">
                            <HStack spacing={2}>
                              <HardDrive size={14} color={sub} />
                              <Text>{d.mount || d.name}</Text>
                            </HStack>
                            <Text color={d.freePct < cfg.diskFreeWarnPct ? "orange.400" : sub}>
                              {fmt(d.freeGb, 1)} / {fmt(d.totalGb, 1)} GB ({fmt(d.freePct, 0)}%)
                            </Text>
                          </HStack>
                        ))
                      ) : (
                        <Text fontSize="sm" color={sub}>
                          {t("monitorCenter.noData")}
                        </Text>
                      )}
                    </VStack>
                  </LiquidGlassCard>

                  <LiquidGlassCard p={4}>
                    <VStack align="stretch" spacing={2}>
                      <Text fontSize="sm" fontWeight="600">
                        {t("monitorCenter.fans")}
                      </Text>
                      {fans.length ? (
                        fans.map((f) => (
                          <HStack key={f.hardware + f.name} justify="space-between" fontSize="sm">
                            <Text maxW="min(11.25rem, 100%)" isTruncated title={f.hardware}>
                              {f.name}
                            </Text>
                            <Text color={f.kind === "Fan" && f.value <= 0.5 ? "orange.400" : sub}>
                              {f.kind === "Fan" ? fmt(f.value, 0) + " rpm" : fmt(f.value, 0) + " " + (f.unit || "%")}
                            </Text>
                          </HStack>
                        ))
                      ) : (
                        <Text fontSize="sm" color={sub}>
                          {t("monitorCenter.fanUnavailable")}
                        </Text>
                      )}
                      <Text fontSize="xs" color={sub}>
                        {t("monitorCenter.fanNote")}
                      </Text>
                    </VStack>
                  </LiquidGlassCard>

                  <LiquidGlassCard p={4}>
                    <VStack align="stretch" spacing={2}>
                      <HStack justify="space-between">
                        <Text fontSize="sm" fontWeight="600">
                          {t("monitorCenter.recentAlerts")}
                        </Text>
                        <Button size="xs" variant="ghost" leftIcon={<Trash2 size={12} />} onClick={clearAlerts}>
                          {t("monitorCenter.clearAlerts")}
                        </Button>
                      </HStack>
                      {snap?.alerts.length ? (
                        snap.alerts.slice(0, 5).map((a) => (
                          <HStack key={a.id} spacing={2} align="start">
                            <AlertTriangle size={13} color={a.level === "critical" ? "#E53E3E" : "#DD6B20"} />
                            <VStack align="start" spacing={0}>
                              <Text fontSize="sm">{a.title}</Text>
                              <Text fontSize="xs" color={sub}>
                                {clockOf(a.t)} · {a.detail}
                              </Text>
                            </VStack>
                          </HStack>
                        ))
                      ) : (
                        <Text fontSize="sm" color={sub}>
                          {t("monitorCenter.noAlerts")}
                        </Text>
                      )}
                    </VStack>
                  </LiquidGlassCard>
                </SimpleGrid>
              </VStack>
            </TabPanel>
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={2} flexWrap="wrap">
                  {[30, 360, 1440].map((m) => (
                    <Button
                      key={m}
                      size="xs"
                      variant={range === m ? "solid" : "outline"}
                      colorScheme="blue"
                      onClick={() => setRange(m)}
                    >
                      {m === 30 ? t("monitorCenter.range30") : m === 360 ? t("monitorCenter.range6h") : t("monitorCenter.range24h")}
                    </Button>
                  ))}
                  <Button size="xs" variant="ghost" leftIcon={<RefreshCw size={12} />} onClick={() => loadHistory(range)}>
                    {t("monitorCenter.refresh")}
                  </Button>
                  <Text fontSize="xs" color={sub}>
                    {history.length} {t("monitorCenter.points")}
                  </Text>
                </HStack>
                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={3}>
                    <HStack spacing={4} flexWrap="wrap">
                      {series.map((s) => (
                        <HStack key={s.name} spacing={1}>
                          <Box w="0.75rem" h="3px" bg={s.color} borderRadius="full" />
                          <Text fontSize="xs" color={sub}>
                            {s.name}
                          </Text>
                        </HStack>
                      ))}
                    </HStack>
                    <LineChart series={series} labels={labels} />
                    <Text fontSize="xs" color={sub}>
                      {t("monitorCenter.trendNote")}
                    </Text>
                  </VStack>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={2} flexWrap="wrap">
                  {(
                    [
                      ["cpu", t("monitorCenter.byCpu")],
                      ["memory", t("monitorCenter.byMemory")],
                      ["disk", t("monitorCenter.byDisk")],
                      ["diskRead", t("monitorCenter.byDiskRead")],
                      ["diskWrite", t("monitorCenter.byDiskWrite")],
                    ] as [string, string][]
                  ).map((pair) => (
                    <Button
                      key={pair[0]}
                      size="xs"
                      variant={rankBy === pair[0] ? "solid" : "outline"}
                      colorScheme="blue"
                      onClick={() => setRankBy(pair[0])}
                    >
                      {pair[1]}
                    </Button>
                  ))}
                </HStack>
                <Text fontSize="xs" color={sub}>
                  {t("monitorCenter.rankNote")}
                </Text>
                <LiquidGlassCard p={0} overflow="hidden">
                  <Table size="sm" variant="simple">
                    <Thead>
                      <Tr>
                        <Th>{t("monitorCenter.procName")}</Th>
                        <Th isNumeric>{t("monitorCenter.pid")}</Th>
                        <Th isNumeric>{t("monitorCenter.value")}</Th>
                        <Th isNumeric>{t("monitorCenter.cpu")}</Th>
                        <Th isNumeric>{t("monitorCenter.memory")}</Th>
                        <Th isNumeric>{t("monitorCenter.diskRead") + " / " + t("monitorCenter.diskWrite")}</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {rank.map((r) => (
                        <Tr key={r.pid}>
                          <Td maxW="min(16.25rem, 100%)" isTruncated title={r.exe}>
                            {r.name}
                          </Td>
                          <Td isNumeric>{r.pid}</Td>
                          <Td isNumeric fontWeight="600">
                            {rankValue(r)}
                          </Td>
                          <Td isNumeric>{fmt(r.cpu, 1)}%</Td>
                          <Td isNumeric>{fmt(r.memMb, 0)} MB</Td>
                          <Td isNumeric>{fmt(r.diskReadMbs, 2)} / {fmt(r.diskWriteMbs, 2)}</Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                  {rank.length === 0 ? (
                    <Text fontSize="sm" color={sub} p={4}>
                      {t("monitorCenter.noData")}
                    </Text>
                  ) : null}
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={3}>
                    <HStack justify="space-between" flexWrap="wrap">
                      <Text fontSize="sm" fontWeight="600">
                        {t("monitorCenter.leakTitle")}
                      </Text>
                      <Button size="xs" leftIcon={<Save size={12} />} isLoading={saving} onClick={saveCfg}>
                        {t("monitorCenter.save")}
                      </Button>
                    </HStack>
                    <Text fontSize="xs" color={sub}>
                      {t("monitorCenter.leakCriteria", { mb: cfg.leakMinGrowthMb, min: cfg.leakMinMinutes })}
                    </Text>
                    <HStack spacing={3}>
                      <Switch
                        isChecked={cfg.autoRestartEnabled}
                        onChange={(e) => {
                          setDirty(true);
                          setCfg((p) => ({ ...p, autoRestartEnabled: e.target.checked }));
                        }}
                      />
                      <Text fontSize="sm">{t("monitorCenter.autoRestart")}</Text>
                    </HStack>
                    <HStack spacing={2} color="orange.400">
                      <AlertTriangle size={14} />
                      <Text fontSize="xs">{t("monitorCenter.autoRestartHint")}</Text>
                    </HStack>
                    <HStack spacing={2}>
                      <Input
                        size="sm"
                        maxW="min(15rem, 100%)"
                        placeholder={t("monitorCenter.whitelistPlaceholder")}
                        value={whitelistDraft}
                        onChange={(e) => setWhitelistDraft(e.target.value)}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const v = whitelistDraft.trim();
                          if (!v) return;
                          setDirty(true);
                          setCfg((p) => ({
                            ...p,
                            autoRestartWhitelist: p.autoRestartWhitelist.includes(v)
                              ? p.autoRestartWhitelist
                              : [...p.autoRestartWhitelist, v],
                          }));
                          setWhitelistDraft("");
                        }}
                      >
                        {t("monitorCenter.add")}
                      </Button>
                    </HStack>
                    <HStack spacing={2} flexWrap="wrap">
                      {cfg.autoRestartWhitelist.map((w) => (
                        <Badge
                          key={w}
                          px={2}
                          py={1}
                          borderRadius="full"
                          colorScheme="purple"
                          cursor="pointer"
                          onClick={() => {
                            setDirty(true);
                            setCfg((p) => ({
                              ...p,
                              autoRestartWhitelist: p.autoRestartWhitelist.filter((x) => x !== w),
                            }));
                          }}
                        >
                          {w} ×
                        </Badge>
                      ))}
                    </HStack>
                  </VStack>
                </LiquidGlassCard>

                <LiquidGlassCard p={0} overflow="hidden">
                  <Table size="sm" variant="simple">
                    <Thead>
                      <Tr>
                        <Th>{t("monitorCenter.procName")}</Th>
                        <Th isNumeric>{t("monitorCenter.pid")}</Th>
                        <Th isNumeric>{t("monitorCenter.leakWindow")}</Th>
                        <Th isNumeric>{t("monitorCenter.leakGrowth")}</Th>
                        <Th isNumeric>{t("monitorCenter.leakRate")}</Th>
                        <Th isNumeric>{t("monitorCenter.leakMono")}</Th>
                        <Th />
                      </Tr>
                    </Thead>
                    <Tbody>
                      {leaks.map((l) => (
                        <Tr key={l.pid}>
                          <Td maxW="min(15rem, 100%)" isTruncated title={l.exe}>
                            {l.name}
                            {l.whitelisted ? (
                              <Badge ml={2} colorScheme="purple" fontSize="2xs">
                                {t("monitorCenter.whitelisted")}
                              </Badge>
                            ) : null}
                          </Td>
                          <Td isNumeric>{l.pid}</Td>
                          <Td isNumeric>{fmt(l.minutes, 1)} min</Td>
                          <Td isNumeric fontWeight="600">
                            {fmt(l.growthMb, 0)} MB
                          </Td>
                          <Td isNumeric>{fmt(l.rateMbPerMin, 1)} MB/min</Td>
                          <Td isNumeric>{fmt(l.monotonic * 100, 0)}%</Td>
                          <Td textAlign="right">
                            <Button size="xs" variant="outline" leftIcon={<RotateCw size={12} />} onClick={() => setPending(l)}>
                              {t("monitorCenter.restart")}
                            </Button>
                          </Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                  {leaks.length === 0 ? (
                    <Text fontSize="sm" color={sub} p={4}>
                      {t("monitorCenter.noLeaks")}
                    </Text>
                  ) : null}
                </LiquidGlassCard>
              </VStack>
            </TabPanel>
            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={3}>
                    <HStack justify="space-between">
                      <Text fontSize="sm" fontWeight="600">
                        {t("monitorCenter.alertsConfig")}
                      </Text>
                      <Button size="xs" leftIcon={<Save size={12} />} isLoading={saving} onClick={saveCfg}>
                        {t("monitorCenter.save")}
                      </Button>
                    </HStack>
                    <HStack spacing={3}>
                      <Switch
                        isChecked={cfg.alertsEnabled}
                        onChange={(e) => {
                          setDirty(true);
                          setCfg((p) => ({ ...p, alertsEnabled: e.target.checked }));
                        }}
                      />
                      <Text fontSize="sm">{t("monitorCenter.alertsEnabled")}</Text>
                    </HStack>
                    <SimpleGrid columns={{ base: 1, md: 2, xl: 3 }} spacingX={8} spacingY={2}>
                      {numField(t("monitorCenter.cpuTempWarn"), "cpuTempWarn")}
                      {numField(t("monitorCenter.cpuTempCrit"), "cpuTempCrit")}
                      {numField(t("monitorCenter.gpuTempWarn"), "gpuTempWarn")}
                      {numField(t("monitorCenter.gpuTempCrit"), "gpuTempCrit")}
                      {numField(t("monitorCenter.ssdTempWarn"), "ssdTempWarn")}
                      {numField(t("monitorCenter.memWarn"), "memWarnPct")}
                      {numField(t("monitorCenter.diskIoFactor"), "diskIoFactor", 0.5)}
                      {numField(t("monitorCenter.diskIoFloor"), "diskIoFloorMbs", 5)}
                      {numField(t("monitorCenter.netUpWarn"), "netUpWarnMbs", 1)}
                      {numField(t("monitorCenter.netDownWarn"), "netDownWarnMbs", 5)}
                      {numField(t("monitorCenter.leakMinGrowth"), "leakMinGrowthMb", 50)}
                      {numField(t("monitorCenter.leakMinMinutes"), "leakMinMinutes", 1)}
                      {numField(t("monitorCenter.diskFreeWarn"), "diskFreeWarnPct", 1)}
                      {numField(t("monitorCenter.retransWarn"), "retransWarnPct", 0.1)}
                      {numField(t("monitorCenter.ipDiscardWarn"), "ipDiscardWarnPps", 10)}
                      {numField(t("monitorCenter.pingLossWarn"), "pingLossWarnPct", 1)}
                      {numField(t("monitorCenter.pingAvgWarn"), "pingAvgWarnMs", 10)}
                    </SimpleGrid>
                    <Text fontSize="xs" color={sub}>
                      {t("monitorCenter.alertsNote")}
                    </Text>
                  </VStack>
                </LiquidGlassCard>

                <HStack justify="space-between">
                  <Text fontSize="sm" fontWeight="600">
                    {t("monitorCenter.tabAlerts")}
                  </Text>
                  <Button size="xs" variant="ghost" leftIcon={<Trash2 size={12} />} onClick={clearAlerts}>
                    {t("monitorCenter.clearAlerts")}
                  </Button>
                </HStack>
                <VStack align="stretch" spacing={2}>
                  {(snap?.alerts ?? []).map((a) => (
                    <LiquidGlassCard key={a.id} p={3}>
                      <HStack align="start" spacing={3}>
                        <Badge colorScheme={LEVEL_COLOR[a.level] ?? "gray"} mt={0.5}>
                          {levelText(a.level)}
                        </Badge>
                        <VStack align="start" spacing={1} flex={1}>
                          <HStack spacing={2} flexWrap="wrap">
                            <Text fontSize="sm" fontWeight="600">
                              {a.title}
                            </Text>
                            <Text fontSize="xs" color={sub}>
                              {clockOf(a.t)} · {kindText(a.kind)}
                            </Text>
                          </HStack>
                          <Text fontSize="sm">{a.detail}</Text>
                          {a.evidence.length ? (
                            <HStack spacing={2} flexWrap="wrap">
                              {a.evidence.map((e, i) => (
                                <Badge key={i} variant="subtle" colorScheme="gray" fontSize="xs">
                                  {e}
                                </Badge>
                              ))}
                            </HStack>
                          ) : null}
                        </VStack>
                      </HStack>
                    </LiquidGlassCard>
                  ))}
                  {(snap?.alerts ?? []).length === 0 ? (
                    <Text fontSize="sm" color={sub}>
                      {t("monitorCenter.noAlerts")}
                    </Text>
                  ) : null}
                </VStack>
              </VStack>
            </TabPanel>
            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                {battery && !battery.present ? (
                  <Text fontSize="sm" color={sub}>
                    {t("monitorCenter.batteryNoBattery")}
                  </Text>
                ) : null}
                {battery && battery.present ? (
                  <>
                    <SimpleGrid columns={{ base: 2, md: 4 }} spacing={3}>
                      <StatCard icon={<BatteryCharging size={14} />} label={t("monitorCenter.batteryCharge")} value={fmt(battery.chargePct, 0)} unit="%" color="#38A169" hint={battery.status} />
                      <StatCard icon={<BatteryCharging size={14} />} label={t("monitorCenter.batteryHealth")} value={fmt(battery.healthPct, 0)} unit="%" color={battery.healthPct !== null && battery.healthPct < 70 ? "orange.400" : "#3182CE"} hint={t("monitorCenter.batteryWear") + " " + fmt(battery.wearPct, 1) + "%"} />
                      <StatCard icon={<Thermometer size={14} />} label={t("monitorCenter.batteryTemp")} value={fmt(battery.temperatureC, 0)} unit="C" color="#E53E3E" />
                      <StatCard icon={<RotateCw size={14} />} label={t("monitorCenter.batteryCycles")} value={battery.cycles === null ? "--" : String(battery.cycles)} color="#805AD5" />
                    </SimpleGrid>

                    <LiquidGlassCard p={4}>
                      <VStack align="stretch" spacing={2}>
                        <Text fontSize="sm" fontWeight="600">
                          {t("monitorCenter.batteryDetail")}
                        </Text>
                        <HStack justify="space-between" fontSize="sm">
                          <Text color={sub}>{t("monitorCenter.batteryName")}</Text>
                          <Text>{battery.name || "--"}</Text>
                        </HStack>
                        <HStack justify="space-between" fontSize="sm">
                          <Text color={sub}>{t("monitorCenter.batteryStatus")}</Text>
                          <Text>
                            {battery.status}
                            {battery.onAc ? " / " + t("monitorCenter.batteryOnAc") : ""}
                          </Text>
                        </HStack>
                        <HStack justify="space-between" fontSize="sm">
                          <Text color={sub}>{t("monitorCenter.batteryCapacity")}</Text>
                          <Text>
                            {fmt(battery.fullMwh, 0)} / {fmt(battery.designMwh, 0)} mWh
                          </Text>
                        </HStack>
                        <HStack justify="space-between" fontSize="sm">
                          <Text color={sub}>{t("monitorCenter.batteryThreshold")}</Text>
                          <Text color={battery.thresholdSupported ? "green.400" : sub}>
                            {battery.thresholdSupported ? t("monitorCenter.batteryThresholdFound") : t("monitorCenter.batteryThresholdMissing")}
                          </Text>
                        </HStack>
                        <Text fontSize="xs" color={sub}>
                          {battery.thresholdNote}
                        </Text>
                        {battery.vendorProperties.length ? (
                          <HStack spacing={1} flexWrap="wrap">
                            {battery.vendorProperties.map((p) => (
                              <Badge key={p} variant="subtle" fontSize="2xs">
                                {p}
                              </Badge>
                            ))}
                          </HStack>
                        ) : null}
                      </VStack>
                    </LiquidGlassCard>

                    <LiquidGlassCard p={4}>
                      <VStack align="stretch" spacing={2}>
                        <Text fontSize="sm" fontWeight="600">
                          {t("monitorCenter.batteryAdvisories")}
                        </Text>
                        {battery.advisories.length ? (
                          battery.advisories.map((a, i) => (
                            <HStack key={i} align="start" spacing={2}>
                              <AlertTriangle size={13} color="#DD6B20" />
                              <Text fontSize="sm">{a}</Text>
                            </HStack>
                          ))
                        ) : (
                          <Text fontSize="sm" color={sub}>
                            {t("monitorCenter.batteryNoAdvisory")}
                          </Text>
                        )}
                      </VStack>
                    </LiquidGlassCard>

                    <LiquidGlassCard p={4}>
                      <VStack align="stretch" spacing={2}>
                        <Text fontSize="sm" fontWeight="600">
                          {t("monitorCenter.batteryHistory")}
                        </Text>
                        <HStack spacing={6} flexWrap="wrap">
                          <HStack spacing={2}>
                            <Text fontSize="xs" color={sub}>
                              {t("monitorCenter.batteryCharge")}
                            </Text>
                            <Sparkline values={batteryHistory.map((p) => p.charge ?? NaN).filter((v) => Number.isFinite(v))} color="#38A169" />
                          </HStack>
                          <HStack spacing={2}>
                            <Text fontSize="xs" color={sub}>
                              {t("monitorCenter.batteryHealth")}
                            </Text>
                            <Sparkline values={batteryHistory.map((p) => p.healthPct ?? NaN).filter((v) => Number.isFinite(v))} color="#3182CE" />
                          </HStack>
                        </HStack>
                        <Text fontSize="xs" color={sub}>
                          {t("monitorCenter.batteryHistoryNote")} {batteryHistory.length}
                        </Text>
                      </VStack>

                    {chargeGuard ? (
                      <VStack align="stretch" spacing={3} borderTopWidth="1px" borderColor={guardDivider} pt={4}>
                        <HStack spacing={3} align="center">
                          <Text fontWeight="600" fontSize="sm">{t("monitorCenter.chargeGuardTitle")}</Text>
                          <Badge colorScheme={chargeGuard.config.enabled ? "green" : "gray"}>
                            {chargeGuard.config.enabled ? t("monitorCenter.chargeGuardOn") : t("monitorCenter.chargeGuardOff")}
                          </Badge>
                        </HStack>
                        <Text fontSize="xs" color={sub}>{t("monitorCenter.chargeGuardNote")}</Text>
                        <HStack spacing={4} align="flex-end" flexWrap="wrap">
                          <VStack spacing={1}>
                            <Text fontSize="xs" color={sub}>{t("monitorCenter.chargeGuardLow")}</Text>
                            <NumberInput
                              size="sm" w="min(6.875rem, 100%)" min={20} max={95} step={1}
                              value={chargeGuard.config.warnLow}
                              onChange={(_, v) => void saveChargeGuard({ warnLow: Number.isNaN(v) ? undefined : v })}
                            />
                          </VStack>
                          <VStack spacing={1}>
                            <Text fontSize="xs" color={sub}>{t("monitorCenter.chargeGuardHigh")}</Text>
                            <NumberInput
                              size="sm" w="min(6.875rem, 100%)" min={21} max={100} step={1}
                              value={chargeGuard.config.stopHigh}
                              onChange={(_, v) => void saveChargeGuard({ stopHigh: Number.isNaN(v) ? undefined : v })}
                            />
                          </VStack>
                          <Button size="sm" variant="ghost" onClick={() => void turnOffChargeGuard()}>
                            {t("monitorCenter.chargeGuardDisable")}
                          </Button>
                        </HStack>
                        {chargeGuard.notice ? (
                          <Text fontSize="sm" color="orange.400">{chargeGuard.notice}</Text>
                        ) : null}
                      </VStack>
                    ) : null}
                    </LiquidGlassCard>
                  </>
                ) : null}
              </VStack>
            </TabPanel>
          </TabPanels>
        </Tabs>
      </VStack>

      <Modal isOpen={pending !== null} onClose={() => setPending(null)} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">{t("monitorCenter.restartConfirmTitle")}</ModalHeader>
          <ModalBody>
            <VStack align="stretch" spacing={2}>
              <Text fontSize="sm">
                {pending ? pending.name + " (PID " + pending.pid + ")" : ""}
              </Text>
              <Text fontSize="sm" color={sub}>
                {pending ? t("monitorCenter.restartConfirmBody", { mb: fmt(pending.growthMb, 0), min: fmt(pending.minutes, 1) }) : ""}
              </Text>
              <Text fontSize="xs" color="orange.400">
                {t("monitorCenter.restartHint")}
              </Text>
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="ghost" mr={2} onClick={() => setPending(null)}>
              {t("monitorCenter.cancel")}
            </Button>
            <Button size="sm" colorScheme="red" isLoading={restarting} onClick={doRestart}>
              {t("monitorCenter.restart")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}




