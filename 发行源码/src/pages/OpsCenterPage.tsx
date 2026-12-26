/**
 * 运维中心：每日体检简报、证据链报告、智能备份、带宽守护、AI 助手、单向推送与本机只读诊断。
 * 后端只读采集为主；写操作限于自己的数据目录与用户明确确认的处置动作。
 */
import {
  Badge, Box, Button, Checkbox, HStack, Heading, Input, Spinner, Switch, Tab, TabList,
  Spacer,
  TabPanel, TabPanels, Table, Tabs, Tbody, Td, Text, Th, Thead, Tr, VStack,
  useColorModeValue, useToast, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay,
} from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Bot, FileCheck2, ListChecks, Network, Send, ShieldAlert } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface BriefItem { key: string; label: string; level: string; value: string; advice: string; }
interface DailyBrief { id: string; date: string; generatedAt: number; score: number; summary: string; items: BriefItem[]; }
interface BriefConfig { autoEnabled: boolean; hour: number; pushEnabled: boolean; }
interface EvidenceEvent { t: number; kind: string; title: string; detail: string; }
interface EvidenceSection { name: string; summary: string; hash: string; }
interface EvidenceReport { id: string; builtAt: number; timeline: EvidenceEvent[]; sections: EvidenceSection[]; notes: string[]; }
interface EvidenceMeta { id: string; builtAt: number; events: number; sections: number; path: string; }
interface BackupSource { path: string; label: string; exists: boolean; bytes: number; files: number; }
interface BackupConfig { sources: string[]; mode: string; maxTotalMb: number; maxFileMb: number; excludeKeywords: string[]; }
interface BackupPlan { kind: string; reason: string; files: number; bytes: number; changed: number; }
interface BackupRun { id: string; kind: string; startedAt: number; endedAt: number; files: number; bytes: number; skipped: number; manifest: string; errors: string[]; }
interface BackupMeta { id: string; kind: string; at: number; files: number; bytes: number; manifest: string; }
interface RestoreResult { dryRun: boolean; planned: number; restored: number; skipped: string[]; }
interface ProcessNet {
  pid: number; name: string; path: string; connCount: number; remoteTop: string[];
  cpu: number; memMb: number; score: number; suspicious: boolean; reason: string;
}
interface NetGuardSnapshot { at: number; downKbps: number; upKbps: number; processes: ProcessNet[]; notes: string[]; }
interface NetGuardConfig { enabled: boolean; thresholdKbps: number; watchPid: number | null; }
interface AiConfig { enabled: boolean; baseUrl: string; model: string; timeoutSec: number; }
interface AiFinding { level: string; title: string; detail: string; evidence: string; }
interface AiResult { source: string; title: string; summary: string; findings: AiFinding[]; notes: string[]; }
interface ProcessScore { pid: number; name: string; path: string; score: number; reasons: string[]; }
interface PushConfig { enabled: boolean; kind: string; chatId: string; webhookUrl: string; tokenFile: string; bootSummary: boolean; }
interface PushResult { ok: boolean; status: number; detail: string; at: number; }
interface PushStatus { configured: boolean; lastAt: number | null; lastOk: boolean; note: string; }
interface RemoteStatus { allowed: string[]; configured: boolean; enabled: boolean; note: string; }
interface RemoteResult { updateId: number; cmd: string; accepted: boolean; output: string; at: number; }

function pad2(n: number): string { return n < 10 ? "0" + n : String(n); }
function fmt(ms: number | null | undefined): string {
  if (!ms) return "--";
  const d = new Date(ms);
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}
function mb(bytes: number): string {
  if (!bytes) return "0 MB";
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + " MB";
  return (bytes / 1073741824).toFixed(2) + " GB";
}

export default function OpsCenterPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const subText = useColorModeValue("gray.600", "gray.300");
  const cardBg = useColorModeValue("white", "whiteAlpha.100");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const [busy, setBusy] = useState(false);
  const [confirmKill, setConfirmKill] = useState<ProcessNet | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<{ id: string; meta: BackupMeta; plan: RestoreResult | null } | null>(null);
  const cancelRestoreRef = useRef<HTMLButtonElement>(null);

  const [brief, setBrief] = useState<DailyBrief | null>(null);
  const [briefCfg, setBriefCfg] = useState<BriefConfig | null>(null);
  const [briefHistory, setBriefHistory] = useState<DailyBrief[]>([]);
  const [reports, setReports] = useState<EvidenceMeta[]>([]);
  const [report, setReport] = useState<EvidenceReport | null>(null);
  const [sources, setSources] = useState<BackupSource[]>([]);
  const [backupCfg, setBackupCfg] = useState<BackupConfig | null>(null);
  const [plan, setPlan] = useState<BackupPlan | null>(null);
  const [backups, setBackups] = useState<BackupMeta[]>([]);
  const [restore, setRestore] = useState<RestoreResult | null>(null);
  const [snapshot, setSnapshot] = useState<NetGuardSnapshot | null>(null);
  const [guardCfg, setGuardCfg] = useState<NetGuardConfig | null>(null);
  const [aiCfg, setAiCfg] = useState<AiConfig | null>(null);
  const [aiResult, setAiResult] = useState<AiResult | null>(null);
  const [scores, setScores] = useState<ProcessScore[]>([]);
  const [codePath, setCodePath] = useState("");
  const [pushCfg, setPushCfg] = useState<PushConfig | null>(null);
  const [pushStatus, setPushStatus] = useState<PushStatus | null>(null);
  const [pushText, setPushText] = useState("");
  const [remote, setRemote] = useState<RemoteStatus | null>(null);
  const [remoteLog, setRemoteLog] = useState<RemoteResult[]>([]);

  const fail = (e: unknown) => toast({ title: String(e), status: "error", duration: 5000 });

  const loadBrief = useCallback(async () => {
    try {
      const [today, cfg, list] = await Promise.all([
        invoke<DailyBrief | null>("brief_today"),
        invoke<BriefConfig>("brief_config"),
        invoke<DailyBrief[]>("brief_list", { limit: 14 }),
      ]);
      setBrief(today); setBriefCfg(cfg); setBriefHistory(list);
    } catch (e) { fail(e); }
  }, [toast]);

  const loadEvidence = useCallback(async () => {
    try { setReports(await invoke<EvidenceMeta[]>("evidence_list", { limit: 20 })); } catch (e) { fail(e); }
  }, [toast]);

  const loadBackup = useCallback(async () => {
    try {
      const [src, cfg, list] = await Promise.all([
        invoke<BackupSource[]>("backup_sources"),
        invoke<BackupConfig>("backup_get_config"),
        invoke<BackupMeta[]>("backup_list"),
      ]);
      setSources(src); setBackupCfg(cfg); setBackups(list);
    } catch (e) { fail(e); }
  }, [toast]);

  const loadGuard = useCallback(async () => {
    try {
      const [snap, cfg] = await Promise.all([
        invoke<NetGuardSnapshot>("net_guard_snapshot"),
        invoke<NetGuardConfig>("net_guard_config"),
      ]);
      setSnapshot(snap); setGuardCfg(cfg);
    } catch (e) { fail(e); }
  }, [toast]);

  const loadAi = useCallback(async () => {
    try { setAiCfg(await invoke<AiConfig>("ai_get_config")); } catch (e) { fail(e); }
  }, [toast]);

  const loadPush = useCallback(async () => {
    try {
      const [cfg, st] = await Promise.all([
        invoke<PushConfig>("push_get_config"),
        invoke<PushStatus>("push_status"),
      ]);
      setPushCfg(cfg); setPushStatus(st);
    } catch (e) { fail(e); }
  }, [toast]);

  const loadRemote = useCallback(async () => {
    try { setRemote(await invoke<RemoteStatus>("remote_cmd_status")); } catch { /* 未配置时保持空白 */ }
  }, []);
  useEffect(() => { void loadBrief(); void loadEvidence(); void loadBackup(); void loadGuard(); void loadAi(); void loadRemote(); void loadPush(); },
    [loadBrief, loadEvidence, loadBackup, loadGuard, loadAi, loadPush, loadRemote]);

  const genBrief = async () => {
    setBusy(true);
    try {
      setBrief(await invoke<DailyBrief>("brief_generate"));
      await loadBrief();
      toast({ title: t("opsCenter.briefDone"), status: "success", duration: 2500 });
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const saveBriefCfg = async (patch: Partial<BriefConfig>) => {
    if (!briefCfg) return;
    const next = { ...briefCfg, ...patch };
    setBriefCfg(next);
    try { setBriefCfg(await invoke<BriefConfig>("brief_set_auto", { enabled: next.autoEnabled, hour: next.hour })); }
    catch (e) { fail(e); }
  };

  const buildEvidence = async () => {
    setBusy(true);
    try {
      setReport(await invoke<EvidenceReport>("evidence_build"));
      await loadEvidence();
      toast({ title: t("opsCenter.evidenceDone"), status: "success", duration: 2500 });
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const openEvidence = async (id: string) => {
    try { setReport(await invoke<EvidenceReport>("evidence_read", { id })); } catch (e) { fail(e); }
  };

  const exportEvidence = async (id: string) => {
    try {
      const path = await invoke<string>("evidence_export", { id });
      toast({ title: path, status: "success", duration: 6000 });
    } catch (e) { fail(e); }
  };

  const saveBackupCfg = async (patch: Partial<BackupConfig>) => {
    if (!backupCfg) return;
    const next = { ...backupCfg, ...patch };
    setBackupCfg(next);
    try { setBackupCfg(await invoke<BackupConfig>("backup_set_config", { config: next })); } catch (e) { fail(e); }
  };

  const toggleSource = (path: string, on: boolean) => {
    if (!backupCfg) return;
    const list = on ? [...backupCfg.sources, path] : backupCfg.sources.filter((p) => p !== path);
    void saveBackupCfg({ sources: list });
  };

  const makePlan = async () => {
    try { setPlan(await invoke<BackupPlan>("backup_plan")); } catch (e) { fail(e); }
  };

  const runBackup = async (kind?: string) => {
    setBusy(true);
    try {
      const run = await invoke<BackupRun>("backup_run", { kind: kind ?? null });
      toast({ title: t("opsCenter.backupFiles") + " " + run.files + " / " + mb(run.bytes), status: "success", duration: 4000 });
      await loadBackup();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const doRestore = async (id: string, dryRun: boolean) => {
    setBusy(true);
    try { setRestore(await invoke<RestoreResult>("backup_restore", { id, dryRun })); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };

  // N03：真实还原前先强制干跑取得计划，弹确认框展示覆盖范围后再执行
  const requestRestore = async (b: BackupMeta) => {
    setBusy(true);
    try {
      const plan = await invoke<RestoreResult>("backup_restore", { id: b.id, dryRun: true });
      setConfirmRestore({ id: b.id, meta: b, plan });
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const confirmRestoreBackup = async () => {
    if (!confirmRestore) return;
    const id = confirmRestore.id;
    setConfirmRestore(null);
    await doRestore(id, false);
  };

  const refreshGuard = async () => {
    setBusy(true);
    try {
      const [snap, cfg] = await Promise.all([
        invoke<NetGuardSnapshot>("net_guard_snapshot"),
        invoke<NetGuardConfig>("net_guard_config"),
      ]);
      setSnapshot(snap); setGuardCfg(cfg);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const saveGuardCfg = async (patch: Partial<NetGuardConfig>) => {
    if (!guardCfg) return;
    const next = { ...guardCfg, ...patch };
    setGuardCfg(next);
    try {
      setGuardCfg(await invoke<NetGuardConfig>("net_guard_watch", { enabled: next.enabled, thresholdKbps: next.thresholdKbps, watchPid: next.watchPid ?? null }));
    } catch (e) { fail(e); }
  };

  const killProcess = async (proc: ProcessNet) => {
    setConfirmKill(null);
    try {
      const msg = await invoke<string>("net_guard_terminate", { pid: proc.pid, confirm: true });
      toast({ title: msg, status: "success", duration: 4000 });
      await refreshGuard();
    } catch (e) { fail(e); }
  };

  const saveAiCfg = async (patch: Partial<AiConfig>) => {
    if (!aiCfg) return;
    const next = { ...aiCfg, ...patch };
    setAiCfg(next);
    try { setAiCfg(await invoke<AiConfig>("ai_set_config", { config: next })); } catch (e) { fail(e); }
  };

  const runAi = async (kind: "logs" | "perf" | "code" | "score") => {
    setBusy(true);
    try {
      if (kind === "score") { setScores(await invoke<ProcessScore[]>("ai_score_processes")); }
      else if (kind === "logs") { setAiResult(await invoke<AiResult>("ai_explain_logs")); }
      else if (kind === "perf") { setAiResult(await invoke<AiResult>("ai_perf_diagnose")); }
      else { setAiResult(await invoke<AiResult>("ai_code_review", { path: codePath })); }
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const savePushCfg = async (patch: Partial<PushConfig>) => {
    if (!pushCfg) return;
    const next = { ...pushCfg, ...patch };
    setPushCfg(next);
    try { setPushCfg(await invoke<PushConfig>("push_set_config", { config: next })); } catch (e) { fail(e); }
  };


  const runRemote = async (cmd: string) => {
    setBusy(true);
    try {
      const r = await invoke<RemoteResult>("remote_cmd_run", { cmd: { cmd: cmd, arg: "", updateId: Date.now() } });
      setRemoteLog((prev) => [r, ...prev].slice(0, 10));
      toast({ title: r.accepted ? r.cmd + t("opsCenter.executed") : r.output, status: r.accepted ? "success" : "warning", duration: 4000 });
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const doPush = async (kind: "test" | "boot" | "text") => {
    setBusy(true);
    try {
      let r: PushResult;
      if (kind === "test") r = await invoke<PushResult>("push_test");
      else if (kind === "boot") r = await invoke<PushResult>("push_boot_summary");
      else r = await invoke<PushResult>("push_send", { text: pushText });
      toast({ title: r.detail || ("HTTP " + r.status), status: r.ok ? "success" : "error", duration: 5000 });
      await loadPush();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const levelColor = (level: string) => {
    const l = (level || "").toLowerCase();
    return l === "bad" || l === "high" ? "red" : l === "warn" ? "orange" : l === "info" ? "blue" : "green";
  };
  const levelText = (level: string) => {
    const l = (level || "").toLowerCase();
    if (l === "ok") return t("opsCenter.levelOk");
    if (l === "info") return t("opsCenter.levelInfo");
    if (l === "warn") return t("opsCenter.levelWarn");
    if (l === "bad") return t("opsCenter.levelBad");
    if (l === "high") return t("opsCenter.levelHigh");
    return level;
  };
  const sourceText = (source: string) =>
    (source || "").toLowerCase() === "ai" ? t("opsCenter.sourceAi") : t("opsCenter.sourceOffline");

  return (
    <Box minH="100vh" pt={navPosition === "top" ? "64px" : 0}>
      <VStack align="stretch" spacing={4} p={4}>
        <HStack spacing={3}>
          <Button variant="ghost" size="sm" leftIcon={<ArrowLeft size={16} />} onClick={() => navigate("/builtin-tools")}>
            {t("common.back")}
          </Button>
          <Heading size="md" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>{t("sidebar.opsCenter")}</Heading>
          <Spinner size="sm" display={busy ? "block" : "none"} />
        </HStack>

        <Tabs variant="soft-rounded" colorScheme="purple">
          <TabList flexWrap="wrap" gap={2}>
            <Tab><HStack spacing={2}><ListChecks size={16} /><Text>{t("opsCenter.tabBrief")}</Text></HStack></Tab>
            <Tab><HStack spacing={2}><FileCheck2 size={16} /><Text>{t("opsCenter.tabEvidence")}</Text></HStack></Tab>
            <Tab><HStack spacing={2}><ShieldAlert size={16} /><Text>{t("opsCenter.tabBackup")}</Text></HStack></Tab>
            <Tab><HStack spacing={2}><Network size={16} /><Text>{t("opsCenter.tabGuard")}</Text></HStack></Tab>
            <Tab><HStack spacing={2}><Bot size={16} /><Text>{t("opsCenter.tabAi")}</Text></HStack></Tab>
            <Tab><HStack spacing={2}><Send size={16} /><Text>{t("opsCenter.tabPush")}</Text></HStack></Tab>
          </TabList>

          <TabPanels>
            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <VStack align="stretch" spacing={3}>
                    <Text color={subText} fontSize="sm">{t("opsCenter.briefHint")}</Text>
                    <HStack spacing={3}>
                      <Button size="sm" colorScheme="purple" onClick={genBrief} isLoading={busy}>{t("opsCenter.briefGenerate")}</Button>
                      <HStack><Text fontSize="sm">{t("opsCenter.briefAuto")}</Text>
                        <Switch isChecked={!!briefCfg?.autoEnabled} onChange={(e) => saveBriefCfg({ autoEnabled: e.target.checked })} /></HStack>
                      <HStack><Text fontSize="sm">{t("opsCenter.briefHour")}</Text>
                        <Input size="sm" w="4.375rem" value={briefCfg?.hour ?? 9}
                          onChange={(e) => setBriefCfg(briefCfg ? { ...briefCfg, hour: Number(e.target.value) || 0 } : null)}
                          onBlur={() => saveBriefCfg({})} /></HStack>
                    </HStack>
                    {brief ? (
                      <Box borderWidth="1px" borderColor={borderColor} borderRadius="md" p={3}>
                        <HStack justify="space-between">
                          <Text fontWeight="semibold">{brief.date} · {t("opsCenter.score")} {brief.score}</Text>
                          <Badge colorScheme={brief.score >= 80 ? "green" : brief.score >= 60 ? "orange" : "red"}>{brief.summary}</Badge>
                        </HStack>
                        <Table size="sm" variant="simple" mt={2}>
                          <Thead><Tr><Th>{t("opsCenter.item")}</Th><Th>{t("opsCenter.value")}</Th><Th>{t("opsCenter.advice")}</Th></Tr></Thead>
                          <Tbody>
                            {brief.items.map((it) => (
                              <Tr key={it.key}>
                                <Td>{it.label} <Badge colorScheme={levelColor(it.level)}>{levelText(it.level)}</Badge></Td>
                                <Td>{it.value}</Td>
                                <Td fontSize="sm" color={subText}>{it.advice}</Td>
                              </Tr>
                            ))}
                          </Tbody>
                        </Table>
                      </Box>
                    ) : <Text color={subText} fontSize="sm">{t("opsCenter.briefEmpty")}</Text>}
                    <Table size="sm" variant="simple">
                      <Thead><Tr><Th>{t("opsCenter.date")}</Th><Th>{t("opsCenter.score")}</Th><Th>{t("opsCenter.summary")}</Th></Tr></Thead>
                      <Tbody>
                        {briefHistory.map((b) => (
                          <Tr key={b.id}><Td>{b.date}</Td><Td>{b.score}</Td><Td fontSize="sm" color={subText}>{b.summary}</Td></Tr>
                        ))}
                      </Tbody>
                    </Table>
                  </VStack>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <VStack align="stretch" spacing={3}>
                    <Text color={subText} fontSize="sm">{t("opsCenter.evidenceHint")}</Text>
                    <HStack spacing={2}>
                      <Button size="sm" colorScheme="purple" onClick={buildEvidence} isLoading={busy}>{t("opsCenter.evidenceBuild")}</Button>
                      {report && <Button size="sm" variant="outline" onClick={() => exportEvidence(report.id)}>{t("opsCenter.export")}</Button>}
                    </HStack>
                    <Table size="sm" variant="simple">
                      <Thead><Tr><Th>{t("opsCenter.time")}</Th><Th>{t("opsCenter.events")}</Th><Th>{t("opsCenter.sections")}</Th><Th /></Tr></Thead>
                      <Tbody>
                        {reports.map((r) => (
                          <Tr key={r.id}>
                            <Td fontSize="sm">{fmt(r.builtAt)}</Td><Td>{r.events}</Td><Td>{r.sections}</Td>
                            <Td>
                              <Button size="xs" variant="ghost" onClick={() => openEvidence(r.id)}>{t("opsCenter.view")}</Button>
                              <Button size="xs" variant="ghost" onClick={() => exportEvidence(r.id)}>{t("opsCenter.export")}</Button>
                            </Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                    {report && (
                      <Box borderWidth="1px" borderColor={borderColor} borderRadius="md" p={3}>
                        <Text fontWeight="semibold">{t("opsCenter.sections")}</Text>
                        {report.sections.map((sec) => (
                          <Text key={sec.name} fontSize="sm" color={subText}>
                            {sec.name}{t("common.colon")}{sec.summary} · SHA256 {sec.hash.slice(0, 16)}
                          </Text>
                        ))}
                        <Text fontWeight="semibold" mt={3}>{t("opsCenter.timeline")}</Text>
                        {report.timeline.slice(0, 40).map((ev, i) => (
                          <Text key={i} fontSize="sm" color={subText}>{fmt(ev.t)} · {ev.kind} · {ev.title} · {ev.detail}</Text>
                        ))}
                        {report.notes.map((n, i) => (<Text key={"n" + i} fontSize="sm" color={subText}>{n}</Text>))}
                      </Box>
                    )}
                  </VStack>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <VStack align="stretch" spacing={3}>
                    <Text color={subText} fontSize="sm">{t("opsCenter.backupHint")}</Text>
                    <HStack spacing={3}>
                      <CustomSelect
                        width="min(9.375rem, 100%)"
                        value={backupCfg?.mode || "auto"}
                        onChange={(value) => saveBackupCfg({ mode: value })}
                        options={[
                          { value: "auto", label: t("opsCenter.modeAuto") },
                          { value: "full", label: t("opsCenter.modeFull") },
                          { value: "incremental", label: t("opsCenter.modeIncremental") },
                        ]}
                        aria-label={t("opsCenter.tabBackup")}
                      />
                      <HStack><Text fontSize="sm">{t("opsCenter.maxTotal")}</Text>
                        <Input size="sm" w="5.625rem" value={backupCfg?.maxTotalMb ?? 2048}
                          onChange={(e) => setBackupCfg(backupCfg ? { ...backupCfg, maxTotalMb: Number(e.target.value) || 0 } : null)}
                          onBlur={() => saveBackupCfg({})} /></HStack>
                      <Button size="sm" variant="outline" onClick={makePlan}>{t("opsCenter.makePlan")}</Button>
                      <Button size="sm" colorScheme="purple" onClick={() => runBackup()} isLoading={busy}>{t("opsCenter.runBackup")}</Button>
                    </HStack>
                    <Box borderWidth="1px" borderColor={borderColor} borderRadius="md" p={3}>
                      <Text fontWeight="semibold">{t("opsCenter.sources")}</Text>
                      {sources.map((s) => (
                        <Checkbox key={s.path} size="sm" isChecked={!!backupCfg?.sources.includes(s.path)}
                          isDisabled={!s.exists} onChange={(e) => toggleSource(s.path, e.target.checked)}>
                          {s.label} · {s.path} · {s.files} {t("opsCenter.files")} · {mb(s.bytes)}
                        </Checkbox>
                      ))}
                    </Box>
                    {plan && (
                      <Box borderWidth="1px" borderColor={borderColor} borderRadius="md" p={3}>
                        <Text fontWeight="semibold">{plan.kind === "full" ? t("opsCenter.modeFull") : t("opsCenter.modeIncremental")}</Text>
                        <Text fontSize="sm" color={subText}>{plan.reason}</Text>
                        <Text fontSize="sm" color={subText}>{plan.files} {t("opsCenter.files")} · {mb(plan.bytes)} · {t("opsCenter.changed")} {plan.changed}</Text>
                      </Box>
                    )}
                    <Table size="sm" variant="simple">
                      <Thead><Tr><Th>{t("opsCenter.time")}</Th><Th>{t("opsCenter.kind")}</Th><Th>{t("opsCenter.files")}</Th><Th>{t("opsCenter.size")}</Th><Th /></Tr></Thead>
                      <Tbody>
                        {backups.map((b) => (
                          <Tr key={b.id}>
                            <Td fontSize="sm">{fmt(b.at)}</Td><Td>{b.kind}</Td><Td>{b.files}</Td><Td>{mb(b.bytes)}</Td>
                            <Td>
                              <Button size="xs" variant="ghost" onClick={() => doRestore(b.id, true)}>{t("opsCenter.dryRun")}</Button>
                              <Button size="xs" variant="ghost" colorScheme="orange" onClick={() => requestRestore(b)}>{t("opsCenter.restore")}</Button>
                            </Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                    {restore && (
                      <Box borderWidth="1px" borderColor={borderColor} borderRadius="md" p={3}>
                        <Text fontWeight="semibold">{restore.dryRun ? t("opsCenter.dryRun") : t("opsCenter.restore")}</Text>
                        <Text fontSize="sm" color={subText}>{t("opsCenter.planned")} {restore.planned} · {t("opsCenter.restored")} {restore.restored}</Text>
                        {restore.skipped.slice(0, 10).map((s, i) => (<Text key={i} fontSize="sm" color={subText}>{t("opsCenter.skipped")} {s}</Text>))}
                      </Box>
                    )}
                  </VStack>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <VStack align="stretch" spacing={3}>
                    <Text color={subText} fontSize="sm">{t("opsCenter.guardHint")}</Text>
                    <HStack spacing={3}>
                      <Button size="sm" colorScheme="purple" onClick={refreshGuard} isLoading={busy}>{t("opsCenter.sample")}</Button>
                      <HStack><Text fontSize="sm">{t("opsCenter.watch")}</Text>
                        <Switch isChecked={!!guardCfg?.enabled} onChange={(e) => saveGuardCfg({ enabled: e.target.checked })} /></HStack>
                      <HStack><Text fontSize="sm">{t("opsCenter.threshold")}</Text>
                        <Input size="sm" w="min(6.25rem, 100%)" value={guardCfg?.thresholdKbps ?? 1024}
                          onChange={(e) => setGuardCfg(guardCfg ? { ...guardCfg, thresholdKbps: Number(e.target.value) || 0 } : null)}
                          onBlur={() => saveGuardCfg({})} /></HStack>
                      {snapshot && <Badge>{t("opsCenter.down")} {(snapshot.downKbps / 1024).toFixed(2)} MB/s · {t("opsCenter.up")} {(snapshot.upKbps / 1024).toFixed(2)} MB/s</Badge>}
                    </HStack>
                    <Table size="sm" variant="simple">
                      <Thead><Tr><Th>PID</Th><Th>{t("opsCenter.process")}</Th><Th>{t("opsCenter.conns")}</Th><Th>CPU</Th><Th>{t("opsCenter.score")}</Th><Th>{t("opsCenter.reason")}</Th><Th /></Tr></Thead>
                      <Tbody>
                        {(snapshot?.processes || []).slice(0, 25).map((p) => (
                          <Tr key={p.pid} bg={p.suspicious ? "red.50" : undefined}>
                            <Td>{p.pid}</Td>
                            <Td maxW="min(13.75rem, 100%)" overflow="hidden" title={p.path}>{p.name}</Td>
                            <Td>{p.connCount}</Td>
                            <Td>{p.cpu.toFixed(1)}%</Td>
                            <Td><Badge colorScheme={p.score >= 60 ? "red" : p.score >= 30 ? "orange" : "gray"}>{p.score}</Badge></Td>
                            <Td fontSize="sm" color={subText} maxW="min(16.25rem, 100%)" title={p.reason}>{p.reason}</Td>
                            <Td><Button size="xs" variant="ghost" colorScheme="red" isDisabled={!p.suspicious} onClick={() => setConfirmKill(p)}>{t("opsCenter.endProcess")}</Button></Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                    {(snapshot?.notes || []).map((n, i) => (<Text key={i} fontSize="sm" color={subText}>{n}</Text>))}
                  </VStack>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <VStack align="stretch" spacing={3}>
                    <Text color={subText} fontSize="sm">{t("opsCenter.aiHint")}</Text>
                    <HStack spacing={3}>
                      <HStack><Text fontSize="sm">{t("opsCenter.aiEnabled")}</Text>
                        <Switch isChecked={!!aiCfg?.enabled} onChange={(e) => saveAiCfg({ enabled: e.target.checked })} /></HStack>
                      <Input size="sm" w="min(16.25rem, 100%)" placeholder="https://api.openai.com/v1" value={aiCfg?.baseUrl || ""}
                        onChange={(e) => setAiCfg(aiCfg ? { ...aiCfg, baseUrl: e.target.value } : null)} onBlur={() => saveAiCfg({})} />
                      <Input size="sm" w="min(11.25rem, 100%)" placeholder={t("common.modelNamePlaceholder")} value={aiCfg?.model || ""}
                        onChange={(e) => setAiCfg(aiCfg ? { ...aiCfg, model: e.target.value } : null)} onBlur={() => saveAiCfg({})} />
                    </HStack>
                    <Text fontSize="sm" color={subText}>{t("opsCenter.aiKeyHint")}</Text>
                    <HStack spacing={2} flexWrap="wrap">
                      <Button size="sm" onClick={() => runAi("logs")} isLoading={busy}>{t("opsCenter.aiLogs")}</Button>
                      <Button size="sm" onClick={() => runAi("perf")} isLoading={busy}>{t("opsCenter.aiPerf")}</Button>
                      <Button size="sm" onClick={() => runAi("score")} isLoading={busy}>{t("opsCenter.aiScore")}</Button>
                    </HStack>
                    <HStack spacing={2}>
                      <Input size="sm" placeholder={t("opsCenter.codePath")} value={codePath} onChange={(e) => setCodePath(e.target.value)} />
                      <Button size="sm" onClick={() => runAi("code")} isLoading={busy}>{t("opsCenter.aiCode")}</Button>
                    </HStack>
                    {aiResult && (
                      <Box borderWidth="1px" borderColor={borderColor} borderRadius="md" p={3}>
                        <HStack><Text fontWeight="semibold">{aiResult.title}</Text>
                          <Badge colorScheme={aiResult.source === "ai" ? "purple" : "gray"}>{sourceText(aiResult.source)}</Badge></HStack>
                        <Text fontSize="sm">{aiResult.summary}</Text>
                        {aiResult.findings.map((f, i) => (
                          <Text key={i} fontSize="sm" color={subText}>
                            <Badge colorScheme={levelColor(f.level)} mr={2}>{levelText(f.level)}</Badge>{f.title} · {f.detail} {f.evidence}
                          </Text>
                        ))}
                        {aiResult.notes.map((n, i) => (<Text key={"n" + i} fontSize="sm" color={subText}>{n}</Text>))}
                      </Box>
                    )}
                    {scores.length > 0 && (
                      <Table size="sm" variant="simple">
                        <Thead><Tr><Th>PID</Th><Th>{t("opsCenter.process")}</Th><Th>{t("opsCenter.score")}</Th><Th>{t("opsCenter.reason")}</Th></Tr></Thead>
                        <Tbody>
                          {scores.slice(0, 20).map((s) => (
                            <Tr key={s.pid}>
                              <Td>{s.pid}</Td><Td maxW="min(13.75rem, 100%)">{s.name}</Td>
                              <Td><Badge colorScheme={s.score >= 60 ? "red" : s.score >= 30 ? "orange" : "gray"}>{s.score}</Badge></Td>
                              <Td fontSize="sm" color={subText}>{s.reasons.join(t("common.semicolon"))}</Td>
                            </Tr>
                          ))}
                        </Tbody>
                      </Table>
                    )}
                  </VStack>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            <TabPanel px={0}>
              <VStack align="stretch" spacing={4}>
                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <VStack align="stretch" spacing={3}>
                    <Text color={subText} fontSize="sm">{t("opsCenter.pushHint")}</Text>
                    <HStack spacing={3}>
                      <HStack><Text fontSize="sm">{t("opsCenter.aiEnabled")}</Text>
                        <Switch isChecked={!!pushCfg?.enabled} onChange={(e) => savePushCfg({ enabled: e.target.checked })} /></HStack>
                      <CustomSelect
                        width="min(9.375rem, 100%)"
                        value={pushCfg?.kind || "telegram"}
                        onChange={(value) => savePushCfg({ kind: value })}
                        options={[
                          { value: "telegram", label: "Telegram" },
                          { value: "webhook", label: "Webhook" },
                        ]}
                        aria-label={t("opsCenter.pushChannel")}
                      />
                      <Input size="sm" w="min(12.5rem, 100%)" placeholder="chat id" value={pushCfg?.chatId || ""}
                        onChange={(e) => setPushCfg(pushCfg ? { ...pushCfg, chatId: e.target.value } : null)} onBlur={() => savePushCfg({})} />
                      <Input size="sm" w="min(16.25rem, 100%)" placeholder={t("opsCenter.webhookPlaceholder")} value={pushCfg?.webhookUrl || ""}
                        onChange={(e) => setPushCfg(pushCfg ? { ...pushCfg, webhookUrl: e.target.value } : null)} onBlur={() => savePushCfg({})} />
                    </HStack>
                    <HStack spacing={3}>
                      <Input size="sm" w="min(20rem, 100%)" placeholder={t("opsCenter.tokenFile")} value={pushCfg?.tokenFile || ""}
                        onChange={(e) => setPushCfg(pushCfg ? { ...pushCfg, tokenFile: e.target.value } : null)} onBlur={() => savePushCfg({})} />
                      <HStack><Text fontSize="sm">{t("opsCenter.bootPush")}</Text>
                        <Switch isChecked={!!pushCfg?.bootSummary} onChange={(e) => savePushCfg({ bootSummary: e.target.checked })} /></HStack>
                    </HStack>
                    <HStack spacing={2}>
                      <Button size="sm" onClick={() => doPush("test")} isLoading={busy}>{t("opsCenter.pushTest")}</Button>
                      <Button size="sm" onClick={() => doPush("boot")} isLoading={busy}>{t("opsCenter.pushBoot")}</Button>
                      <Input size="sm" w="min(17.5rem, 100%)" placeholder={t("opsCenter.pushText")} value={pushText} onChange={(e) => setPushText(e.target.value)} />
                      <Button size="sm" onClick={() => doPush("text")} isLoading={busy}>{t("opsCenter.pushSend")}</Button>
                    </HStack>
                    {pushStatus && (
                      <Text fontSize="sm" color={subText}>
                        {pushStatus.configured ? t("opsCenter.configured") : t("opsCenter.notConfigured")} · {t("opsCenter.lastPush")} {fmt(pushStatus.lastAt)} · {pushStatus.lastOk ? "OK" : "--"} · {pushStatus.note}
                      </Text>
                    )}
                  </VStack>
                </LiquidGlassCard>
                <LiquidGlassCard p={4} bg={cardBg} borderColor={borderColor}>
                  <VStack align="stretch" spacing={3}>
                    <HStack spacing={3} align="center">
                      <Text fontWeight="600">{t("opsCenter.remoteTitle")}</Text>
                      <Badge colorScheme={remote?.enabled ? "green" : "gray"}>
                        {remote?.enabled ? t("opsCenter.remoteOn") : t("opsCenter.remoteOff")}
                      </Badge>
                      <Spacer />
                      <Button size="sm" variant="ghost" onClick={loadRemote}>{t("common.refresh")}</Button>
                    </HStack>
                    <Text fontSize="sm" color={subText}>{t("opsCenter.remoteHint")}</Text>
                    {remote !== null && (
                      <Text fontSize="xs" color={subText}>
                        {t("opsCenter.remoteAllowed")}: {remote.allowed.join(" / ")}
                      </Text>
                    )}
                    <HStack spacing={2} flexWrap="wrap">
                      {remote !== null && remote.allowed.map((a: string) => (
                        <Button key={a} size="sm" variant="outline" onClick={() => runRemote(a)} isDisabled={busy || !remote?.enabled}>
                          {a}
                        </Button>
                      ))}
                    </HStack>
                    {remoteLog.length > 0 && (
                      <VStack align="stretch" spacing={1} fontSize="xs">
                        {remoteLog.map((r: RemoteResult) => (
                          <Text key={r.updateId} color={r.accepted ? subText : "orange.400"}>
                            {fmt(r.at)} {r.cmd} {r.output}
                          </Text>
                        ))}
                      </VStack>
                    )}
                  </VStack>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>
          </TabPanels>
        </Tabs>
      </VStack>

      <Modal isOpen={!!confirmKill} onClose={() => setConfirmKill(null)} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>{t("opsCenter.endProcess")}</ModalHeader>
          <ModalBody>
            <Text>{confirmKill?.name}{t("opsCenter.pidPrefix")} {confirmKill?.pid}{t("common.parenClose")}</Text>
            <Text fontSize="sm" color={subText} mt={2}>{t("opsCenter.endConfirm")}</Text>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="ghost" mr={3} onClick={() => setConfirmKill(null)}>{t("common.cancel")}</Button>
            <Button size="sm" colorScheme="red" onClick={() => confirmKill && killProcess(confirmKill)}>{t("common.confirm")}</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <AlertDialog
        isOpen={!!confirmRestore}
        onClose={() => { if (!busy) setConfirmRestore(null); }}
        leastDestructiveRef={cancelRestoreRef}
        isCentered
      >
        <AlertDialogOverlay />
        <AlertDialogContent>
          <AlertDialogHeader>{t("opsCenter.restore")}</AlertDialogHeader>
          <AlertDialogBody>
            <VStack align="start" spacing={2}>
              <Text fontSize="sm" color={subText}>
                {fmt(confirmRestore?.meta.at)} · {confirmRestore?.meta.kind}
              </Text>
              <Text fontSize="sm">
                {t("opsCenter.planned")} {confirmRestore?.plan?.planned ?? 0} · {t("opsCenter.restored")} {confirmRestore?.plan?.restored ?? 0} · {t("opsCenter.skipped")} {confirmRestore?.plan?.skipped.length ?? 0}
              </Text>
              <Text fontSize="xs" color="red.400" fontWeight="500">
                {t("opsCenter.restoreWarn")}
              </Text>
            </VStack>
          </AlertDialogBody>
          <AlertDialogFooter>
            <Button ref={cancelRestoreRef} size="sm" variant="ghost" mr={3} onClick={() => setConfirmRestore(null)}>{t("common.cancel")}</Button>
            <Button size="sm" colorScheme="orange" onClick={() => confirmRestoreBackup()} isLoading={busy}>{t("common.confirm")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Box>
  );
}
