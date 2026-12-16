/**
 * 安全中心：端口监听、启动项与 Hosts 防篡改、计划任务与 WMI 后门、浏览器扩展权限、敏感文件基线、新进程捕获。
 * 后端只读系统数据；处置动作（结束进程、重建基线）都由用户在这里点确认后执行。
 */
import {
  Badge,
  Box,
  Button,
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
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowLeft,
  FolderLock,
  Globe,
  Puzzle,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface PortRow {
  proto: string;
  family: string;
  local: string;
  remote: string;
  state: string;
  pid: number;
  process: string;
  exe: string;
  exposed: boolean;
}

interface RunEntry {
  hive: string;
  key: string;
  name: string;
  value: string;
}

interface TamperChange {
  kind: string;
  scope: string;
  target: string;
  before: string;
  after: string;
  suspicious: boolean;
  reason: string;
}

interface TamperState {
  entries: RunEntry[];
  hostsSha256: string;
  hostsLines: number;
  hostsPath: string;
  baselineAt: number;
  hasBaseline: boolean;
  changes: TamperChange[];
}

interface TaskRow {
  name: string;
  source: string;
  action: string;
  trigger: string;
  user: string;
  author: string;
  hidden: boolean;
  runLevel: string;
  builtIn: boolean;
  suspicious: boolean;
  reasons: string[];
}

interface ExtRow {
  browser: string;
  profile: string;
  name: string;
  version: string;
  extId: string;
  path: string;
  manifestVersion: number;
  permissions: string[];
  hostPermissions: string[];
  allUrls: boolean;
  unpacked: boolean;
  risk: string;
  reasons: string[];
}

interface SensitiveFile {
  path: string;
  size: number;
  modified: number;
  accessed: number;
  sha256: string;
}

interface SensitiveChange {
  kind: string;
  path: string;
  detail: string;
}

interface SensitiveState {
  files: SensitiveFile[];
  changes: SensitiveChange[];
  baselineAt: number;
  hasBaseline: boolean;
  scanned: number;
  truncated: boolean;
}

interface NewProc {
  pid: number;
  name: string;
  exe: string;
  t: number;
  ppid: number;
  parent: string;
  verdict: string;
  reasons: string[];
}

interface ServiceWatch { name: string; autoStart: boolean }
interface AutoConfig {
  enabled: boolean;
  retryMax: number;
  retryIntervalSec: number;
  watchAutoclean: boolean;
  autocleanEveryMin: number;
  watchServices: boolean;
  serviceEverySec: number;
  serviceWatch: ServiceWatch[];
}
interface JobRun { job: string; t: number; ok: boolean; attempts: number; detail: string }
interface ServiceStatus { name: string; displayName: string; running: boolean; disabled: boolean; watched: boolean; autoStart: boolean }
interface AutoState { config: AutoConfig; logs: JobRun[]; services: ServiceStatus[]; lastAutocleanAt: number; lastServiceCheckAt: number }
interface ScriptParam { key: string; label: string; placeholder: string; required: boolean; kind: string; defaultValue: string }
interface ScriptTemplate { id: string; title: string; desc: string; params: ScriptParam[]; warnings: string[] }
interface GeneratedScript { id: string; title: string; script: string; warnings: string[] }

const RISK_COLOR: Record<string, string> = { high: "red", medium: "orange", low: "gray" };
const VERDICT_COLOR: Record<string, string> = { suspect: "orange", unknown: "gray", known: "green" };

function fmtTime(ms: number): string {
  if (!ms) return "--";
  const d = new Date(ms);
  const p = (n: number) => (n < 10 ? "0" + n : String(n));
  return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

export default function SecurityCenterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();
  const sub = useColorModeValue("gray.500", "#8b8b8b");
  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const [ports, setPorts] = useState<PortRow[]>([]);
  const [tamper, setTamper] = useState<TamperState | null>(null);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [exts, setExts] = useState<ExtRow[]>([]);
  const [sensitive, setSensitive] = useState<SensitiveState | null>(null);
  const [newProcs, setNewProcs] = useState<NewProc[]>([]);

  const [busy, setBusy] = useState("");
  const [exposedOnly, setExposedOnly] = useState(true);
  const [hideBuiltIn, setHideBuiltIn] = useState(true);
  const [suspectOnly, setSuspectOnly] = useState(true);
  const [portFilter, setPortFilter] = useState("");
  const [pendingProc, setPendingProc] = useState<NewProc | null>(null);

  const scanPorts = useCallback(async () => {
    setBusy("ports");
    try {
      setPorts(await invoke<PortRow[]>("sec_scan_ports"));
    } catch (e) {
      toast({ title: t("securityCenter.scanFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    } finally {
      setBusy("");
    }
  }, [t, toast]);

  const loadTamper = useCallback(async () => {
    try {
      setTamper(await invoke<TamperState>("sec_tamper_state"));
    } catch {
      /* 忽略 */
    }
  }, []);

  const scanBackdoors = useCallback(async () => {
    setBusy("backdoor");
    try {
      setTasks(await invoke<TaskRow[]>("sec_scan_backdoors"));
    } catch (e) {
      toast({ title: t("securityCenter.scanFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    } finally {
      setBusy("");
    }
  }, [t, toast]);

  const scanExts = useCallback(async () => {
    setBusy("ext");
    try {
      setExts(await invoke<ExtRow[]>("sec_scan_extensions"));
    } catch (e) {
      toast({ title: t("securityCenter.scanFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    } finally {
      setBusy("");
    }
  }, [t, toast]);

  const loadSensitive = useCallback(async () => {
    setBusy("sensitive");
    try {
      setSensitive(await invoke<SensitiveState>("sec_sensitive_state"));
    } catch (e) {
      toast({ title: t("securityCenter.scanFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    } finally {
      setBusy("");
    }
  }, [t, toast]);

  const loadNewProcs = useCallback(async () => {
    try {
      setNewProcs(await invoke<NewProc[]>("monitor_new_processes", { limit: 100 }));
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    scanPorts();
    loadTamper();
    loadNewProcs();
    const id = window.setInterval(loadNewProcs, 3000);
    const id2 = window.setInterval(loadTamper, 30000);
    return () => {
      window.clearInterval(id);
      window.clearInterval(id2);
    };
  }, [scanPorts, loadTamper, loadNewProcs]);

  useEffect(() => {
    const un = listen<{ title: string; detail: string; level: string }>("security-alert", (e) => {
      toast({
        title: e.payload.title,
        description: e.payload.detail,
        status: e.payload.level === "critical" ? "error" : "warning",
        duration: 8000,
        isClosable: true,
      });
    });
    return () => {
      un.then((f) => f());
    };
  }, [toast]);

  const rebuildBaseline = useCallback(async () => {
    try {
      setTamper(await invoke<TamperState>("sec_tamper_baseline"));
      toast({ title: t("securityCenter.baselineDone"), status: "success", duration: 2500, isClosable: true });
    } catch (e) {
      toast({ title: t("securityCenter.scanFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    }
  }, [t, toast]);

  const rebuildSensitive = useCallback(async () => {
    try {
      setSensitive(await invoke<SensitiveState>("sec_sensitive_baseline"));
      toast({ title: t("securityCenter.baselineDone"), status: "success", duration: 2500, isClosable: true });
    } catch (e) {
      toast({ title: t("securityCenter.scanFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    }
  }, [t, toast]);

  const ackProc = useCallback(
    async (name: string) => {
      await invoke("monitor_ack_process", { name });
      loadNewProcs();
    },
    [loadNewProcs],
  );

  const doTerminate = useCallback(async () => {
    if (!pendingProc) return;
    try {
      const msg = await invoke<string>("monitor_terminate_process", { pid: pendingProc.pid });
      toast({ title: msg, status: "success", duration: 3000, isClosable: true });
    } catch (e) {
      toast({ title: t("securityCenter.terminateFail"), description: String(e), status: "error", duration: 5000, isClosable: true });
    } finally {
      setPendingProc(null);
      loadNewProcs();
    }
  }, [pendingProc, t, toast, loadNewProcs]);

  const [auto, setAuto] = useState<AutoState | null>(null);
  const [svcDraft, setSvcDraft] = useState("");
  const [templates, setTemplates] = useState<ScriptTemplate[]>([]);
  const [tplId, setTplId] = useState("");
  const [tplParams, setTplParams] = useState<Record<string, string>>({});
  const [made, setMade] = useState<GeneratedScript | null>(null);
  const [savePath, setSavePath] = useState("");

  const loadAuto = useCallback(async () => {
    try {
      const s = await invoke<AutoState>("auto_get_state");
      setAuto(s);
      if (!tplId && s) {
        const list = await invoke<ScriptTemplate[]>("script_gen_templates");
        setTemplates(list);
        if (list.length) setTplId((prev) => prev || list[0].id);
      }
    } catch {
      /* 忽略 */
    }
  }, [tplId]);

  useEffect(() => {
    loadAuto();
    const id = window.setInterval(loadAuto, 15000);
    return () => window.clearInterval(id);
  }, [loadAuto]);

  const patchCfg = useCallback((patch: Partial<AutoConfig>) => {
    setAuto((prev) => (prev ? { ...prev, config: { ...prev.config, ...patch } } : prev));
  }, []);

  const saveAuto = useCallback(async () => {
    if (!auto) return;
    try {
      await invoke<AutoConfig>("auto_set_config", { cfg: auto.config });
      toast({ title: t("securityCenter.saved"), status: "success", duration: 2000, isClosable: true });
      loadAuto();
    } catch (e) {
      toast({ title: t("securityCenter.scanFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    }
  }, [auto, t, toast, loadAuto]);

  const runJob = useCallback(
    async (job: string) => {
      try {
        const msg = await invoke<string>("auto_run_job", { job });
        toast({ title: msg, status: "success", duration: 3000, isClosable: true });
      } catch (e) {
        toast({ title: t("securityCenter.jobFailed"), description: String(e), status: "error", duration: 5000, isClosable: true });
      } finally {
        loadAuto();
      }
    },
    [t, toast, loadAuto],
  );

  const startSvc = useCallback(
    async (name: string) => {
      try {
        const msg = await invoke<string>("auto_start_service", { name });
        toast({ title: msg, status: "success", duration: 3000, isClosable: true });
      } catch (e) {
        toast({ title: t("securityCenter.jobFailed"), description: String(e), status: "error", duration: 5000, isClosable: true });
      } finally {
        loadAuto();
      }
    },
    [t, toast, loadAuto],
  );

  const makeScript = useCallback(async () => {
    try {
      const res = await invoke<GeneratedScript>("script_gen_make", { id: tplId, params: tplParams });
      setMade(res);
    } catch (e) {
      toast({ title: t("securityCenter.scriptFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    }
  }, [tplId, tplParams, t, toast]);

  const saveScript = useCallback(async () => {
    if (!made || !savePath.trim()) {
      toast({ title: t("securityCenter.scriptNeedPath"), status: "warning", duration: 3000, isClosable: true });
      return;
    }
    try {
      const saved = await invoke<string>("script_gen_save", { path: savePath.trim(), content: made.script });
      toast({ title: t("securityCenter.scriptSaved"), description: saved, status: "success", duration: 4000, isClosable: true });
    } catch (e) {
      toast({ title: t("securityCenter.scriptFail"), description: String(e), status: "error", duration: 4000, isClosable: true });
    }
  }, [made, savePath, t, toast]);

  const shownPorts = useMemo(() => {
    const key = portFilter.trim().toLowerCase();
    return ports.filter((p) => {
      if (exposedOnly && !p.exposed) return false;
      if (!key) return true;
      return (
        p.process.toLowerCase().includes(key) ||
        p.local.toLowerCase().includes(key) ||
        p.exe.toLowerCase().includes(key)
      );
    });
  }, [ports, exposedOnly, portFilter]);

  const shownTasks = useMemo(() => {
    return tasks.filter((x) => {
      if (suspectOnly && !x.suspicious) return false;
      if (hideBuiltIn && x.builtIn) return false;
      return true;
    });
  }, [tasks, suspectOnly, hideBuiltIn]);

  const shownNewProcs = useMemo(() => {
    const rank: Record<string, number> = { suspect: 0, unknown: 1, known: 2 };
    return [...newProcs].sort((a, b) => {
      const ka = rank[a.verdict] ?? 3;
      const kb = rank[b.verdict] ?? 3;
      if (ka !== kb) return ka - kb;
      return b.t - a.t;
    });
  }, [newProcs]);

  const kindText = (k: string) =>
    k === "added"
      ? t("securityCenter.kindAdded")
      : k === "removed"
        ? t("securityCenter.kindRemoved")
        : k === "accessed"
          ? t("securityCenter.kindAccessed")
          : t("securityCenter.kindChanged");

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap" spacing={3}>
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <ShieldCheck color={activeColor} size={20} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("securityCenter.title")}
              </Heading>
            </HStack>
          </HStack>
          <Text fontSize="xs" color={sub} maxW="min(28.75rem, 100%)" textAlign="right">
            {t("securityCenter.scopeNote")}
          </Text>
        </HStack>

        <Tabs colorScheme="red" variant="soft-rounded" isLazy>
          <TabList flexWrap="wrap" gap={1}>
            <Tab fontSize="sm">{t("securityCenter.tabPorts")}</Tab>
            <Tab fontSize="sm">{t("securityCenter.tabTamper")}</Tab>
            <Tab fontSize="sm">{t("securityCenter.tabBackdoor")}</Tab>
            <Tab fontSize="sm">{t("securityCenter.tabNewProc")}</Tab>
            <Tab fontSize="sm">{t("securityCenter.tabExt")}</Tab>
            <Tab fontSize="sm">{t("securityCenter.tabSensitive")}</Tab>
            <Tab fontSize="sm">{t("securityCenter.tabGuard")}</Tab>
          </TabList>
          <TabPanels>
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={3} flexWrap="wrap">
                  <Button size="sm" leftIcon={<RefreshCw size={14} />} isLoading={busy === "ports"} onClick={scanPorts}>
                    {t("securityCenter.scan")}
                  </Button>
                  <HStack spacing={2}>
                    <Switch isChecked={exposedOnly} onChange={(e) => setExposedOnly(e.target.checked)} />
                    <Text fontSize="sm">{t("securityCenter.exposedOnly")}</Text>
                  </HStack>
                  <Input
                    size="sm"
                    maxW="min(13.75rem, 100%)"
                    placeholder={t("securityCenter.searchPlaceholder")}
                    value={portFilter}
                    onChange={(e) => setPortFilter(e.target.value)}
                  />
                  <Text fontSize="xs" color={sub}>
                    {shownPorts.length} / {ports.length}
                  </Text>
                </HStack>
                <LiquidGlassCard p={0} overflow="hidden">
                  <Table size="sm" variant="simple">
                    <Thead>
                      <Tr>
                        <Th>{t("securityCenter.proto")}</Th>
                        <Th>{t("securityCenter.local")}</Th>
                        <Th>{t("securityCenter.remote")}</Th>
                        <Th>{t("securityCenter.state")}</Th>
                        <Th>{t("securityCenter.process")}</Th>
                        <Th isNumeric>{t("securityCenter.pid")}</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {shownPorts.slice(0, 200).map((p, i) => (
                        <Tr key={p.proto + p.local + p.remote + p.pid + i}>
                          <Td>
                            <Badge colorScheme={p.proto === "TCP" ? "blue" : "purple"} variant="subtle">
                              {p.proto}
                            </Badge>
                            <Text as="span" fontSize="xs" color={sub} ml={1}>
                              {p.family}
                            </Text>
                          </Td>
                          <Td fontFamily="mono" fontSize="xs">
                            {p.local}
                            {p.exposed ? (
                              <Badge ml={2} colorScheme="orange" fontSize="2xs">
                                {t("securityCenter.exposed")}
                              </Badge>
                            ) : null}
                          </Td>
                          <Td fontFamily="mono" fontSize="xs">
                            {p.remote || "--"}
                          </Td>
                          <Td fontSize="xs">{p.state}</Td>
                          <Td maxW="min(12.5rem, 100%)" isTruncated title={p.exe}>
                            {p.process}
                          </Td>
                          <Td isNumeric fontSize="xs">
                            {p.pid}
                          </Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                  {shownPorts.length === 0 ? (
                    <Text fontSize="sm" color={sub} p={4}>
                      {t("securityCenter.noData")}
                    </Text>
                  ) : null}
                </LiquidGlassCard>
              </VStack>
            </TabPanel>
            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={2}>
                    <HStack justify="space-between" flexWrap="wrap">
                      <Text fontSize="sm" fontWeight="600">
                        {t("securityCenter.tamperHint")}
                      </Text>
                      <Button size="xs" leftIcon={<ShieldCheck size={12} />} onClick={rebuildBaseline}>
                        {t("securityCenter.rebuildBaseline")}
                      </Button>
                    </HStack>
                    <Text fontSize="xs" color={sub}>
                      {t("securityCenter.baselineAt")}: {tamper?.hasBaseline ? fmtTime(tamper.baselineAt) : t("securityCenter.noBaseline")}
                    </Text>
                    <Text fontSize="xs" color={sub} wordBreak="break-all">
                      {t("securityCenter.hostsFile")}: {tamper?.hostsPath ?? "--"} ({tamper?.hostsLines ?? 0} {t("securityCenter.hostsLines")})
                    </Text>
                  </VStack>
                </LiquidGlassCard>

                <HStack spacing={2}>
                  <AlertTriangle size={14} color={tamper?.changes.length ? "#DD6B20" : sub} />
                  <Text fontSize="sm" fontWeight="600">
                    {t("securityCenter.changes")} ({tamper?.changes.length ?? 0})
                  </Text>
                </HStack>
                <VStack align="stretch" spacing={2}>
                  {(tamper?.changes ?? []).map((ch, i) => (
                    <LiquidGlassCard key={i} p={3}>
                      <HStack align="start" spacing={3}>
                        <Badge colorScheme={ch.suspicious ? "red" : "gray"}>{kindText(ch.kind)}</Badge>
                        <VStack align="start" spacing={1} flex={1}>
                          <Text fontSize="sm" wordBreak="break-all">
                            {ch.scope === "hosts" ? t("securityCenter.hostsFile") : ch.target}
                          </Text>
                          <Text fontSize="xs" color={sub} wordBreak="break-all">
                            {ch.reason}
                          </Text>
                          {ch.after ? (
                            <Text fontSize="xs" color={sub} wordBreak="break-all">
                              {ch.after}
                            </Text>
                          ) : null}
                        </VStack>
                      </HStack>
                    </LiquidGlassCard>
                  ))}
                  {(tamper?.changes ?? []).length === 0 ? (
                    <Text fontSize="sm" color={sub}>
                      {t("securityCenter.noChanges")}
                    </Text>
                  ) : null}
                </VStack>

                <Text fontSize="sm" fontWeight="600">
                  {t("securityCenter.runEntries")} ({tamper?.entries.length ?? 0})
                </Text>
                <LiquidGlassCard p={0} overflow="hidden">
                  <Table size="sm" variant="simple">
                    <Thead>
                      <Tr>
                        <Th>{t("securityCenter.name")}</Th>
                        <Th>{t("securityCenter.value")}</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {(tamper?.entries ?? []).map((e, i) => (
                        <Tr key={e.hive + e.key + e.name + i}>
                          <Td maxW="min(13.75rem, 100%)" isTruncated title={e.hive + " / " + e.key + " / " + e.name}>
                            {e.name}
                            <Text as="span" fontSize="2xs" color={sub} ml={1}>
                              {e.hive}
                            </Text>
                          </Td>
                          <Td fontSize="xs" wordBreak="break-all">
                            {e.value}
                          </Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={3} flexWrap="wrap">
                  <Button size="sm" leftIcon={<Terminal size={14} />} isLoading={busy === "backdoor"} onClick={scanBackdoors}>
                    {t("securityCenter.scan")}
                  </Button>
                  <HStack spacing={2}>
                    <Switch isChecked={suspectOnly} onChange={(e) => setSuspectOnly(e.target.checked)} />
                    <Text fontSize="sm">{t("securityCenter.suspiciousOnly")}</Text>
                  </HStack>
                  <HStack spacing={2}>
                    <Switch isChecked={hideBuiltIn} onChange={(e) => setHideBuiltIn(e.target.checked)} />
                    <Text fontSize="sm">{t("securityCenter.hideBuiltIn")}</Text>
                  </HStack>
                  <Text fontSize="xs" color={sub}>
                    {shownTasks.length} / {tasks.length}
                  </Text>
                </HStack>
                <Text fontSize="xs" color={sub}>
                  {t("securityCenter.backdoorHint")}
                </Text>
                <VStack align="stretch" spacing={2}>
                  {shownTasks.slice(0, 120).map((x, i) => (
                    <LiquidGlassCard key={x.name + i} p={3}>
                      <HStack align="start" spacing={3}>
                        <Badge colorScheme={x.source === "wmi" ? "purple" : "blue"}>{x.source === "wmi" ? t("securityCenter.sourceWmi") : t("securityCenter.sourceTasks")}</Badge>
                        {x.suspicious ? <Badge colorScheme="red">{t("securityCenter.suspicious")}</Badge> : null}
                        {x.hidden ? <Badge colorScheme="orange">{t("securityCenter.hidden")}</Badge> : null}
                        {x.builtIn ? <Badge variant="subtle">{t("securityCenter.builtIn")}</Badge> : null}
                        <VStack align="start" spacing={1} flex={1}>
                          <Text fontSize="sm" wordBreak="break-all">
                            {x.name}
                          </Text>
                          <Text fontSize="xs" color={sub} wordBreak="break-all">
                            {x.action || "--"}
                          </Text>
                          {x.reasons.length ? (
                            <Text fontSize="xs" color="orange.400">
                              {x.reasons.join(t("common.semicolon"))}
                            </Text>
                          ) : null}
                          <HStack spacing={3} fontSize="2xs" color={sub} flexWrap="wrap">
                            {x.user ? <Text>{t("securityCenter.user")}: {x.user}</Text> : null}
                            {x.runLevel ? <Text>{t("securityCenter.runLevel")}: {x.runLevel}</Text> : null}
                            {x.trigger ? <Text>{t("securityCenter.trigger")}: {x.trigger}</Text> : null}
                          </HStack>
                        </VStack>
                      </HStack>
                    </LiquidGlassCard>
                  ))}
                  {shownTasks.length === 0 ? (
                    <Text fontSize="sm" color={sub}>
                      {t("securityCenter.noData")}
                    </Text>
                  ) : null}
                </VStack>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <Text fontSize="xs" color={sub}>
                  {t("securityCenter.newProcHint")}
                </Text>
                <VStack align="stretch" spacing={2}>
                  {shownNewProcs.slice(0, 120).map((p) => (
                    <LiquidGlassCard key={p.pid + "-" + p.t} p={3}>
                      <HStack align="start" spacing={3}>
                        <Badge colorScheme={VERDICT_COLOR[p.verdict] ?? "gray"}>
                          {p.verdict === "suspect"
                            ? t("securityCenter.verdictSuspect")
                            : p.verdict === "known"
                              ? t("securityCenter.verdictKnown")
                              : t("securityCenter.verdictUnknown")}
                        </Badge>
                        <VStack align="start" spacing={1} flex={1}>
                          <HStack spacing={2} flexWrap="wrap">
                            <Text fontSize="sm" fontWeight="600">
                              {p.name}
                            </Text>
                            <Text fontSize="2xs" color={sub}>
                              PID {p.pid} · {t("securityCenter.firstSeen")} {fmtTime(p.t)}
                            </Text>
                          </HStack>
                          <Text fontSize="xs" color={sub} wordBreak="break-all">
                            {p.exe || "--"}
                          </Text>
                          {p.parent ? (
                            <Text fontSize="2xs" color={sub}>
                              {t("securityCenter.parent")}: {p.parent} (PID {p.ppid})
                            </Text>
                          ) : null}
                          {p.reasons.length ? (
                            <Text fontSize="xs" color="orange.400">
                              {p.reasons.join(t("common.semicolon"))}
                            </Text>
                          ) : null}
                        </VStack>
                        <HStack spacing={2}>
                          <Button size="xs" variant="outline" onClick={() => ackProc(p.name)}>
                            {t("securityCenter.ack")}
                          </Button>
                          <Button size="xs" colorScheme="red" variant="outline" onClick={() => setPendingProc(p)}>
                            {t("securityCenter.terminate")}
                          </Button>
                        </HStack>
                      </HStack>
                    </LiquidGlassCard>
                  ))}
                  {shownNewProcs.length === 0 ? (
                    <Text fontSize="sm" color={sub}>
                      {t("securityCenter.noData")}
                    </Text>
                  ) : null}
                </VStack>
              </VStack>
            </TabPanel>
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={3} flexWrap="wrap">
                  <Button size="sm" leftIcon={<Puzzle size={14} />} isLoading={busy === "ext"} onClick={scanExts}>
                    {t("securityCenter.scan")}
                  </Button>
                  <Text fontSize="xs" color={sub}>
                    {exts.length} {t("securityCenter.total")}
                  </Text>
                </HStack>
                <Text fontSize="xs" color={sub}>
                  {t("securityCenter.extHint")}
                </Text>
                <VStack align="stretch" spacing={2}>
                  {exts.slice(0, 120).map((x) => (
                    <LiquidGlassCard key={x.browser + x.profile + x.extId} p={3}>
                      <HStack align="start" spacing={3}>
                        <Badge colorScheme={RISK_COLOR[x.risk] ?? "gray"}>
                          {x.risk === "high"
                            ? t("securityCenter.riskHigh")
                            : x.risk === "medium"
                              ? t("securityCenter.riskMedium")
                              : t("securityCenter.riskLow")}
                        </Badge>
                        <VStack align="start" spacing={1} flex={1}>
                          <HStack spacing={2} flexWrap="wrap">
                            <Text fontSize="sm" fontWeight="600">
                              {x.name}
                            </Text>
                            <Text fontSize="2xs" color={sub}>
                              {x.browser} · {x.profile} · v{x.version} · MV{x.manifestVersion}
                            </Text>
                            {x.unpacked ? <Badge colorScheme="orange" fontSize="2xs">{t("securityCenter.unpacked")}</Badge> : null}
                          </HStack>
                          {x.permissions.length ? (
                            <HStack spacing={1} flexWrap="wrap">
                              {x.permissions.slice(0, 12).map((p) => (
                                <Badge key={p} variant="subtle" fontSize="2xs">
                                  {p}
                                </Badge>
                              ))}
                            </HStack>
                          ) : null}
                          {x.hostPermissions.length ? (
                            <Text fontSize="2xs" color={sub} wordBreak="break-all">
                              {t("securityCenter.hostPermissions")}: {x.hostPermissions.slice(0, 8).join(", ")}
                            </Text>
                          ) : null}
                          {x.reasons.length ? (
                            <Text fontSize="xs" color="orange.400">
                              {x.reasons.join(t("common.semicolon"))}
                            </Text>
                          ) : null}
                        </VStack>
                      </HStack>
                    </LiquidGlassCard>
                  ))}
                  {exts.length === 0 ? (
                    <Text fontSize="sm" color={sub}>
                      {t("securityCenter.noData")}
                    </Text>
                  ) : null}
                </VStack>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={3} flexWrap="wrap">
                  <Button size="sm" leftIcon={<FolderLock size={14} />} isLoading={busy === "sensitive"} onClick={loadSensitive}>
                    {t("securityCenter.scan")}
                  </Button>
                  <Button size="sm" variant="outline" leftIcon={<ShieldCheck size={14} />} onClick={rebuildSensitive}>
                    {t("securityCenter.rebuildBaseline")}
                  </Button>
                  <Text fontSize="xs" color={sub}>
                    {t("securityCenter.baselineAt")}: {sensitive?.hasBaseline ? fmtTime(sensitive.baselineAt) : t("securityCenter.noBaseline")}
                  </Text>
                  <Text fontSize="xs" color={sub}>
                    {t("securityCenter.sensitiveScanned")}: {sensitive?.scanned ?? 0}
                    {sensitive?.truncated ? " " + t("securityCenter.truncated") : ""}
                  </Text>
                </HStack>
                <Text fontSize="xs" color={sub}>
                  {t("securityCenter.sensitiveHint")}
                </Text>
                <Text fontSize="sm" fontWeight="600">
                  {t("securityCenter.changes")} ({sensitive?.changes.length ?? 0})
                </Text>
                <VStack align="stretch" spacing={2}>
                  {(sensitive?.changes ?? []).slice(0, 60).map((ch, i) => (
                    <LiquidGlassCard key={ch.path + i} p={3}>
                      <HStack align="start" spacing={3}>
                        <Badge colorScheme={ch.kind === "changed" || ch.kind === "removed" ? "red" : "gray"}>
                          {kindText(ch.kind)}
                        </Badge>
                        <VStack align="start" spacing={1} flex={1}>
                          <Text fontSize="xs" wordBreak="break-all">
                            {ch.path}
                          </Text>
                          <Text fontSize="2xs" color={sub}>
                            {ch.detail}
                          </Text>
                        </VStack>
                      </HStack>
                    </LiquidGlassCard>
                  ))}
                  {(sensitive?.changes ?? []).length === 0 ? (
                    <Text fontSize="sm" color={sub}>
                      {t("securityCenter.noChanges")}
                    </Text>
                  ) : null}
                </VStack>
                <Text fontSize="sm" fontWeight="600">
                  {t("securityCenter.sensitiveFiles")} ({sensitive?.files.length ?? 0})
                </Text>
                <LiquidGlassCard p={0} overflow="hidden">
                  <Table size="sm" variant="simple">
                    <Thead>
                      <Tr>
                        <Th>{t("securityCenter.path")}</Th>
                        <Th isNumeric>{t("securityCenter.size")}</Th>
                        <Th>{t("securityCenter.modified")}</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {(sensitive?.files ?? []).slice(0, 200).map((f) => (
                        <Tr key={f.path}>
                          <Td fontSize="xs" wordBreak="break-all">
                            {f.path}
                          </Td>
                          <Td isNumeric fontSize="xs">
                            {fmtSize(f.size)}
                          </Td>
                          <Td fontSize="xs">{fmtTime(f.modified)}</Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>
            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <HStack spacing={3} flexWrap="wrap">
                  <HStack spacing={2}>
                    <Switch isChecked={auto?.config.enabled ?? false} onChange={(e) => patchCfg({ enabled: e.target.checked })} />
                    <Text fontSize="sm">{t("securityCenter.guardEnabled")}</Text>
                  </HStack>
                  <Button size="sm" leftIcon={<ShieldCheck size={14} />} onClick={saveAuto}>
                    {t("securityCenter.save")}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => runJob("autoclean")}>
                    {t("securityCenter.runAutoclean")}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => runJob("service_check")}>
                    {t("securityCenter.runServiceCheck")}
                  </Button>
                  <Text fontSize="xs" color={sub}>
                    {t("securityCenter.lastRun")}: {auto ? fmtTime(Math.max(auto.lastAutocleanAt, auto.lastServiceCheckAt)) : "--"}
                  </Text>
                </HStack>
                <Text fontSize="xs" color={sub}>
                  {t("securityCenter.guardNote")}
                </Text>

                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={2}>
                    <Text fontSize="sm" fontWeight="600">
                      {t("securityCenter.jobs")}
                    </Text>
                    <HStack spacing={4} flexWrap="wrap">
                      <HStack spacing={2}>
                        <Switch isChecked={auto?.config.watchAutoclean ?? false} onChange={(e) => patchCfg({ watchAutoclean: e.target.checked })} />
                        <Text fontSize="sm">{t("securityCenter.jobAutoclean")}</Text>
                        <Input
                          size="xs"
                          w="5rem"
                          value={String(auto?.config.autocleanEveryMin ?? 360)}
                          onChange={(e) => patchCfg({ autocleanEveryMin: Number(e.target.value) || 0 })}
                        />
                        <Text fontSize="xs" color={sub}>
                          {t("securityCenter.minutes")}
                        </Text>
                      </HStack>
                      <HStack spacing={2}>
                        <Switch isChecked={auto?.config.watchServices ?? false} onChange={(e) => patchCfg({ watchServices: e.target.checked })} />
                        <Text fontSize="sm">{t("securityCenter.jobServiceCheck")}</Text>
                        <Input
                          size="xs"
                          w="5rem"
                          value={String(auto?.config.serviceEverySec ?? 120)}
                          onChange={(e) => patchCfg({ serviceEverySec: Number(e.target.value) || 0 })}
                        />
                        <Text fontSize="xs" color={sub}>
                          {t("securityCenter.seconds")}
                        </Text>
                      </HStack>
                      <HStack spacing={2}>
                        <Text fontSize="sm">{t("securityCenter.retry")}</Text>
                        <Input
                          size="xs"
                          w="3.75rem"
                          value={String(auto?.config.retryMax ?? 2)}
                          onChange={(e) => patchCfg({ retryMax: Number(e.target.value) || 0 })}
                        />
                        <Text fontSize="xs" color={sub}>
                          {t("securityCenter.times")}
                        </Text>
                      </HStack>
                    </HStack>
                  </VStack>
                </LiquidGlassCard>

                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={2}>
                    <Text fontSize="sm" fontWeight="600">
                      {t("securityCenter.serviceWatch")}
                    </Text>
                    <HStack spacing={2}>
                      <Input
                        size="sm"
                        maxW="min(16.25rem, 100%)"
                        placeholder={t("securityCenter.servicePlaceholder")}
                        value={svcDraft}
                        onChange={(e) => setSvcDraft(e.target.value)}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const name = svcDraft.trim();
                          if (!name || !auto) return;
                          if (auto.config.serviceWatch.some((w) => w.name.toLowerCase() === name.toLowerCase())) {
                            setSvcDraft("");
                            return;
                          }
                          patchCfg({ serviceWatch: [...auto.config.serviceWatch, { name, autoStart: true }] });
                          setSvcDraft("");
                        }}
                      >
                        {t("securityCenter.add")}
                      </Button>
                    </HStack>
                    {(auto?.config.serviceWatch ?? []).map((w) => {
                      const st = auto?.services.find((s) => s.name.toLowerCase() === w.name.toLowerCase());
                      return (
                        <HStack key={w.name} spacing={3} flexWrap="wrap">
                          <Badge colorScheme={st?.running ? "green" : "orange"}>{st?.running ? t("securityCenter.svcRunning") : t("securityCenter.svcStopped")}</Badge>
                          <Text fontSize="sm" minW="min(11.25rem, 100%)">
                            {w.name}
                          </Text>
                          <HStack spacing={2}>
                            <Switch
                              size="sm"
                              isChecked={w.autoStart}
                              onChange={(e) =>
                                patchCfg({
                                  serviceWatch: (auto?.config.serviceWatch ?? []).map((x) =>
                                    x.name === w.name ? { ...x, autoStart: e.target.checked } : x,
                                  ),
                                })
                              }
                            />
                            <Text fontSize="xs" color={sub}>
                              {t("securityCenter.autoStart")}
                            </Text>
                          </HStack>
                          <Button size="xs" variant="outline" onClick={() => startSvc(w.name)}>
                            {t("securityCenter.startNow")}
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => patchCfg({ serviceWatch: (auto?.config.serviceWatch ?? []).filter((x) => x.name !== w.name) })}
                          >
                            {t("securityCenter.remove")}
                          </Button>
                        </HStack>
                      );
                    })}
                    {(auto?.config.serviceWatch ?? []).length === 0 ? (
                      <Text fontSize="sm" color={sub}>
                        {t("securityCenter.serviceEmpty")}
                      </Text>
                    ) : null}
                  </VStack>
                </LiquidGlassCard>

                <LiquidGlassCard p={0} overflow="hidden">
                  <Table size="sm" variant="simple">
                    <Thead>
                      <Tr>
                        <Th>{t("securityCenter.job")}</Th>
                        <Th>{t("securityCenter.time")}</Th>
                        <Th>{t("securityCenter.result")}</Th>
                        <Th isNumeric>{t("securityCenter.attempts")}</Th>
                        <Th>{t("securityCenter.detail")}</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {(auto?.logs ?? []).slice(0, 20).map((l, i) => (
                        <Tr key={l.t + "-" + i}>
                          <Td fontSize="xs">{l.job}</Td>
                          <Td fontSize="xs">{fmtTime(l.t)}</Td>
                          <Td>
                            <Badge colorScheme={l.ok ? "green" : "red"}>{l.ok ? t("securityCenter.ok") : t("securityCenter.failed")}</Badge>
                          </Td>
                          <Td isNumeric fontSize="xs">
                            {l.attempts}
                          </Td>
                          <Td fontSize="xs" wordBreak="break-all">
                            {l.detail}
                          </Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                  {(auto?.logs ?? []).length === 0 ? (
                    <Text fontSize="sm" color={sub} p={4}>
                      {t("securityCenter.noData")}
                    </Text>
                  ) : null}
                </LiquidGlassCard>

                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={3}>
                    <Text fontSize="sm" fontWeight="600">
                      {t("securityCenter.scriptTitle")}
                    </Text>
                    <Text fontSize="xs" color={sub}>
                      {t("securityCenter.scriptNote")}
                    </Text>
                    <HStack spacing={2} flexWrap="wrap">
                      {templates.map((tp) => (
                        <Button
                          key={tp.id}
                          size="xs"
                          variant={tplId === tp.id ? "solid" : "outline"}
                          onClick={() => {
                            setTplId(tp.id);
                            setMade(null);
                            const next: Record<string, string> = {};
                            tp.params.forEach((pa) => (next[pa.key] = pa.defaultValue));
                            setTplParams(next);
                          }}
                        >
                          {tp.title}
                        </Button>
                      ))}
                    </HStack>
                    {templates
                      .filter((tp) => tp.id === tplId)
                      .map((tp) =>
                        tp.params.map((pa) => (
                          <HStack key={pa.key} spacing={2}>
                            <Text fontSize="sm" minW="min(5.625rem, 100%)">
                              {pa.label}
                            </Text>
                            <Input
                              size="sm"
                              maxW="min(22.5rem, 100%)"
                              placeholder={pa.placeholder}
                              value={tplParams[pa.key] ?? ""}
                              onChange={(e) => setTplParams((prev) => ({ ...prev, [pa.key]: e.target.value }))}
                            />
                          </HStack>
                        )),
                      )}
                    <HStack spacing={2}>
                      <Button size="sm" colorScheme="blue" onClick={makeScript}>
                        {t("securityCenter.scriptMake")}
                      </Button>
                      <Input
                        size="sm"
                        maxW="min(22.5rem, 100%)"
                        placeholder={t("securityCenter.scriptPathPlaceholder")}
                        value={savePath}
                        onChange={(e) => setSavePath(e.target.value)}
                      />
                      <Button size="sm" variant="outline" onClick={saveScript}>
                        {t("securityCenter.scriptSave")}
                      </Button>
                    </HStack>
                    {made ? (
                      <VStack align="stretch" spacing={2}>
                        {made.warnings.map((w, i) => (
                          <HStack key={i} spacing={2} color="orange.400">
                            <AlertTriangle size={13} />
                            <Text fontSize="xs">{w}</Text>
                          </HStack>
                        ))}
                        <Box as="pre" fontSize="xs" p={3} borderRadius="md" bg="blackAlpha.300" overflowX="auto" whiteSpace="pre-wrap">
                          {made.script}
                        </Box>
                      </VStack>
                    ) : null}
                  </VStack>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>
          </TabPanels>
        </Tabs>
      </VStack>

      <Modal isOpen={pendingProc !== null} onClose={() => setPendingProc(null)} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">{t("securityCenter.terminateConfirm")}</ModalHeader>
          <ModalBody>
            <VStack align="stretch" spacing={2}>
              <Text fontSize="sm">
                {pendingProc ? pendingProc.name + " (PID " + pendingProc.pid + ")" : ""}
              </Text>
              <Text fontSize="xs" color={sub} wordBreak="break-all">
                {pendingProc?.exe ?? ""}
              </Text>
              <HStack spacing={2} color="orange.400">
                <AlertTriangle size={14} />
                <Text fontSize="xs">{t("securityCenter.terminateHint")}</Text>
              </HStack>
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="ghost" mr={2} onClick={() => setPendingProc(null)}>
              {t("securityCenter.cancel")}
            </Button>
            <Button size="sm" colorScheme="red" onClick={doTerminate}>
              {t("securityCenter.terminate")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}


