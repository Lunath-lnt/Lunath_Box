/**
 * 还原中心：把「优化过想退回去」的入口收在一页。
 * 每一项的生效判据与还原命令都直接复用各子页已有的后端命令，本页不写新的系统操作逻辑。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, useColorModeValue, useToast } from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Cpu,
  Gauge,
  Globe,
  HardDrive,
  MemoryStick,
  MonitorSmartphone,
  Network,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Undo2,
} from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavPosition } from "@/components/ui/main-layout";

interface NetStates {
  tcp_congestion_optimized: boolean;
  chimney_offload: boolean;
  nagle_optimized: boolean;
  adapter_power_saving_off: boolean;
  dns_primary: string;
  dns_secondary: string;
}

interface LimitStatus {
  current_limit_mb: number | null;
}

interface GpuInfo {
  name: string;
  original_name: string | null;
  is_backed_up: boolean;
}

interface IsolationRecord {
  isolated_mask: number;
  modified_processes: { pid: number; name: string }[];
}

interface GameModeStatus {
  manual_enabled: boolean;
  auto_enabled: boolean;
}

interface DriveItem {
  letter: string;
  label: string;
  drive_type: string;
  is_hidden: boolean;
}

interface WUState {
  all_disabled: boolean;
  services_disabled: boolean;
  dlls_renamed: boolean;
}

interface States {
  net?: NetStates;
  limit?: LimitStatus;
  gpu?: GpuInfo;
  isolation?: IsolationRecord | null;
  game?: GameModeStatus;
  drives?: DriveItem[];
  wu?: WUState;
}

interface Item {
  id: string;
  icon: typeof Cpu;
  applied: boolean;
  known?: boolean;
  detail: string;
  run: () => Promise<unknown>;
}

/** 各子页的还原命令返回体不统一：有 {success,message}、有裸 bool、有裸 String，统一取一句话 */
function resultMessage(r: unknown, fallback: string): string {
  if (typeof r === "string" && r.trim()) return r;
  if (typeof r === "boolean") return r ? fallback : "";
  if (r && typeof r === "object") {
    const o = r as { success?: boolean; message?: string };
    if (o.success === false) return o.message || "";
    if (o.message) return o.message;
    return fallback;
  }
  return fallback;
}

export default function RollbackCenterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();

  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const [st, setSt] = useState<States>({});
  const [admin, setAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [net, limit, gpu, isolation, game, drives, wu, isAdmin] = await Promise.all([
      invoke<NetStates>("check_network_tweak_states").catch(() => undefined),
      invoke<LimitStatus>("get_memory_limit_status").catch(() => undefined),
      invoke<GpuInfo>("get_gpu_info").catch(() => undefined),
      invoke<IsolationRecord | null>("get_isolation_state").catch(() => undefined),
      invoke<GameModeStatus>("game_mode_get_status").catch(() => undefined),
      invoke<DriveItem[]>("scan_drives").catch(() => undefined),
      invoke<WUState>("check_windows_update_state").catch(() => undefined),
      invoke<boolean>("is_app_admin").catch(() => false),
    ]);
    setAdmin(isAdmin === true);
    setSt({ net, limit, gpu, isolation, game, drives, wu });
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const items = useMemo<Item[]>(() => {
    const list: Item[] = [];
    const pushUnknown = (id: string, icon: Item["icon"]) => list.push({
      id,
      icon,
      applied: false,
      known: false,
      detail: t("rollbackCenter.unknownState"),
      run: async () => false,
    });
    const net = st.net;
    if (net) {
      list.push({
        id: "tcp",
        icon: Network,
        applied: !!net.tcp_congestion_optimized,
        detail: t("rollbackCenter.tcpHint"),
        run: () => invoke("restore_tcp_congestion"),
      });
      list.push({
        id: "chimney",
        icon: Network,
        applied: !!net.chimney_offload,
        detail: t("rollbackCenter.chimneyHint"),
        run: () => invoke("restore_tcp_chimney"),
      });
      list.push({
        id: "nagle",
        icon: Network,
        applied: !!net.nagle_optimized,
        detail: t("rollbackCenter.nagleHint"),
        run: () => invoke("restore_nagle_optimization"),
      });
      list.push({
        id: "adapter",
        icon: Power,
        applied: !!net.adapter_power_saving_off,
        detail: t("rollbackCenter.adapterHint"),
        run: () => invoke("restore_adapter_power_saving"),
      });
      const dns = [net.dns_primary, net.dns_secondary].filter(Boolean).join(" / ");
      list.push({
        id: "dns",
        icon: Globe,
        applied: !!net.dns_primary,
        detail: dns || "--",
        run: () => invoke("restore_dns_servers"),
      });
    }
    if (!st.net) {
      pushUnknown("tcp", Network);
      pushUnknown("chimney", Network);
      pushUnknown("nagle", Network);
      pushUnknown("adapter", Power);
      pushUnknown("dns", Globe);
    }
    if (!st.limit) pushUnknown("memlimit", MemoryStick);
    if (st.isolation === undefined) pushUnknown("isolation", Cpu);
    if (!st.game) pushUnknown("gamemode", Gauge);
    if (!st.gpu) pushUnknown("gpu", MonitorSmartphone);
    if (!st.drives) pushUnknown("drives", HardDrive);
    if (!st.wu) pushUnknown("wupdate", ShieldCheck);
    if (st.limit) {
      const mb = st.limit.current_limit_mb;
      list.push({
        id: "memlimit",
        icon: MemoryStick,
        applied: typeof mb === "number" && mb > 0,
        detail: typeof mb === "number" ? `${mb} MB` : t("rollbackCenter.unlimited"),
        run: () => invoke("restore_memory_limit"),
      });
    }
    if (st.isolation !== undefined) {
      const rec = st.isolation;
      list.push({
        id: "isolation",
        icon: Cpu,
        applied: !!rec,
        detail: rec ? `${rec.modified_processes.length} / 0x${rec.isolated_mask.toString(16)}` : t("rollbackCenter.noIsolation"),
        run: () => invoke("restore_core_isolation"),
      });
    }
    if (st.game) {
      list.push({
        id: "gamemode",
        icon: Gauge,
        applied: !!st.game.manual_enabled || !!st.game.auto_enabled,
        detail: t("rollbackCenter.gameHint"),
        run: async () => {
          await invoke("game_mode_set_manual", { enabled: false });
          await invoke("game_mode_set_auto", { enabled: false });
          return true;
        },
      });
    }
    if (st.gpu) {
      list.push({
        id: "gpu",
        icon: MonitorSmartphone,
        applied: !!st.gpu.is_backed_up,
        detail: st.gpu.original_name || st.gpu.name,
        run: () => invoke("restore_gpu_name"),
      });
    }
    if (st.drives) {
      const hidden = st.drives.filter((d) => d.is_hidden);
      list.push({
        id: "drives",
        icon: HardDrive,
        applied: hidden.length > 0,
        detail: hidden.length ? hidden.map((d) => d.letter).join(" ") : t("rollbackCenter.noHiddenDrive"),
        run: async () => {
          for (const d of hidden) await invoke("restore_drive", { letter: d.letter });
          return true;
        },
      });
    }
    if (st.wu) {
      list.push({
        id: "wupdate",
        icon: ShieldCheck,
        applied: !!st.wu.all_disabled,
        detail: t("rollbackCenter.wuHint"),
        run: () => invoke("enable_windows_update"),
      });
    }
    return list;
  }, [st, t]);

  const applied = items.filter((i) => i.applied && i.known !== false);

  const runOne = useCallback(
    async (item: Item) => {
      const name = t(`rollbackCenter.items.${item.id}`);
      if (!window.confirm(t("rollbackCenter.confirmBody", { name }))) return;
      setBusy(item.id);
      try {
        const r = await item.run();
        const msg = resultMessage(r, t("rollbackCenter.done"));
        if (msg === "") {
          toast({ title: t("rollbackCenter.failed", { name }), status: "error", duration: 2500, isClosable: true });
        } else {
          toast({ title: msg, status: "success", duration: 2000, isClosable: true });
        }
        await load();
      } catch (err) {
        const text = typeof err === "string" ? err : String(err);
        toast({ title: text, status: "error", duration: 3500, isClosable: true });
      } finally {
        setBusy(null);
      }
    },
    [load, t, toast],
  );

  const runAll = useCallback(async () => {
    if (applied.length === 0) return;
    if (!window.confirm(t("rollbackCenter.confirmAllBody", { n: applied.length }))) return;
    setBusy("__all__");
    const ok: string[] = [];
    const bad: string[] = [];
    for (const item of applied) {
      const name = t(`rollbackCenter.items.${item.id}`);
      try {
        const r = await item.run();
        if (resultMessage(r, name) === "") bad.push(name);
        else ok.push(name);
      } catch {
        bad.push(name);
      }
    }
    setBusy(null);
    await load();
    if (bad.length === 0) {
      toast({ title: t("rollbackCenter.allDone", { n: ok.length }), status: "success", duration: 2500, isClosable: true });
    } else {
      toast({
        title: t("rollbackCenter.partial", { ok: ok.length, bad: bad.join("、") }),
        status: "warning",
        duration: 4500,
        isClosable: true,
      });
    }
  }, [applied, load, t, toast]);

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <Undo2 color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("rollbackCenter.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Badge colorScheme={applied.length ? "orange" : "gray"}>
              {t("rollbackCenter.appliedCount", { n: applied.length })}
            </Badge>
            <Button size="sm" variant="outline" leftIcon={<RefreshCw size={13} />} isLoading={loading} onClick={load}>
              {t("rollbackCenter.refresh")}
            </Button>
            <Button
              size="sm"
              colorScheme="red"
              variant="solid"
              leftIcon={<RotateCcw size={13} />}
              isDisabled={applied.length === 0 || busy !== null || !admin}
              isLoading={busy === "__all__"}
              onClick={runAll}
            >
              {t("rollbackCenter.restoreAll")}
            </Button>
          </HStack>
        </HStack>

        <Text fontSize="sm" color={subColor}>
          {t("rollbackCenter.subtitle")}
        </Text>

        {!admin && (
          <Text fontSize="sm" color="#DD6B20">
            {t("rollbackCenter.needAdmin")}
          </Text>
        )}

        <Box display="grid" gridTemplateColumns={{ base: "1fr", md: "1fr 1fr", xl: "1fr 1fr 1fr" }} gap={3}>
          {items.map((item) => (
            <LiquidGlassCard key={item.id} p={3} opacity={item.applied ? 1 : 0.6}>
              <VStack align="stretch" spacing={2}>
                <HStack spacing={2}>
                  <Box color={item.applied ? "#DD6B20" : subColor} flexShrink={0}>
                    <item.icon size={16} />
                  </Box>
                  <Text fontSize="sm" fontWeight="semibold" color={mainTextColor} noOfLines={1} flex={1}>
                    {t(`rollbackCenter.items.${item.id}`)}
                  </Text>
                  <Badge size="sm" colorScheme={item.known === false ? "gray" : item.applied ? "orange" : "gray"} variant="subtle">
                    {item.known === false ? t("rollbackCenter.unknownState") : item.applied ? t("rollbackCenter.applied") : t("rollbackCenter.notApplied")}
                  </Badge>
                </HStack>
                <Text fontSize="xs" color={subColor} noOfLines={2} title={item.detail}>
                  {item.detail}
                </Text>
                <Button
                  size="xs"
                  variant={item.applied ? "outline" : "ghost"}
                  colorScheme={item.applied ? "red" : "gray"}
                  leftIcon={<Undo2 size={12} />}
                  isDisabled={!item.applied || item.known === false || busy !== null || !admin}
                  isLoading={busy === item.id}
                  onClick={() => runOne(item)}
                >
                  {t("rollbackCenter.restore")}
                </Button>
              </VStack>
            </LiquidGlassCard>
          ))}
        </Box>

        <Text fontSize="xs" color={subColor}>
          {t("rollbackCenter.note")}
        </Text>
      </VStack>
    </Box>
  );
}
