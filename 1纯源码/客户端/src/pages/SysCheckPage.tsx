/**
 * 系统体检中心。
 *
 * 每一项都是"先给结论，再给能点的操作"：开机耗时、内存频率档、显卡 PCIe 链路、HAGS、MPO、
 * USB 选择性挂起、电池损耗、DNS、网卡高级属性、刷新率。数据来源全是系统自己的 WMI、注册表、
 * 事件日志和 GDI，不联网；改动前会说明是否需要重启，改完都能改回去。
 */
import { Box, Text, Heading, VStack, HStack, Button, Badge, Spinner, Select, IconButton, useColorModeValue, useToast } from "@chakra-ui/react";
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, BatteryCharging, Cpu, Gauge, HardDrive, MemoryStick, Monitor, MousePointer, Network, RefreshCw, ShieldCheck, Usb, Zap } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface Verdict {
  level: string;
  summary: string;
  advice: string;
  actionable: boolean;
}

interface BootReport {
  verdict: Verdict;
  runs: { at: string; total_ms: number; services_ms: number; usershell_ms: number; loader_ms: number; slowest: string }[];
  avg_ms: number;
  note: string;
}

interface MemoryCheck {
  verdict: Verdict;
  sticks: { slot: string; maker: string; capacity_gb: number; rated_mts: number; running_mts: number; kind: string }[];
  running_mts: number;
  rated_mts: number;
}

interface GpuLinkReport {
  verdict: Verdict;
  cards: { name: string; driver: string; current_gen: string; current_width: string; max_gen: string; max_width: string }[];
  note: string;
}

interface HagsState {
  verdict: Verdict;
  state: string;
}

interface MpoState {
  verdict: Verdict;
  state: string;
}

interface UsbReport {
  verdict: Verdict;
  suspended_disabled: boolean;
  device_count: number;
  devices: string[];
}

interface BatteryReport {
  verdict: Verdict;
  laptop: boolean;
  present: boolean;
  name: string;
  design_wh: number;
  full_wh: number;
  wear_pct: number;
  charge_pct: number;
  ac_connected: boolean;
}

interface DnsRow {
  alias: string;
  status: string;
  servers: string[];
}

interface DnsReport {
  verdict: Verdict;
  rows: DnsRow[];
  presets: { id: string; label: string; servers: string[] }[];
  note: string;
}

interface NicSetting {
  alias: string;
  key: string;
  display_name: string;
  current: string;
  valid: string[];
}

interface NicReport {
  verdict: Verdict;
  settings: NicSetting[];
  note: string;
}

interface RefreshReport {
  verdict: Verdict;
  modes: { device: string; friendly: string; width: number; height: number; hz: number }[];
  current: string;
}

const LEVEL_COLORS: Record<string, string> = { ok: "green", warn: "orange", bad: "red", info: "gray" };

function useColors() {
  return {
    sub: useColorModeValue("gray.500", "#888888"),
    label: useColorModeValue("gray.700", "#cccccc"),
    main: useColorModeValue("#000000", "#ffffff"),
    border: useColorModeValue("gray.200", "whiteAlpha.200"),
  };
}

export default function SysCheckPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const colors = useColors();
  const activeColor = getActiveColor();
  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const [boot, setBoot] = useState<BootReport | null>(null);
  const [mem, setMem] = useState<MemoryCheck | null>(null);
  const [link, setLink] = useState<GpuLinkReport | null>(null);
  const [hags, setHags] = useState<HagsState | null>(null);
  const [mpo, setMpo] = useState<MpoState | null>(null);
  const [usb, setUsb] = useState<UsbReport | null>(null);
  const [battery, setBattery] = useState<BatteryReport | null>(null);
  const [dns, setDns] = useState<DnsReport | null>(null);
  const [nic, setNic] = useState<NicReport | null>(null);
  const [refresh, setRefresh] = useState<RefreshReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const [dnsIface, setDnsIface] = useState("");
  const [dnsPreset, setDnsPreset] = useState("ali");

  const loadAll = useCallback(async () => {
    setBusy(true);
    const grab = async <T,>(cmd: string, set: (v: T) => void) => {
      try {
        set(await invoke<T>(cmd));
      } catch (err) {
        toast({
          title: cmd,
          description: typeof err === "string" ? err : String(err),
          status: "warning",
          duration: 3500,
          isClosable: true,
        });
      }
    };
    await Promise.all([
      grab("syscheck_boot", setBoot),
      grab("syscheck_memory", setMem),
      grab("syscheck_gpu_link", setLink),
      grab("syscheck_hags", setHags),
      grab("syscheck_mpo", setMpo),
      grab("syscheck_usb", setUsb),
      grab("syscheck_battery", setBattery),
      grab("syscheck_dns", setDns),
      grab("syscheck_nic", setNic),
      grab("syscheck_refresh", setRefresh),
    ]);
    setBusy(false);
  }, [toast]);

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (dns && !dnsIface && dns.rows.length) setDnsIface(dns.rows[0].alias);
  }, [dns, dnsIface]);

  const act = useCallback(
    async (cmd: string, args?: Record<string, unknown>, then?: () => void) => {
      setBusy(true);
      try {
        const msg = await invoke<string>(cmd, args);
        toast({ title: msg, status: "success", duration: 4000, isClosable: true });
      } catch (err) {
        toast({ title: t("syscheck.failed"), description: typeof err === "string" ? err : String(err), status: "error", duration: 6000, isClosable: true });
      } finally {
        setBusy(false);
        then?.();
      }
    },
    [toast, t]
  );

  const rescanOne = useCallback(
    (cmd: string, setter: (v: never) => void) => {
      invoke(cmd).then((v) => setter(v as never)).catch(() => {});
    },
    []
  );

  type CardProps = { id: string; icon: React.ReactNode; verdict: Verdict | null; detail?: React.ReactNode; actions?: React.ReactNode };
  const Card = ({ id, icon, verdict, detail, actions }: CardProps) => (
    <LiquidGlassCard p={5}>
      <VStack align="stretch" spacing={2}>
        <HStack justify="space-between" flexWrap="wrap">
          <HStack spacing={2}>
            <Box color={activeColor}>{icon}</Box>
            <Text fontSize="sm" fontWeight="bold" color={colors.main}>
              {t(`syscheck.name_${id}`)}
            </Text>
          </HStack>
          {verdict && (
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={LEVEL_COLORS[verdict.level] ?? "gray"}>
              {verdict.summary}
            </Badge>
          )}
        </HStack>
        {verdict ? (
          <Text fontSize="xs" color={colors.label} lineHeight="1.7">
            {verdict.advice}
          </Text>
        ) : (
          <HStack spacing={2}>
            <Spinner size="xs" />
            <Text fontSize="xs" color={colors.sub}>
              {t("syscheck.loading")}
            </Text>
          </HStack>
        )}
        {showDetail && detail}
        {actions}
      </VStack>
    </LiquidGlassCard>
  );

  const sec = (ms: number) => `${(ms / 1000).toFixed(0)} 秒`;
  const maxHz = Math.max(0, ...(refresh?.modes ?? []).map((m) => m.hz));
  const hzList = Array.from(new Set((refresh?.modes ?? []).map((m) => m.hz))).sort((a, b) => b - a);
  const uniqDevices = Array.from(new Map((refresh?.modes ?? []).map((m) => [m.device, m])).values());

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate("/builtin-tools")} />
            <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
              {t("syscheck.title")}
            </Heading>
          </HStack>
          <HStack spacing={2}>
            <Button size="sm" variant="ghost" onClick={() => setShowDetail((v) => !v)}>
              {showDetail ? t("syscheck.hideDetail") : t("syscheck.showDetail")}
            </Button>
            <Button size="sm" leftIcon={<RefreshCw size={13} />} colorScheme="blue" isLoading={busy} onClick={loadAll}>
              {t("syscheck.recheck")}
            </Button>
          </HStack>
        </HStack>

        <Text fontSize="sm" color={colors.sub} px={1}>
          {t("syscheck.desc")}
        </Text>

        <Card
          id="boot"
          icon={<Gauge size={16} />}
          verdict={boot?.verdict ?? null}
          detail={
            boot && boot.runs.length > 0 ? (
              <VStack align="stretch" spacing={1}>
                {boot.runs.slice(0, 6).map((r, i) => (
                  <HStack key={`${r.at}-${i}`} justify="space-between" fontSize="xs" color={colors.label}>
                    <Text>{r.at}</Text>
                    <Text>
                      {t("syscheck.bootTotal")} {sec(r.total_ms)} · {t("syscheck.bootServices")} {sec(r.services_ms)} · {t("syscheck.bootShell")} {sec(r.usershell_ms)}
                    </Text>
                  </HStack>
                ))}
                <Text fontSize="10px" color={colors.sub}>
                  {boot.note}
                </Text>
              </VStack>
            ) : null
          }
        />

        <Card
          id="memory"
          icon={<MemoryStick size={16} />}
          verdict={mem?.verdict ?? null}
          detail={
            mem ? (
              <VStack align="stretch" spacing={1}>
                {mem.sticks.map((s, i) => (
                  <HStack key={`${s.slot}-${i}`} justify="space-between" fontSize="xs" color={colors.label} flexWrap="wrap">
                    <Text>
                      {s.slot} · {s.capacity_gb} GB {s.kind} {s.maker && `· ${s.maker}`}
                    </Text>
                    <Text>
                      {t("syscheck.memRunning")} {s.running_mts} / {t("syscheck.memRated")} {s.rated_mts} MT/s
                    </Text>
                  </HStack>
                ))}
              </VStack>
            ) : null
          }
        />

        <Card
          id="gpulink"
          icon={<HardDrive size={16} />}
          verdict={link?.verdict ?? null}
          detail={
            link ? (
              <VStack align="stretch" spacing={1}>
                {link.cards.map((c, i) => (
                  <VStack key={`${c.name}-${i}`} align="stretch" spacing={0}>
                    <Text fontSize="xs" color={colors.label}>
                      {c.name} · {c.driver}
                    </Text>
                    <Text fontSize="10px" color={colors.sub}>
                      {t("syscheck.linkNow")} {c.current_gen} / {c.current_width} · {t("syscheck.linkMax")} {c.max_gen} / {c.max_width}
                    </Text>
                  </VStack>
                ))}
                <Text fontSize="10px" color={colors.sub}>
                  {link.note}
                </Text>
              </VStack>
            ) : null
          }
        />

        <Card
          id="hags"
          icon={<Cpu size={16} />}
          verdict={hags?.verdict ?? null}
          actions={
            hags?.verdict.actionable ? (
              <HStack spacing={2}>
                <Button size="xs" colorScheme="blue" isDisabled={busy} onClick={() => act("syscheck_set_hags", { enable: true }, () => rescanOne("syscheck_hags", setHags))}>
                  {t("syscheck.turnOn")}
                </Button>
                <Button size="xs" variant="outline" isDisabled={busy} onClick={() => act("syscheck_set_hags", { enable: false }, () => rescanOne("syscheck_hags", setHags))}>
                  {t("syscheck.turnOff")}
                </Button>
                <Text fontSize="10px" color={colors.sub}>
                  {t("syscheck.needReboot")}
                </Text>
              </HStack>
            ) : null
          }
        />

        <Card
          id="mpo"
          icon={<Monitor size={16} />}
          verdict={mpo?.verdict ?? null}
          actions={
            <HStack spacing={2}>
              <Button size="xs" colorScheme="red" variant="outline" isDisabled={busy} onClick={() => act("syscheck_set_mpo", { disable: true }, () => rescanOne("syscheck_mpo", setMpo))}>
                {t("syscheck.mpoOff")}
              </Button>
              <Button size="xs" variant="outline" isDisabled={busy} onClick={() => act("syscheck_set_mpo", { disable: false }, () => rescanOne("syscheck_mpo", setMpo))}>
                {t("syscheck.mpoRestore")}
              </Button>
            </HStack>
          }
        />

        <Card
          id="usb"
          icon={<Usb size={16} />}
          verdict={usb?.verdict ?? null}
          detail={
            usb ? (
              <VStack align="stretch" spacing={0}>
                <Text fontSize="10px" color={colors.sub}>
                  {t("syscheck.usbCount", { n: usb.device_count })}
                </Text>
                {showDetail &&
                  usb.devices.slice(0, 12).map((d) => (
                    <Text key={d} fontSize="10px" color={colors.label}>
                      · {d}
                    </Text>
                  ))}
              </VStack>
            ) : null
          }
          actions={
            <HStack spacing={2}>
              <Button size="xs" colorScheme="blue" isDisabled={busy} onClick={() => act("syscheck_set_usb", { disable: true }, () => rescanOne("syscheck_usb", setUsb))}>
                {t("syscheck.usbBlock")}
              </Button>
              <Button size="xs" variant="outline" isDisabled={busy} onClick={() => act("syscheck_set_usb", { disable: false }, () => rescanOne("syscheck_usb", setUsb))}>
                {t("syscheck.usbRestore")}
              </Button>
            </HStack>
          }
        />

        <Card
          id="battery"
          icon={<BatteryCharging size={16} />}
          verdict={battery?.verdict ?? null}
          detail={
            battery && battery.laptop ? (
              <HStack spacing={4} fontSize="xs" color={colors.label} wrap="wrap">
                <Text>{battery.name}</Text>
                <Text>
                  {t("syscheck.designWh")} {battery.design_wh.toFixed(1)} Wh · {t("syscheck.fullWh")} {battery.full_wh.toFixed(1)} Wh
                </Text>
                <Text>
                  {t("syscheck.chargeNow")} {battery.charge_pct}% · {battery.ac_connected ? t("syscheck.onAc") : t("syscheck.onBattery")}
                </Text>
              </HStack>
            ) : null
          }
        />

        <Card
          id="dns"
          icon={<Network size={16} />}
          verdict={dns?.verdict ?? null}
          detail={
            dns ? (
              <VStack align="stretch" spacing={1}>
                {dns.rows.map((r) => (
                  <HStack key={r.alias} justify="space-between" fontSize="xs" color={colors.label}>
                    <Text>{r.alias}</Text>
                    <Text>{r.servers.length ? r.servers.join("、") : t("syscheck.dnsAuto")}</Text>
                  </HStack>
                ))}
                <Text fontSize="10px" color={colors.sub}>
                  {dns.note}
                </Text>
              </VStack>
            ) : null
          }
          actions={
            dns && dns.rows.length > 0 ? (
              <VStack align="stretch" spacing={2}>
                <HStack spacing={2} wrap="wrap">
                  <Select size="xs" w="150px" value={dnsIface} onChange={(e) => setDnsIface(e.target.value)}>
                    {dns.rows.map((r) => (
                      <option key={r.alias} value={r.alias}>
                        {r.alias}
                      </option>
                    ))}
                  </Select>
                  <Select size="xs" w="170px" value={dnsPreset} onChange={(e) => setDnsPreset(e.target.value)}>
                    {dns.presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </Select>
                  <Button
                    size="xs"
                    colorScheme="blue"
                    isDisabled={busy || !dnsIface}
                    onClick={() => {
                      const preset = dns.presets.find((p) => p.id === dnsPreset);
                      act("syscheck_set_dns", { iface: dnsIface, servers: preset?.servers ?? [] }, () => rescanOne("syscheck_dns", setDns));
                    }}
                  >
                    {t("syscheck.apply")}
                  </Button>
                  <Button size="xs" variant="outline" isDisabled={busy} onClick={() => act("syscheck_flush_dns", {}, () => rescanOne("syscheck_dns", setDns))}>
                    {t("syscheck.flush")}
                  </Button>
                </HStack>
              </VStack>
            ) : null
          }
        />

        <Card
          id="nic"
          icon={<Zap size={16} />}
          verdict={nic?.verdict ?? null}
          detail={
            nic ? (
              <VStack align="stretch" spacing={1}>
                {nic.settings.map((s) => (
                  <HStack key={`${s.alias}-${s.key}`} justify="space-between" fontSize="xs" color={colors.label} wrap="wrap">
                    <Text>
                      {s.alias} · {s.display_name}
                    </Text>
                    <Text>{s.current}</Text>
                  </HStack>
                ))}
                <Text fontSize="10px" color={colors.sub}>
                  {nic.note}
                </Text>
              </VStack>
            ) : null
          }
          actions={
            nic && nic.settings.length > 0 ? (
              <VStack align="stretch" spacing={2}>
                {nic.settings.slice(0, 8).map((s) => (
                  <HStack key={`set-${s.alias}-${s.key}`} spacing={2} wrap="wrap">
                    <Text fontSize="xs" color={colors.label} minW="170px">
                      {s.alias} · {s.display_name}
                    </Text>
                    <Select
                      size="xs"
                      w="190px"
                      value=""
                      onChange={(e) => {
                        const picked = e.target.value;
                        if (!picked) return;
                        act("syscheck_set_nic", { iface: s.alias, displayName: s.display_name, displayValue: picked }, () => rescanOne("syscheck_nic", setNic));
                      }}
                    >
                      <option value="">{t("syscheck.pickValue", { now: s.current })}</option>
                      {s.valid.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </Select>
                  </HStack>
                ))}
              </VStack>
            ) : null
          }
        />

        <Card
          id="refresh"
          icon={<MousePointer size={16} />}
          verdict={refresh?.verdict ?? null}
          detail={
            refresh ? (
              <VStack align="stretch" spacing={1}>
                {uniqDevices.map((m) => (
                  <Text key={m.device} fontSize="10px" color={colors.label}>
                    {m.device} · {m.width}×{m.height}
                  </Text>
                ))}
              </VStack>
            ) : null
          }
          actions={
            hzList.length > 1 ? (
              <HStack spacing={2} wrap="wrap">
                {hzList.slice(0, 5).map((hz) => (
                  <Button
                    key={hz}
                    size="xs"
                    variant={hz === maxHz ? "solid" : "outline"}
                    colorScheme="blue"
                    isDisabled={busy}
                    onClick={() => act("syscheck_set_refresh", { device: "", hz }, () => rescanOne("syscheck_refresh", setRefresh))}
                  >
                    {hz} Hz
                  </Button>
                ))}
                <Text fontSize="10px" color={colors.sub}>
                  {t("syscheck.refreshNote")}
                </Text>
              </HStack>
            ) : null
          }
        />

        <HStack spacing={2} px={1}>
          <ShieldCheck size={14} color={colors.sub} />
          <Text fontSize="xs" color={colors.sub}>
            {t("syscheck.footnote")}
          </Text>
        </HStack>
      </VStack>
    </Box>
  );
}
