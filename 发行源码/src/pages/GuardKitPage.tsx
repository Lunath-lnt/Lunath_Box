/**
 * 挂机与守护：定时自动清理、温度守卫、局末倒计时、游戏环境预设档、磁盘空间、文本小工具、体检报告导出。
 *
 * 清理走的是「存储清理」里已有的那套，只是按你定的节奏自动跑；温度守卫只提醒、最多把后台进程
 * 优先级降一档；倒计时到点的动作都能在最后几秒用系统自己的撤销逻辑改不了，所以做成"确认再启动"。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, Input, Switch, Slider, Textarea, SliderTrack, SliderFilledTrack, SliderThumb, Table, Tbody, Td, Th, Thead, Tr, Tabs, Tab, TabList, TabPanel, TabPanels, useColorModeValue, useToast, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, ModalOverlay } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Clock, Copy, Download, Eraser, Flame, HardDrive, Sliders, Thermometer, Type } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface AutocleanOption {
  id: string;
  name: string;
  description: string;
  size_bytes: number;
  picked: boolean;
  requires_admin: boolean;
}

interface CleanLog {
  at: number;
  freed_bytes: number;
  items: number;
  note: string;
}

interface AutocleanView {
  config: { enabled: boolean; every_days: number; startup_delay_secs: number; item_ids: string[]; also_shader_cache: boolean; min_free_mb: number };
  options: AutocleanOption[];
  logs: CleanLog[];
  last_run: number;
  note: string;
}

interface TempEvent {
  at: number;
  who: string;
  value: number;
  limit: number;
  action: string;
}

interface TempView {
  config: { enabled: boolean; cpu_limit: number; gpu_limit: number; cooldown_secs: number; auto_low_priority: boolean };
  running: boolean;
  events: TempEvent[];
  sensor_ready: boolean;
  note: string;
}

interface TimerState {
  running: boolean;
  ends_at: number;
  action: string;
}

interface EnvItem {
  id: string;
  name: string;
  applied: boolean;
}

interface EnvView {
  items: EnvItem[];
  applied_count: number;
  note: string;
}

interface DiskRow {
  mount: string;
  total: number;
  free: number;
  used_pct: number;
}

function human(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function clock(ms: number): string {
  if (!ms) return "-";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function GuardKitPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();

  const sub = useColorModeValue("gray.500", "#888888");
  const label = useColorModeValue("gray.700", "#cccccc");
  const main = useColorModeValue("#000000", "#ffffff");
  const border = useColorModeValue("gray.200", "whiteAlpha.200");

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const [busy, setBusy] = useState(false);

  // 定时清理
  const [clean, setClean] = useState<AutocleanView | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [everyDays, setEveryDays] = useState(3);
  const [minMb, setMinMb] = useState(100);
  const [alsoShader, setAlsoShader] = useState(false);
  const [cleanOn, setCleanOn] = useState(false);

  // 温度守卫
  const [temp, setTemp] = useState<TempView | null>(null);
  const [cpuLimit, setCpuLimit] = useState(88);
  const [gpuLimit, setGpuLimit] = useState(83);
  const [cooldown, setCooldown] = useState(180);
  const [autoLower, setAutoLower] = useState(false);
  const [tempOn, setTempOn] = useState(false);

  // 倒计时
  const [timer, setTimer] = useState<TimerState | null>(null);
  const [confirmTimer, setConfirmTimer] = useState(false);
  const [minutes, setMinutes] = useState(45);
  const [action, setAction] = useState("notify");
  const [remain, setRemain] = useState(0);
  const tickRef = useRef<number | null>(null);

  // 环境档
  const [env, setEnv] = useState<EnvView | null>(null);

  // 磁盘
  const [disks, setDisks] = useState<DiskRow[]>([]);

  // 文本工具
  const [textIn, setTextIn] = useState("");
  const [textOut, setTextOut] = useState("");

  const loadClean = useCallback(async () => {
    try {
      const v = await invoke<AutocleanView>("autoclean_view");
      setClean(v);
      setPicked(v.config.item_ids);
      setEveryDays(v.config.every_days);
      setMinMb(v.config.min_free_mb);
      setAlsoShader(v.config.also_shader_cache);
      setCleanOn(v.config.enabled);
    } catch (err) {
      toast({ title: t("guard.cleanFail"), description: String(err), status: "warning", duration: 4000, isClosable: true });
    }
  }, [toast, t]);

  const loadTemp = useCallback(async () => {
    try {
      const v = await invoke<TempView>("temp_view");
      setTemp(v);
      setCpuLimit(v.config.cpu_limit);
      setGpuLimit(v.config.gpu_limit);
      setCooldown(v.config.cooldown_secs);
      setAutoLower(v.config.auto_low_priority);
      setTempOn(v.config.enabled);
    } catch (err) {
      toast({ title: t("guard.tempFail"), description: String(err), status: "warning", duration: 4000, isClosable: true });
    }
  }, [toast, t]);

  const loadEnv = useCallback(async () => {
    try {
      setEnv(await invoke<EnvView>("env_view"));
    } catch {
      /* 环境档读不到就不显示 */
    }
  }, []);

  const loadDisks = useCallback(async () => {
    try {
      setDisks(await invoke<DiskRow[]>("disk_space_rows"));
    } catch {
      /* 忽略 */
    }
  }, []);

  const loadTimer = useCallback(async () => {
    try {
      setTimer(await invoke<TimerState>("gametimer_state"));
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    loadClean();
    loadTemp();
    loadEnv();
    loadDisks();
    loadTimer();
  }, [loadClean, loadTemp, loadEnv, loadDisks, loadTimer]);

  // 温度提醒由后端广播
  useEffect(() => {
    const un = listen<TempEvent>("tempguard:alert", (e) => {
      toast({
        title: t("guard.tempAlert", { who: e.payload.who, v: e.payload.value.toFixed(0), limit: e.payload.limit }),
        description: e.payload.action,
        status: "warning",
        duration: 8000,
        isClosable: true,
      });
      loadTemp();
    });
    return () => {
      un.then((f) => f()).catch(() => {});
    };
  }, [toast, t, loadTemp]);

  // 倒计时剩余秒数本地推算
  useEffect(() => {
    if (tickRef.current !== null) window.clearInterval(tickRef.current);
    if (timer?.running && timer.ends_at > 0) {
      tickRef.current = window.setInterval(() => {
        const left = Math.max(0, Math.round((timer.ends_at - Date.now()) / 1000));
        setRemain(left);
        if (left === 0) loadTimer();
      }, 1000);
    } else {
      setRemain(0);
    }
    return () => {
      if (tickRef.current !== null) window.clearInterval(tickRef.current);
    };
  }, [timer, loadTimer]);

  const wrap = useCallback(
    async (fn: () => Promise<void>): Promise<boolean> => {
      setBusy(true);
      try {
        await fn();
        return true;
      } catch (err) {
        toast({ title: t("guard.failed"), description: typeof err === "string" ? err : String(err), status: "error", duration: 6000, isClosable: true });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [toast, t]
  );

  const saveClean = useCallback(() => {
    void wrap(async () => {
      await invoke("autoclean_set", {
        input: {
          enabled: cleanOn,
          every_days: everyDays,
          startup_delay_secs: clean?.config.startup_delay_secs ?? 120,
          item_ids: picked,
          also_shader_cache: alsoShader,
          min_free_mb: minMb,
        },
      });
      toast({ title: t("guard.saved"), status: "success", duration: 2000, isClosable: true });
      loadClean();
    });
  }, [wrap, cleanOn, everyDays, clean, picked, alsoShader, minMb, toast, t, loadClean]);

  const saveTemp = useCallback(
    (override?: { enabled?: boolean; cooldownSecs?: number; autoLower?: boolean }): Promise<boolean> => {
      const nextEnabled = override?.enabled ?? tempOn;
      const nextCooldown = override?.cooldownSecs ?? cooldown;
      const nextAutoLower = override?.autoLower ?? autoLower;
      return wrap(async () => {
        await invoke("temp_set", { cfg: { enabled: nextEnabled, cpu_limit: cpuLimit, gpu_limit: gpuLimit, cooldown_secs: nextCooldown, auto_low_priority: nextAutoLower } });
        await loadTemp();
      });
    },
    [wrap, tempOn, cpuLimit, gpuLimit, cooldown, autoLower, loadTemp]
  );

  const startTimer = useCallback(() => {
    void wrap(async () => {
      const st = await invoke<TimerState>("gametimer_start", { minutes, action });
      setTimer(st);
      toast({ title: t("guard.timerStarted", { n: minutes }), status: "success", duration: 3000, isClosable: true });
    });
  }, [wrap, minutes, action, toast, t]);

  const requestTimer = useCallback(() => {
    if (action === "shutdown" || action === "restart") {
      setConfirmTimer(true);
      return;
    }
    startTimer();
  }, [action, startTimer]);

  const runText = useCallback(
    (op: string) => {
      void wrap(async () => setTextOut(await invoke<string>("text_tool", { op, text: textIn })));
    },
    [wrap, textIn]
  );

  const copy = useCallback(
    (s: string) => {
      navigator.clipboard.writeText(s).then(
        () => toast({ title: t("guard.copied"), status: "success", duration: 1400, isClosable: true }),
        () => toast({ title: s.slice(0, 200), status: "info", duration: 5000, isClosable: true })
      );
    },
    [toast, t]
  );

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack spacing={3}>
          <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate("/builtin-tools")} />
          <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
            {t("guard.title")}
          </Heading>
        </HStack>
        <Text fontSize="sm" color={sub} px={1}>
          {t("guard.desc")}
        </Text>

        <Tabs variant="soft-rounded" colorScheme="blue" size="sm" isLazy>
          <TabList flexWrap="wrap">
            <Tab>{t("guard.tabClean")}</Tab>
            <Tab>{t("guard.tabTemp")}</Tab>
            <Tab>{t("guard.tabTimer")}</Tab>
            <Tab>{t("guard.tabEnv")}</Tab>
            <Tab>{t("guard.tabDisk")}</Tab>
            <Tab>{t("guard.tabText")}</Tab>
          </TabList>

          <TabPanels>
            {/* ---------- 定时清理 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={3}>
                    <HStack justify="space-between" flexWrap="wrap">
                      <Text fontSize="sm" fontWeight="bold" color={main}>
                        {t("guard.cleanSwitch")}
                      </Text>
                      <Switch size="sm" isChecked={cleanOn} onChange={(e) => setCleanOn(e.target.checked)} colorScheme="blue" />
                    </HStack>
                    <HStack spacing={3} wrap="wrap">
                      <Box minW="min(9.375rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("guard.cleanEvery")}
                        </Text>
                        <CustomSelect
                          value={String(everyDays)}
                          onChange={(value) => setEveryDays(Number(value))}
                          options={[1, 2, 3, 7, 14].map((d) => ({ value: String(d), label: t("guard.days", { n: d }) }))}
                          aria-label={t("guard.cleanEvery")}
                        />
                      </Box>
                      <Box minW="min(9.375rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("guard.cleanMin")}
                        </Text>
                        <CustomSelect
                          value={String(minMb)}
                          onChange={(value) => setMinMb(Number(value))}
                          options={[0, 100, 500, 1024, 5120].map((m) => ({ value: String(m), label: m === 0 ? t("guard.cleanMinOff") : `${m} MB` }))}
                          aria-label={t("guard.cleanMin")}
                        />
                      </Box>
                      <HStack spacing={2}>
                        <Text fontSize="0.625rem" color={sub}>
                          {t("guard.cleanShader")}
                        </Text>
                        <Switch size="sm" isChecked={alsoShader} onChange={(e) => setAlsoShader(e.target.checked)} colorScheme="orange" />
                      </HStack>
                    </HStack>
                    <HStack spacing={2}>
                      <Button size="sm" colorScheme="blue" isLoading={busy} onClick={saveClean}>
                        {t("guard.save")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        isLoading={busy}
                        onClick={() =>
                          void wrap(async () => {
                            const log = await invoke<CleanLog>("autoclean_run_now");
                            toast({ title: t("guard.cleanRan", { n: human(log.freed_bytes) }), description: log.note, status: "success", duration: 5000, isClosable: true });
                            loadClean();
                          })
                        }
                      >
                        {t("guard.cleanNow")}
                      </Button>
                      <Text fontSize="0.625rem" color={sub}>
                        {t("guard.cleanLast", { n: clean ? clock(clean.last_run) : "-" })}
                      </Text>
                    </HStack>
                  </VStack>
                </LiquidGlassCard>

                <Box maxH="min(18.75rem, 60vh)" overflowY="auto" border="1px solid" borderColor={border} borderRadius="lg">
                  <Table size="sm">
                    <Thead>
                      <Tr>
                        <Th w="2.5rem" />
                        <Th>{t("guard.cleanColName")}</Th>
                        <Th isNumeric>{t("guard.cleanColSize")}</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {(clean?.options ?? []).map((o) => (
                        <Tr key={o.id}>
                          <Td>
                            <Switch
                              size="sm"
                              isChecked={picked.includes(o.id)}
                              onChange={(e) => setPicked((prev) => (e.target.checked ? [...prev, o.id] : prev.filter((x) => x !== o.id)))}
                              colorScheme="blue"
                            />
                          </Td>
                          <Td>
                            <Text fontSize="xs" color={main}>
                              {o.name}
                              {o.requires_admin && <Badge ml={2} fontSize="0.5625rem" colorScheme="purple">{t("guard.needAdmin")}</Badge>}
                            </Text>
                            <Text fontSize="0.625rem" color={sub}>
                              {o.description}
                            </Text>
                          </Td>
                          <Td isNumeric fontSize="xs" color={label}>
                            {o.size_bytes ? human(o.size_bytes) : "-"}
                          </Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                </Box>

                {(clean?.logs ?? []).length > 0 && (
                  <VStack align="stretch" spacing={1}>
                    <Text fontSize="xs" fontWeight="bold" color={main}>
                      {t("guard.cleanLogs")}
                    </Text>
                    {clean!.logs.map((l, i) => (
                      <Text key={`${l.at}-${i}`} fontSize="0.625rem" color={label}>
                        {clock(l.at)} · {human(l.freed_bytes)} · {l.note}
                      </Text>
                    ))}
                  </VStack>
                )}
                <Text fontSize="0.625rem" color={sub}>
                  {clean?.note ?? ""}
                </Text>
              </VStack>
            </TabPanel>

            {/* ---------- 温度守卫 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={3}>
                    <HStack justify="space-between" flexWrap="wrap">
                      <HStack spacing={2}>
                        <Flame size={16} color={activeColor} />
                        <Text fontSize="sm" fontWeight="bold" color={main}>
                          {t("guard.tempTitle")}
                        </Text>
                      </HStack>
                      <HStack spacing={3}>
                        <Badge colorScheme={temp?.running ? "green" : "gray"}>{temp?.running ? t("guard.running") : t("guard.idle")}</Badge>
                        <Switch size="sm" isChecked={tempOn} onChange={(e) => { const next = e.target.checked; setTempOn(next); void saveTemp({ enabled: next }).then((ok) => { if (!ok) setTempOn(!next); }); }} colorScheme="red" />
                      </HStack>
                    </HStack>
                    <VStack align="stretch" spacing={2}>
                      <Box>
                        <HStack justify="space-between">
                          <Text fontSize="xs" color={label}>
                            {t("guard.tempCpu")}
                          </Text>
                          <Text fontSize="xs" fontWeight="bold" color={activeColor}>
                            {cpuLimit} ℃
                          </Text>
                        </HStack>
                        <Slider min={60} max={110} step={1} value={cpuLimit} onChange={(v) => setCpuLimit(v)} onChangeEnd={() => { void saveTemp(); }}>
                          <SliderTrack bg={border}>
                            <SliderFilledTrack bg={activeColor} />
                          </SliderTrack>
                          <SliderThumb boxSize={4} />
                        </Slider>
                      </Box>
                      <Box>
                        <HStack justify="space-between">
                          <Text fontSize="xs" color={label}>
                            {t("guard.tempGpu")}
                          </Text>
                          <Text fontSize="xs" fontWeight="bold" color={activeColor}>
                            {gpuLimit} ℃
                          </Text>
                        </HStack>
                        <Slider min={55} max={105} step={1} value={gpuLimit} onChange={(v) => setGpuLimit(v)} onChangeEnd={() => { void saveTemp(); }}>
                          <SliderTrack bg={border}>
                            <SliderFilledTrack bg={activeColor} />
                          </SliderTrack>
                          <SliderThumb boxSize={4} />
                        </Slider>
                      </Box>
                      <HStack justify="space-between" flexWrap="wrap">
                        <Text fontSize="xs" color={label}>
                          {t("guard.tempCooldown")}
                        </Text>
                        <CustomSelect
                          width="min(8.125rem, 100%)"
                          value={String(cooldown)}
                          onChange={(value) => { const prev = cooldown; const next = Number(value); setCooldown(next); void saveTemp({ cooldownSecs: next }).then((ok) => { if (!ok) setCooldown(prev); }); }}
                          options={[60, 180, 600, 1800].map((s) => ({ value: String(s), label: s < 600 ? t("guard.cooldownMinutes", { n: s / 60 }) : t("guard.cooldownMinutes", { n: s / 60 }) }))}
                          aria-label={t("guard.tempCooldown")}
                        />
                      </HStack>
                      <HStack justify="space-between">
                        <VStack align="start" spacing={0}>
                          <Text fontSize="xs" color={label}>
                            {t("guard.tempAuto")}
                          </Text>
                          <Text fontSize="0.625rem" color={sub}>
                            {t("guard.tempAutoDesc")}
                          </Text>
                        </VStack>
                        <Switch size="sm" isChecked={autoLower} onChange={(e) => { const prev = autoLower; const next = e.target.checked; setAutoLower(next); void saveTemp({ autoLower: next }).then((ok) => { if (!ok) setAutoLower(prev); }); }} colorScheme="orange" />
                      </HStack>
                    </VStack>
                    <Text fontSize="0.625rem" color={sub}>
                      {temp?.note ?? ""}
                    </Text>
                  </VStack>
                </LiquidGlassCard>

                <VStack align="stretch" spacing={1}>
                  <HStack justify="space-between">
                    <Text fontSize="xs" fontWeight="bold" color={main}>
                      {t("guard.tempEvents")}
                    </Text>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        void wrap(async () => {
                          await invoke("temp_clear_events");
                          loadTemp();
                        })
                      }
                    >
                      {t("guard.clear")}
                    </Button>
                  </HStack>
                  {(temp?.events ?? []).length === 0 && (
                    <Text fontSize="xs" color={sub}>
                      {t("guard.noEvents")}
                    </Text>
                  )}
                  {(temp?.events ?? []).map((e, i) => (
                    <HStack key={`${e.at}-${i}`} spacing={2}>
                      <Text fontSize="0.625rem" color={sub} minW="110px">
                        {clock(e.at)}
                      </Text>
                      <Badge colorScheme="red" fontSize="0.5625rem">
                        {e.who} {e.value.toFixed(0)}℃ / {e.limit}℃
                      </Badge>
                      <Text fontSize="0.625rem" color={label} flex={1}>
                        {e.action}
                      </Text>
                    </HStack>
                  ))}
                </VStack>
              </VStack>
            </TabPanel>

            {/* ---------- 局末倒计时 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={3}>
                    <Text fontSize="sm" fontWeight="bold" color={main}>
                      {t("guard.timerTitle")}
                    </Text>
                    <Text fontSize="xs" color={sub}>
                      {t("guard.timerDesc")}
                    </Text>
                    <HStack spacing={3} wrap="wrap">
                      <Box minW="min(7.5rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("guard.timerMinutes")}
                        </Text>
                        <Input size="sm" type="number" min={1} max={720} value={minutes} onChange={(e) => setMinutes(Number(e.target.value) || 1)} />
                      </Box>
                      <Box minW="min(9.375rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("guard.timerAction")}
                        </Text>
                        <CustomSelect
                          value={action}
                          onChange={setAction}
                          options={[
                            { value: "notify", label: t("guard.actNotify") },
                            { value: "sleep", label: t("guard.actSleep") },
                            { value: "shutdown", label: t("guard.actShutdown") },
                            { value: "restart", label: t("guard.actRestart") },
                          ]}
                          aria-label={t("guard.timerAction")}
                        />
                      </Box>
                      {(action === "shutdown" || action === "restart") && (
                        <Text fontSize="0.625rem" color="#E53E3E" maxW="220px">
                          {t("guard.timerDanger")}
                        </Text>
                      )}
                    </HStack>
                    <HStack spacing={2} wrap="wrap">
                      <Button size="sm" colorScheme="blue" isLoading={busy} onClick={requestTimer}>
                        {t("guard.timerStart")}
                      </Button>
                      {timer?.running && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            void wrap(async () => {
                              setTimer(await invoke<TimerState>("gametimer_cancel"));
                            })
                          }
                        >
                          {t("guard.timerCancel")}
                        </Button>
                      )}
                      {timer?.running && (
                        <Text fontSize="sm" fontWeight="bold" color={activeColor}>
                          {Math.floor(remain / 60)}:{String(remain % 60).padStart(2, "0")}
                        </Text>
                      )}
                    </HStack>
                  </VStack>
                </LiquidGlassCard>
              </VStack>
            </TabPanel>

            {/* ---------- 环境档 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <Text fontSize="xs" color={sub}>
                  {env?.note ?? ""}
                </Text>
                <HStack spacing={2} wrap="wrap">
                  <Button
                    size="sm"
                    colorScheme="blue"
                    isLoading={busy}
                    onClick={() =>
                      void wrap(async () => {
                        const msg = await invoke<string>("env_apply", { on: true });
                        toast({ title: msg, status: "success", duration: 4000, isClosable: true });
                        loadEnv();
                      })
                    }
                  >
                    {t("guard.envRaid")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    isLoading={busy}
                    onClick={() =>
                      void wrap(async () => {
                        const msg = await invoke<string>("env_apply", { on: false });
                        toast({ title: msg, status: "success", duration: 4000, isClosable: true });
                        loadEnv();
                      })
                    }
                  >
                    {t("guard.envDaily")}
                  </Button>
                  <Text fontSize="0.625rem" color={sub}>
                    {t("guard.envApplied", { n: env?.applied_count ?? 0 })}
                  </Text>
                </HStack>
                <Box maxH="min(18.75rem, 60vh)" overflowY="auto">
                  {(env?.items ?? []).map((it) => (
                    <HStack key={it.id} justify="space-between" px={2} py={1} borderBottom="1px solid" borderColor={border}>
                      <Text fontSize="xs" color={label}>
                        {it.name}
                      </Text>
                      <Badge fontSize="0.5625rem" colorScheme={it.applied ? "green" : "gray"}>
                        {it.applied ? t("guard.envOn") : t("guard.envOff")}
                      </Badge>
                    </HStack>
                  ))}
                </Box>
              </VStack>
            </TabPanel>

            {/* ---------- 磁盘空间 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={2}>
                <Text fontSize="xs" color={sub}>
                  {t("guard.diskDesc")}
                </Text>
                {disks.map((d) => (
                  <HStack key={d.mount} justify="space-between" px={2} py={2} borderBottom="1px solid" borderColor={border} wrap="wrap">
                    <Text fontSize="sm" color={main}>
                      {d.mount}
                    </Text>
                    <Box flex={1} minW="min(10rem, 100%)">
                      <Box h="0.375rem" borderRadius="3px" bg={border} position="relative" overflow="hidden">
                        <Box position="absolute" left={0} top={0} h="full" w={`${d.used_pct}%`} bg={d.used_pct > 90 ? "#E53E3E" : activeColor} />
                      </Box>
                    </Box>
                    <Text fontSize="xs" color={label}>
                      {t("guard.diskFree", { free: human(d.free), total: human(d.total) })}
                    </Text>
                    <Badge fontSize="0.5625rem" colorScheme={d.used_pct > 92 ? "red" : d.used_pct > 80 ? "orange" : "green"}>
                      {d.used_pct}%
                    </Badge>
                  </HStack>
                ))}
              </VStack>
            </TabPanel>

            {/* ---------- 文本工具 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <Text fontSize="xs" color={sub}>
                  {t("guard.textDesc")}
                </Text>
                <Textarea size="sm" placeholder={t("guard.textPlaceholder")} value={textIn} onChange={(e) => setTextIn(e.target.value)} />
                <HStack spacing={2} flexWrap="wrap">
                  {[
                    ["to_slash", t("guard.textSlash")],
                    ["to_backslash", t("guard.textBackslash")],
                    ["quote_lines", t("guard.textQuote")],
                    ["quote_csv", t("guard.textCsv")],
                    ["dedup_sort", t("guard.textDedup")],
                    ["basename", t("guard.textBase")],
                    ["dirname", t("guard.textDir")],
                    ["upper", t("guard.textUpper")],
                    ["lower", t("guard.textLower")],
                  ].map(([op, label2]) => (
                    <Button key={op} size="xs" variant="outline" onClick={() => runText(op)}>
                      {label2}
                    </Button>
                  ))}
                </HStack>
                {textOut && (
                  <VStack align="stretch" spacing={1}>
                    <HStack justify="space-between">
                      <Text fontSize="xs" color={main}>
                        {t("guard.textResult")}
                      </Text>
                      <IconButton aria-label="copy" icon={<Copy size={12} />} size="xs" variant="ghost" onClick={() => copy(textOut)} />
                    </HStack>
                    <Box p={2} borderRadius="lg" border="1px solid" borderColor={border} maxH="min(11.25rem, 40vh)" overflowY="auto">
                      <Text fontSize="0.625rem" color={label} whiteSpace="pre-wrap" wordBreak="break-all">
                        {textOut}
                      </Text>
                    </Box>
                  </VStack>
                )}
              </VStack>
            </TabPanel>
          </TabPanels>
        </Tabs>

        <LiquidGlassCard p={4}>
          <HStack justify="space-between" flexWrap="wrap">
            <VStack align="start" spacing={0}>
              <Text fontSize="sm" fontWeight="bold" color={main}>
                {t("guard.reportTitle")}
              </Text>
              <Text fontSize="0.625rem" color={sub}>
                {t("guard.reportDesc")}
              </Text>
            </VStack>
            <HStack spacing={2}>
              <Button
                size="xs"
                colorScheme="blue"
                leftIcon={<Download size={12} />}
                isLoading={busy}
                onClick={() =>
                  void wrap(async () => {
                    const rep = await invoke<string>("export_syscheck_report");
                    setTextOut(rep);
                    copy(rep);
                  })
                }
              >
                {t("guard.reportMake")}
              </Button>
            </HStack>
          </HStack>
        </LiquidGlassCard>
      </VStack>

      <Modal isOpen={confirmTimer} onClose={() => setConfirmTimer(false)} isCentered size="md">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>{t("guard.timerStart")}</ModalHeader>
          <ModalBody>
            <Text fontSize="sm">{t("guard.timerWillRun", { minutes, action: action === "shutdown" ? t("guard.actShutdown") : t("guard.actRestart") })}</Text>
            <Text fontSize="sm" color="#E53E3E" mt={3}>{t("guard.timerDanger")}</Text>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="ghost" mr={3} onClick={() => setConfirmTimer(false)}>{t("guard.timerCancel")}</Button>
            <Button size="sm" colorScheme="red" onClick={() => { setConfirmTimer(false); startTimer(); }}>{t("guard.timerStart")}</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
