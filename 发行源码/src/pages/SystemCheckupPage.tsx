/**
 * 系统体检：把散在各优化子页里的只读检测命令聚到一页，一次拉全、按 PASS/WARN/FAIL 给结论。
 * 本页不写任何系统状态，也不新增后端命令；点「前往处理」跳到对应子页做实际改动。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, useColorModeValue, useToast } from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowLeft,
  Cpu,
  ExternalLink,
  Gauge,
  HardDrive,
  List,
  MemoryStick,
  Network,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  Zap,
} from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavPosition } from "@/components/ui/main-layout";

type Level = "pass" | "warn" | "fail";

interface Check {
  id: string;
  icon: typeof Cpu;
  level: Level;
  value: string;
  hint: string;
  to?: string;
}

interface MemoryInfo {
  total: number;
  available: number;
  used: number;
  usage_percent: number;
}

interface DiskInfo {
  name: string;
  total_gb: number;
  available_gb: number;
  used_gb: number;
  usage_percent: number;
}

interface PagefileStatus {
  physical_memory_mb: number;
  pagefile_size_mb: number;
  recommendation: { verdict: string; message: string };
}

interface NetStates {
  tcp_congestion_optimized: boolean;
  chimney_offload: boolean;
  nagle_optimized: boolean;
  adapter_power_saving_off: boolean;
}

interface GameModeStatus {
  effective_preset: string;
  active: boolean;
}

interface StartupItem {
  name: string;
  is_disabled: boolean;
}

const LEVEL_COLOR: Record<Level, string> = {
  pass: "#38A169",
  warn: "#DD6B20",
  fail: "#E53E3E",
};

export default function SystemCheckupPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();

  const subColor = useColorModeValue("gray.600", "gray.300");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [data, setData] = useState<{
    admin?: boolean;
    defender?: boolean;
    memory?: MemoryInfo;
    pagefile?: PagefileStatus;
    power?: { guid: string; name: string };
    cpu?: number | null;
    disk?: DiskInfo;
    net?: NetStates;
    game?: GameModeStatus;
    startup?: StartupItem[];
  }>({});

  const load = useCallback(async () => {
    setLoading(true);
    // 每项独立兜底：拿不到结果的检查项直接不显示，而不是报一个假的「正常」
    const [admin, defender, memory, pagefile, power, cpu, disk, net, game, startup] =
      await Promise.all([
        invoke<boolean>("is_app_admin").catch(() => undefined),
        invoke<boolean>("check_defender_state").catch(() => undefined),
        invoke<MemoryInfo>("get_memory_status").catch(() => undefined),
        invoke<PagefileStatus>("get_pagefile_status").catch(() => undefined),
        invoke<{ guid: string; name: string }>("get_active_power_plan").catch(() => undefined),
        invoke<number | null>("get_cpu_load").catch(() => undefined),
        invoke<DiskInfo>("get_disk_status").catch(() => undefined),
        invoke<NetStates>("check_network_tweak_states").catch(() => undefined),
        invoke<GameModeStatus>("game_mode_get_status").catch(() => undefined),
        invoke<StartupItem[]>("scan_startup_items").catch(() => undefined),
      ]);

    const ok =
      admin !== undefined ||
      defender !== undefined ||
      memory !== undefined ||
      disk !== undefined ||
      net !== undefined;
    setFailed(!ok);
    setData({ admin, defender, memory, pagefile, power, cpu, disk, net, game, startup });
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const checks = useMemo<Check[]>(() => {
    const list: Check[] = [];

    if (typeof data.admin === "boolean") {
      list.push({
        id: "admin",
        icon: ShieldCheck,
        level: data.admin ? "pass" : "fail",
        value: data.admin ? t("checkup.granted") : t("checkup.denied"),
        hint: t("checkup.adminHint"),
      });
    }

    if (typeof data.defender === "boolean") {
      list.push({
        id: "defender",
        icon: ShieldCheck,
        level: data.defender ? "warn" : "pass",
        value: data.defender ? t("checkup.off") : t("checkup.on"),
        hint: t("checkup.defenderHint"),
        to: "/optimize/windows-update",
      });
    }

    if (data.memory) {
      const p = data.memory.usage_percent;
      list.push({
        id: "memory",
        icon: MemoryStick,
        level: p >= 90 ? "fail" : p >= 80 ? "warn" : "pass",
        value: `${p.toFixed(0)}%`,
        hint: t("checkup.memoryHint", {
          used: (data.memory.used / 1024).toFixed(1),
          total: (data.memory.total / 1024).toFixed(1),
        }),
        to: "/optimize/memory-cleanup",
      });
    }

    if (data.pagefile) {
      const verdict = data.pagefile.recommendation?.verdict;
      list.push({
        id: "pagefile",
        icon: Gauge,
        level: verdict === "low" ? "warn" : "pass",
        value: `${data.pagefile.pagefile_size_mb} MB`,
        hint: data.pagefile.recommendation?.message || t("checkup.pagefileHint"),
        to: "/optimize/memory-cleanup",
      });
    }

    if (typeof data.cpu === "number") {
      list.push({
        id: "cpu",
        icon: Cpu,
        level: data.cpu >= 90 ? "fail" : data.cpu >= 75 ? "warn" : "pass",
        value: `${data.cpu}%`,
        hint: t("checkup.cpuHint"),
      });
    }

    if (data.power) {
      const name = data.power.name || "";
      const balanced = /平衡|balanced/i.test(name);
      list.push({
        id: "power",
        icon: Zap,
        level: balanced ? "warn" : "pass",
        value: name || "--",
        hint: t("checkup.powerHint"),
        to: "/optimize/power-management",
      });
    }

    if (data.disk) {
      const p = data.disk.usage_percent;
      list.push({
        id: "disk",
        icon: HardDrive,
        level: p >= 92 ? "fail" : p >= 80 ? "warn" : "pass",
        value: `${p.toFixed(0)}%`,
        hint: t("checkup.diskHint", { free: data.disk.available_gb.toFixed(1) }),
        to: "/optimize/storage-clean",
      });
    }

    if (data.net) {
      const done = [
        data.net.tcp_congestion_optimized,
        data.net.chimney_offload,
        data.net.nagle_optimized,
        data.net.adapter_power_saving_off,
      ].filter(Boolean).length;
      list.push({
        id: "net",
        icon: Network,
        level: done === 4 ? "pass" : done >= 2 ? "warn" : "fail",
        value: `${done} / 4`,
        hint: t("checkup.netHint"),
        to: "/optimize/network-optimizer",
      });
    }

    if (data.game) {
      const preset = (data.game.effective_preset || "").toLowerCase();
      const localizedPreset = ["default", "regular", "competitive"].includes(preset)
        ? t(`checkup.gamePreset.${preset}`)
        : (data.game.effective_preset || "--");
      list.push({
        id: "game",
        icon: Activity,
        level: "pass",
        value: localizedPreset,
        hint: t("checkup.gameHint"),
      });
    }

    if (data.startup) {
      const enabled = data.startup.filter((i) => !i.is_disabled).length;
      list.push({
        id: "startup",
        icon: List,
        level: enabled > 15 ? "warn" : "pass",
        value: String(enabled),
        hint: t("checkup.startupHint"),
        to: "/optimize/startup-manager",
      });
    }

    return list;
  }, [data, t]);

  const counts = useMemo(() => {
    const c = { pass: 0, warn: 0, fail: 0 };
    for (const item of checks) c[item.level] += 1;
    return c;
  }, [checks]);

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <Stethoscope color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("checkup.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Badge colorScheme="green">{t("checkup.passCount", { n: counts.pass })}</Badge>
            {counts.warn > 0 && <Badge colorScheme="orange">{t("checkup.warnCount", { n: counts.warn })}</Badge>}
            {counts.fail > 0 && <Badge colorScheme="red">{t("checkup.failCount", { n: counts.fail })}</Badge>}
            <Button
              size="sm"
              variant="outline"
              leftIcon={<RefreshCw size={13} />}
              isLoading={loading}
              onClick={() => {
                load();
                toast({ title: t("checkup.rechecked"), status: "info", duration: 1000, isClosable: true });
              }}
            >
              {t("checkup.refresh")}
            </Button>
          </HStack>
        </HStack>

        <Text fontSize="sm" color={subColor}>
          {t("checkup.subtitle")}
        </Text>

        {failed && !loading && (
          <Text fontSize="sm" color="#E53E3E">
            {t("checkup.loadFailed")}
          </Text>
        )}

        <Box display="grid" gridTemplateColumns={{ base: "1fr", md: "1fr 1fr", xl: "1fr 1fr 1fr" }} gap={3}>
          {checks.map((c) => (
            <LiquidGlassCard key={c.id} p={3}>
              <VStack align="stretch" spacing={2}>
                <HStack spacing={2}>
                  <Box color={LEVEL_COLOR[c.level]} flexShrink={0}>
                    <c.icon size={16} />
                  </Box>
                  <Text fontSize="sm" fontWeight="semibold" color={mainTextColor} noOfLines={1} flex={1}>
                    {t(`checkup.items.${c.id}`)}
                  </Text>
                  <Box w="8px" h="8px" borderRadius="full" bg={LEVEL_COLOR[c.level]} flexShrink={0} />
                </HStack>
                <Text fontSize="xl" fontWeight="bold" color={LEVEL_COLOR[c.level]} lineHeight="1">
                  {c.value}
                </Text>
                <Text fontSize="xs" color={subColor} noOfLines={2} title={c.hint}>
                  {c.hint}
                </Text>
                {c.to && (
                  <HStack>
                    <Button
                      size="xs"
                      variant="ghost"
                      leftIcon={<ExternalLink size={12} />}
                      color={activeColor}
                      onClick={() => navigate(c.to as string)}
                    >
                      {t("checkup.handle")}
                    </Button>
                  </HStack>
                )}
              </VStack>
            </LiquidGlassCard>
          ))}
        </Box>

        <Text fontSize="xs" color={subColor}>
          {t("checkup.note")}
        </Text>
      </VStack>
    </Box>
  );
}
