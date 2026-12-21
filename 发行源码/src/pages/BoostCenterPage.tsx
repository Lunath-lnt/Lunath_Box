/**
 * 加速中心：一键游戏加速与还原、性能会话与前后对比报告、驱动版本对比、服务与驱动更新提醒。
 * 后端只做只读采集与可还原的编排；结束进程一类的动作一律不在这里做。
 */
import {
  Badge, Box, Button, HStack, Heading, Input, Spinner, Switch, Tab, TabList,
  TabPanel, TabPanels, Table, Tabs, Tbody, Td, Text, Th, Thead, Tr, VStack,
  Center, useColorModeValue, useToast,
} from "@chakra-ui/react";
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Gauge, RefreshCw, Rocket, ShieldCheck, Zap } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface BoostConfig {
  suppressBackground: boolean; prioritizeGame: boolean; networkTweaks: boolean;
  dnsBoost: boolean; dnsPrimary: string; dnsSecondary: string;
  powerPlan: boolean; clearDnsCache: boolean;
}
interface OptimizeGameConfig { id: string; name: string; process_names: string[]; }
interface RunningProcessInfo { name: string; pid: number; memory_mb: number; exe_path: string; }
interface BoostStep { key: string; label: string; ok: boolean; detail: string; }
interface BoostStatus { active: boolean; appliedAt: number | null; steps: BoostStep[]; gameExe: string | null; }
interface PerfSession {
  id: string; name: string; game: string; stage: string; startedAt: number; endedAt: number;
  durationSec: number; driver: string; sampleCount: number; avgFps: number | null;
  low1: number | null; low01: number | null; cpuAvg: number | null; memPeak: number | null;
  tempMax: number | null; notes: string;
}
interface DriverGroup {
  driver: string; sessions: number; avgFps: number | null; low1: number | null;
  low01: number | null; bestAvgFps: number | null; lastAt: number;
}
interface BeforeAfter {
  game: string; before: PerfSession; during: PerfSession; fpsDelta: number | null;
  low1Delta: number | null; cpuDelta: number | null; memDelta: number | null; verdict: string;
}
interface ActiveCapture { id: string; name: string; game: string; stage: string; startedAt: number; sampleCount: number; }
interface ServiceAdvice {
  name: string; display: string; state: string; startType: string;
  recommended: string; deviates: boolean; note: string;
}
interface UpdateAdvice {
  appVersion: string; appLatest: string | null; appHasUpdate: boolean;
  gpuDriver: string | null; gpuLatest: string | null; gpuHasUpdate: boolean; gpuUrl: string | null;
  services: ServiceAdvice[]; manifestUpdatedAt: string | null; notes: string[];
}

const STAGES = ["before", "during", "after"] as const;

function fmtTime(ms: number | null): string {
  if (!ms) return "--";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}
function num(v: number | null, digits = 1, unit = ""): string {
  if (v === null || v === undefined) return "--";
  return v.toFixed(digits) + unit;
}

const procStem = (name: string): string => name.trim().replace(/\.exe$/i, "").toLowerCase();

// 从「游戏进程优化」已配置游戏与当前运行进程里找出正在运行的已配置游戏；
// 找不到则返回 null（后端会如实记为未执行，不再以成功表象空跑）。
async function resolveBoostExe(): Promise<string | null> {
  try {
    const [configs, procs] = await Promise.all([
      invoke<OptimizeGameConfig[] | null>("get_game_optimize_configs"),
      invoke<RunningProcessInfo[] | null>("list_running_processes"),
    ]);
    const games = Array.isArray(configs) ? configs : [];
    const running = Array.isArray(procs) ? procs : [];
    for (const proc of running) {
      const stem = procStem(proc.name);
      if (!stem) continue;
      const matched = games.some((g) => g.process_names.some((n) => procStem(n) === stem));
      if (matched) return proc.exe_path || proc.name;
    }
    return null;
  } catch {
    return null;
  }
}

export default function BoostCenterPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const subText = useColorModeValue("gray.600", "gray.300");
  const cardBg = useColorModeValue("white", "whiteAlpha.100");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");

  const [config, setConfig] = useState<BoostConfig | null>(null);
  const [status, setStatus] = useState<BoostStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<BoostStep[] | null>(null);
  const [sessions, setSessions] = useState<PerfSession[]>([]);
  const [capture, setCapture] = useState<ActiveCapture | null>(null);
  const [drivers, setDrivers] = useState<DriverGroup[]>([]);
  const [compareGame, setCompareGame] = useState("");
  const [compare, setCompare] = useState<BeforeAfter | null>(null);
  const [advice, setAdvice] = useState<UpdateAdvice | null>(null);
  const [adviceLoading, setAdviceLoading] = useState(false);
  const [pageLoading, setPageLoading] = useState(true);
  const [pageError, setPageError] = useState(false);
  const [form, setForm] = useState({ name: "", game: "", stage: "before" as (typeof STAGES)[number] });

  const loadBoost = useCallback(async (showToast = false): Promise<boolean> => {
    try {
      const [c, s] = await Promise.all([invoke<BoostConfig>("boost_get_config"), invoke<BoostStatus>("boost_status")]);
      setConfig(c); setStatus(s);
      return true;
    } catch (e) {
      console.error("Failed to load boost center state:", e);
      if (showToast) toast({ title: t("pageError.title"), status: "error", duration: 4000 });
      return false;
    }
  }, [toast, t]);

  const loadPerf = useCallback(async (showToast = false): Promise<boolean> => {
    try {
      const [list, cap, groups] = await Promise.all([
        invoke<PerfSession[]>("perf_list", { limit: 60 }),
        invoke<ActiveCapture | null>("perf_state"),
        invoke<DriverGroup[]>("perf_driver_compare"),
      ]);
      setSessions(list); setCapture(cap); setDrivers(groups);
      return true;
    } catch (e) {
      console.error("Failed to load performance center data:", e);
      if (showToast) toast({ title: t("pageError.title"), status: "error", duration: 4000 });
      return false;
    }
  }, [toast, t]);

  const loadInitial = useCallback(async () => {
    setPageLoading(true);
    setPageError(false);
    const [boostOk, perfOk] = await Promise.all([loadBoost(false), loadPerf(false)]);
    setPageError(!(boostOk && perfOk));
    setPageLoading(false);
  }, [loadBoost, loadPerf]);

  useEffect(() => { void loadInitial(); }, [loadInitial]);

  useEffect(() => {
    if (!capture) return;
    const timer = window.setInterval(async () => {
      try { setCapture(await invoke<ActiveCapture | null>("perf_state")); } catch { /* 轮询失败忽略 */ }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [capture]);

  const patchConfig = (patch: Partial<BoostConfig>) => { if (config) setConfig({ ...config, ...patch }); };

  const saveConfig = async () => {
    if (!config) return;
    setBusy(true);
    try {
      setConfig(await invoke<BoostConfig>("boost_set_config", { config }));
      toast({ title: t("boostCenter.saved"), status: "success", duration: 2500 });
    } catch (e) { toast({ title: String(e), status: "error", duration: 4000 }); } finally { setBusy(false); }
  };

  const applyBoost = async () => {
    setBusy(true);
    try {
      // 先把页面上当前开关/输入落盘，避免后端按配置文件里的旧值执行未保存的改动
      if (config) {
        const saved = await invoke<BoostConfig>("boost_set_config", { config });
        setConfig(saved);
      }
      const gameExe = await resolveBoostExe();
      const s = await invoke<BoostStatus>("boost_apply", { gameExe });
      setStatus(s); setSteps(s.steps);
      toast({ title: t("boostCenter.applied"), status: "success", duration: 3000 });
    } catch (e) { toast({ title: String(e), status: "error", duration: 4000 }); } finally { setBusy(false); }
  };

  const restoreBoost = async () => {
    setBusy(true);
    try {
      const s = await invoke<BoostStatus>("boost_restore");
      setStatus(s); setSteps(s.steps);
      toast({ title: t("boostCenter.restored"), status: "success", duration: 3000 });
    } catch (e) { toast({ title: String(e), status: "error", duration: 4000 }); } finally { setBusy(false); }
  };

  const startCapture = async () => {
    if (!form.name.trim() || !form.game.trim()) {
      toast({ title: t("boostCenter.needNameGame"), status: "warning", duration: 3000 });
      return;
    }
    setBusy(true);
    try {
      await invoke<PerfSession>("perf_start", { name: form.name.trim(), game: form.game.trim(), stage: form.stage });
      await loadPerf();
      toast({ title: t("boostCenter.captureStarted"), status: "success", duration: 2500 });
    } catch (e) { toast({ title: String(e), status: "error", duration: 4000 }); } finally { setBusy(false); }
  };

  const stopCapture = async () => {
    setBusy(true);
    try {
      await invoke<PerfSession>("perf_stop");
      await loadPerf();
      toast({ title: t("boostCenter.captureSaved"), status: "success", duration: 2500 });
    } catch (e) { toast({ title: String(e), status: "error", duration: 4000 }); } finally { setBusy(false); }
  };

  const removeSession = async (id: string) => {
    try { await invoke<boolean>("perf_delete", { id }); await loadPerf(); }
    catch (e) { toast({ title: String(e), status: "error", duration: 4000 }); }
  };

  const runCompare = async () => {
    if (!compareGame.trim()) {
      toast({ title: t("boostCenter.needGame"), status: "warning", duration: 3000 });
      return;
    }
    try {
      const r = await invoke<BeforeAfter | null>("perf_before_after", { game: compareGame.trim() });
      setCompare(r);
      if (!r) toast({ title: t("boostCenter.noCompare"), status: "info", duration: 3000 });
    } catch (e) { toast({ title: String(e), status: "error", duration: 4000 }); }
  };

  const scanAdvice = async () => {
    setAdviceLoading(true);
    try { setAdvice(await invoke<UpdateAdvice>("update_advisor_scan")); }
    catch (e) { toast({ title: String(e), status: "error", duration: 4000 }); } finally { setAdviceLoading(false); }
  };

  const toggleOf = (key: keyof BoostConfig) => (
    <Switch isChecked={!!config?.[key]} onChange={(e) => patchConfig({ [key]: e.target.checked } as Partial<BoostConfig>)} />
  );

  return (
    <Box minH="100vh" pt={navPosition === "top" ? "64px" : 0}>
      <VStack align="stretch" spacing={4} p={4}>
        <HStack spacing={3}>
          <Button variant="ghost" size="sm" leftIcon={<ArrowLeft size={16} />} onClick={() => navigate("/builtin-tools")}>
            {t("common.back")}
          </Button>
          <Heading size="md" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>{t("sidebar.boostCenter")}</Heading>
          <Badge colorScheme={status?.active ? "green" : "gray"}>
            {status?.active ? t("boostCenter.active") : t("boostCenter.idle")}
          </Badge>
          <Spinner size="sm" display={busy ? "block" : "none"} />
        </HStack>

        {pageLoading ? (
          <Center py={20}>
            <VStack spacing={3}>
              <Spinner size="lg" color="teal.400" />
              <Text fontSize="sm" color={subText}>{t("syscheck.loading")}</Text>
            </VStack>
          </Center>
        ) : pageError ? (
          <Center py={16}>
            <LiquidGlassCard p={6} bg={cardBg} borderColor={borderColor}>
              <VStack spacing={3}>
                <Text fontSize="sm" color={subText}>{t("pageError.title")}</Text>
                <Button
                  size="sm"
                  variant="outline"
                  leftIcon={<RefreshCw size={14} />}
                  onClick={() => void loadInitial()}
                >
                  {t("home.randomImage.retry")}
                </Button>
              </VStack>
            </LiquidGlassCard>
          </Center>
        ) : (
        <Tabs variant="soft-rounded" colorScheme="teal">
          <TabList flexWrap="wrap" gap={2}>
            <Tab><HStack spacing={2}><Zap size={16} /><Text>{t("boostCenter.tabBoost")}</Text></HStack></Tab>
            <Tab><HStack spacing={2}><Gauge size={16} /><Text>{t("boostCenter.tabPerf")}</Text></HStack></Tab>
            <Tab><HStack spacing={2}><Rocket size={16} /><Text>{t("boostCenter.tabDriver")}</Text></HStack></Tab>
            <Tab><HStack spacing={2}><ShieldCheck size={16} /><Text>{t("boostCenter.tabUpdate")}</Text></HStack></Tab>
          </TabList>

          <TabPanels>
            <TabPanel px={0}>
              <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                <VStack align="stretch" spacing={3}>
                  <Text color={subText} fontSize="sm">{t("boostCenter.boostHint")}</Text>
                  <HStack justify="space-between"><Text>{t("boostCenter.suppressBackground")}</Text>{toggleOf("suppressBackground")}</HStack>
                  <HStack justify="space-between"><Text>{t("boostCenter.prioritizeGame")}</Text>{toggleOf("prioritizeGame")}</HStack>
                  <HStack justify="space-between"><Text>{t("boostCenter.networkTweaks")}</Text>{toggleOf("networkTweaks")}</HStack>
                  <HStack justify="space-between"><Text>{t("boostCenter.dnsBoost")}</Text>{toggleOf("dnsBoost")}</HStack>
                  <HStack spacing={2}>
                    <Input size="sm" placeholder="223.5.5.5" value={config?.dnsPrimary || ""} onChange={(e) => patchConfig({ dnsPrimary: e.target.value })} />
                    <Input size="sm" placeholder="119.29.29.29" value={config?.dnsSecondary || ""} onChange={(e) => patchConfig({ dnsSecondary: e.target.value })} />
                  </HStack>
                  <HStack justify="space-between"><Text>{t("boostCenter.powerPlan")}</Text>{toggleOf("powerPlan")}</HStack>
                  <HStack justify="space-between"><Text>{t("boostCenter.clearDnsCache")}</Text>{toggleOf("clearDnsCache")}</HStack>
                  <HStack spacing={2} pt={1}>
                    <Button size="sm" colorScheme="teal" onClick={applyBoost} isLoading={busy}>{t("boostCenter.apply")}</Button>
                    <Button size="sm" variant="outline" onClick={restoreBoost} isLoading={busy}>{t("boostCenter.restore")}</Button>
                    <Button size="sm" variant="ghost" onClick={saveConfig} isLoading={busy}>{t("boostCenter.saveConfig")}</Button>
                  </HStack>
                  {(steps || status?.steps || []).length > 0 && (
                    <Table size="sm" variant="simple">
                      <Thead><Tr><Th>{t("boostCenter.step")}</Th><Th>{t("boostCenter.result")}</Th><Th>{t("boostCenter.detail")}</Th></Tr></Thead>
                      <Tbody>
                        {(steps || status?.steps || []).map((s) => (
                          <Tr key={s.key}>
                            <Td>{s.label}</Td>
                            <Td><Badge colorScheme={s.ok ? "green" : "orange"}>{s.ok ? t("boostCenter.ok") : t("boostCenter.fail")}</Badge></Td>
                            <Td fontSize="sm" color={subText}>{s.detail}</Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                  )}
                </VStack>
              </LiquidGlassCard>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <VStack align="stretch" spacing={3}>
                    <Text color={subText} fontSize="sm">{t("boostCenter.perfHint")}</Text>
                    <HStack spacing={2}>
                      <Input size="sm" placeholder={t("boostCenter.sessionName")} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                      <Input size="sm" placeholder={t("boostCenter.gameName")} value={form.game} onChange={(e) => setForm({ ...form, game: e.target.value })} />
                      <CustomSelect
                        width="150px"
                        value={form.stage}
                        onChange={(value) => setForm({ ...form, stage: value as (typeof STAGES)[number] })}
                        options={[
                          { value: "before", label: t("boostCenter.stageBefore") },
                          { value: "during", label: t("boostCenter.stageDuring") },
                          { value: "after", label: t("boostCenter.stageAfter") },
                        ]}
                        aria-label={t("boostCenter.stage")}
                      />
                    </HStack>
                    <HStack spacing={2}>
                      <Button size="sm" colorScheme="teal" onClick={startCapture} isLoading={busy} isDisabled={!!capture}>{t("boostCenter.startCapture")}</Button>
                      <Button size="sm" colorScheme="orange" onClick={stopCapture} isLoading={busy} isDisabled={!capture}>{t("boostCenter.stopCapture")}</Button>
                      <Button size="sm" variant="ghost" leftIcon={<RefreshCw size={14} />} onClick={() => void loadPerf(true)}>{t("common.refresh")}</Button>
                      {capture && <Badge colorScheme="red">{t("boostCenter.recording")} {capture.sampleCount}</Badge>}
                    </HStack>
                    <HStack spacing={2}>
                      <Input size="sm" maxW="260px" placeholder={t("boostCenter.compareGame")} value={compareGame} onChange={(e) => setCompareGame(e.target.value)} />
                      <Button size="sm" variant="outline" onClick={runCompare}>{t("boostCenter.compare")}</Button>
                    </HStack>
                    {compare && (
                      <Box borderWidth="1px" borderColor={borderColor} borderRadius="md" p={3}>
                        <Text fontWeight="semibold">{compare.verdict}</Text>
                        <Text fontSize="sm" color={subText}>
                          {t("boostCenter.deltaFps")} {num(compare.fpsDelta, 1, "%")} · {t("boostCenter.deltaLow1")} {num(compare.low1Delta, 1, "%")} · CPU {num(compare.cpuDelta, 1, "%")} · {t("boostCenter.deltaMem")} {num(compare.memDelta, 0, " MB")}
                        </Text>
                      </Box>
                    )}
                  </VStack>
                </LiquidGlassCard>

                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <Table size="sm" variant="simple">
                    <Thead>
                      <Tr>
                        <Th>{t("boostCenter.sessionName")}</Th><Th>{t("boostCenter.gameName")}</Th><Th>{t("boostCenter.stage")}</Th>
                        <Th>{t("boostCenter.driver")}</Th><Th>{t("boostCenter.avgFps")}</Th><Th>1% Low</Th>
                        <Th>{t("boostCenter.duration")}</Th><Th>{t("boostCenter.startAt")}</Th><Th />
                      </Tr>
                    </Thead>
                    <Tbody>
                      {sessions.map((s) => (
                        <Tr key={s.id}>
                          <Td>{s.name}</Td><Td>{s.game}</Td>
                          <Td><Badge>{s.stage}</Badge></Td>
                          <Td>{s.driver || "--"}</Td>
                          <Td>{num(s.avgFps)}</Td><Td>{num(s.low1)}</Td>
                          <Td>{s.durationSec}s</Td><Td fontSize="sm">{fmtTime(s.startedAt)}</Td>
                          <Td><Button size="xs" variant="ghost" colorScheme="red" onClick={() => removeSession(s.id)}>{t("common.delete")}</Button></Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                <VStack align="stretch" spacing={3}>
                  <Text color={subText} fontSize="sm">{t("boostCenter.driverHint")}</Text>
                  <Table size="sm" variant="simple">
                    <Thead><Tr><Th>{t("boostCenter.driver")}</Th><Th>{t("boostCenter.sessions")}</Th><Th>{t("boostCenter.avgFps")}</Th><Th>1% Low</Th><Th>0.1% Low</Th><Th>{t("boostCenter.best")}</Th><Th>{t("boostCenter.lastAt")}</Th></Tr></Thead>
                    <Tbody>
                      {drivers.map((d) => (
                        <Tr key={d.driver}>
                          <Td>{d.driver}</Td><Td>{d.sessions}</Td><Td>{num(d.avgFps)}</Td>
                          <Td>{num(d.low1)}</Td><Td>{num(d.low01)}</Td><Td>{num(d.bestAvgFps)}</Td>
                          <Td fontSize="sm">{fmtTime(d.lastAt)}</Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                </VStack>
              </LiquidGlassCard>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <VStack align="stretch" spacing={3}>
                    <HStack spacing={2}>
                      <Button size="sm" colorScheme="teal" onClick={scanAdvice} isLoading={adviceLoading}>{t("boostCenter.scan")}</Button>
                      {advice?.manifestUpdatedAt && <Badge>{t("boostCenter.manifest")} {advice.manifestUpdatedAt}</Badge>}
                    </HStack>
                    {advice && (
                      <VStack align="stretch" spacing={1}>
                        <Text>{t("boostCenter.appVersion")}: {advice.appVersion} {advice.appHasUpdate ? <Badge colorScheme="orange">{t("boostCenter.hasUpdate")} {advice.appLatest}</Badge> : null}</Text>
                        <Text>
                          {t("boostCenter.gpuDriver")}: {advice.gpuDriver || t("boostCenter.notNvidia")}{" "}
                          {advice.gpuHasUpdate ? <Badge colorScheme="orange">{t("boostCenter.hasUpdate")} {advice.gpuLatest}</Badge> : null}
                        </Text>
                        {advice.notes.map((n, i) => (<Text key={i} fontSize="sm" color={subText}>{n}</Text>))}
                      </VStack>
                    )}
                  </VStack>
                </LiquidGlassCard>
                {advice && advice.services.length > 0 && (
                  <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                    <Table size="sm" variant="simple">
                      <Thead><Tr><Th>{t("boostCenter.service")}</Th><Th>{t("boostCenter.state")}</Th><Th>{t("boostCenter.startType")}</Th><Th>{t("boostCenter.recommend")}</Th><Th>{t("boostCenter.note")}</Th></Tr></Thead>
                      <Tbody>
                        {advice.services.map((s) => (
                          <Tr key={s.name}>
                            <Td>{s.display}</Td><Td>{s.state}</Td><Td>{s.startType}</Td>
                            <Td><Badge colorScheme={s.deviates ? "orange" : "gray"}>{s.recommended}</Badge></Td>
                            <Td fontSize="sm" color={subText}>{s.note}</Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                  </LiquidGlassCard>
                )}
              </VStack>
            </TabPanel>
          </TabPanels>
        </Tabs>
        )}
      </VStack>
    </Box>
  );
}
