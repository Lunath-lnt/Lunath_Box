/**
 * 节省内存监控 · 新内存清理（Pro）
 *
 * 与旧的「内存清理」页的区别：这里不再无差别遍历系统进程做 EmptyWorkingSet。
 * 工作集收紧只作用于「本程序自己 + 用户显式勾选的 PID」，清理前先预览将影响的进程，
 * 自动清理默认关闭，避免把无关进程的热页换出导致系统变卡。
 */
import {
  Box,
  Text,
  Heading,
  VStack,
  HStack,
  IconButton,
  Button,
  Badge,
  Switch,
  Input,
  InputGroup,
  InputLeftElement,
  Checkbox,
  SimpleGrid,
  useColorModeValue,
} from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Layers, MemoryStick, RefreshCw, Search, Trash2 } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface DetailedMemoryInfo {
  physical_total: number;
  physical_used: number;
  physical_available: number;
  virtual_total: number;
  virtual_used: number;
  virtual_available: number;
  working_set_total: number;
  working_set_used: number;
  working_set_available: number;
}

interface MemoryListSizes {
  available: boolean;
  zeroed_mb: number;
  free_mb: number;
  standby_mb: number;
  modified_mb: number;
  combined_mb: number;
}

interface SelfMemoryUsage {
  working_set_mb: number;
  private_mb: number;
  peak_working_set_mb: number;
}

interface MemoryTrimTarget {
  pid: number;
  name: string;
  memory_mb: number;
  is_self: boolean;
}

interface CleanupResult {
  success: boolean;
  message: string;
  freed_mb: number;
}

const POLL_MS = 2000;

function fmtMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "--";
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`;
}

export default function MemoryCleanupProPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const trackColor = useColorModeValue("gray.100", "whiteAlpha.100");

  const [detail, setDetail] = useState<DetailedMemoryInfo | null>(null);
  const [lists, setLists] = useState<MemoryListSizes | null>(null);
  const [selfUsage, setSelfUsage] = useState<SelfMemoryUsage | null>(null);
  const [targets, setTargets] = useState<MemoryTrimTarget[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [previewed, setPreviewed] = useState(false);
  const [query, setQuery] = useState("");
  const [selfOnly, setSelfOnly] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [autoOn, setAutoOn] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const loadStatus = useCallback(async () => {
    try {
      const [d, l, s] = await Promise.all([
        invoke<DetailedMemoryInfo>("get_detailed_memory_status"),
        invoke<MemoryListSizes>("get_memory_list_sizes"),
        invoke<SelfMemoryUsage>("get_self_memory_usage"),
      ]);
      setDetail(d);
      setLists(l);
      setSelfUsage(s);
    } catch (e) {
      console.error("load memory status failed:", e);
    }
  }, []);

  useEffect(() => {
    loadStatus();
    const id = setInterval(loadStatus, POLL_MS);
    return () => clearInterval(id);
  }, [loadStatus]);

  // 预览：列出可以被安全收紧工作集的进程，并展示「将影响 N 个进程」
  const preview = useCallback(async () => {
    setPreviewing(true);
    setError(null);
    try {
      const list = await invoke<MemoryTrimTarget[]>("get_memory_trim_targets");
      setTargets(list);
      setPreviewed(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setPreviewing(false);
    }
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? targets.filter((p) => p.name.toLowerCase().includes(q)) : targets;
  }, [targets, query]);

  // 统计口径：本程序自己总是被清理（固定计 1），勾选集合只应包含「其他进程」。
  // 全选等入口可能把 is_self 的 PID 也塞进 selected，因此按 PID 排除自身后再计数，
  // 否则本程序会被重复计数（「将影响 N 个进程」虚高、清理参数重复传自身）。
  const selfPid = targets.find((p) => p.is_self)?.pid;
  const extraPids = selected.filter((pid) => pid !== selfPid);
  const affectedCount = selfOnly ? 1 : 1 + extraPids.length;

  const runClean = useCallback(async () => {
    setCleaning(true);
    setError(null);
    setMessage(null);
    try {
      // 后端口径：自身总是隐式清理（trim_memory_selected_pids 会自己并入 self_pid），
      // 这里只传「其他进程」，自身 PID 不重复传入，避免释放量被重复统计。
      const pids = selfOnly ? [] : extraPids;
      const r = await invoke<CleanupResult>("trim_memory_selected_pids", { pids });
      // 后端 message 已含释放量文案（如「…释放 X MB」），直接展示；
      // 修复前是 `r.freed_mb > 0 ? `${r.message}` : r.message`——两分支结果恒等的死三元。
      setMessage(r.message);
      await loadStatus();
    } catch (e) {
      setError(String(e));
    } finally {
      setCleaning(false);
    }
  }, [selfOnly, extraPids, loadStatus]);

  // 自动清理默认关闭：只有用户主动打开才启动，且清理目标同样限定为本程序
  const toggleAuto = useCallback(async (on: boolean) => {
    setAutoOn(on);
    try {
      if (on) {
        await invoke("start_auto_clean", {
          config: { enabled: true, interval_seconds: 300, threshold_mb: 12288, clean_type: "working_set" },
        });
      } else {
        await invoke("stop_auto_clean");
      }
    } catch (e) {
      setError(String(e));
      setAutoOn(!on);
    }
  }, []);

  const cards = [
    { key: "total", label: t("memoryCleanupPro.physicalTotal"), value: fmtMb(detail?.physical_total ?? 0) },
    { key: "available", label: t("memoryCleanupPro.physicalAvailable"), value: fmtMb(detail?.physical_available ?? 0) },
    { key: "committed", label: t("memoryCleanupPro.committed"), value: fmtMb(detail?.virtual_used ?? 0) },
    { key: "standby", label: t("memoryCleanupPro.standby"), value: lists?.available ? fmtMb(lists.standby_mb) : "--" },
    { key: "modified", label: t("memoryCleanupPro.modified"), value: lists?.available ? fmtMb(lists.modified_mb) : "--" },
    { key: "selfWs", label: t("memoryCleanupPro.selfWorkingSet"), value: fmtMb(selfUsage?.working_set_mb ?? 0) },
    { key: "selfPrivate", label: t("memoryCleanupPro.selfPrivate"), value: fmtMb(selfUsage?.private_mb ?? 0) },
    { key: "selfPeak", label: t("memoryCleanupPro.selfPeak"), value: fmtMb(selfUsage?.peak_working_set_mb ?? 0) },
  ];

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <MemoryStick color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("memoryCleanupPro.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={autoOn ? "green" : "gray"}>
              {autoOn ? t("memoryCleanupPro.autoOn") : t("memoryCleanupPro.autoOff")}
            </Badge>
            <Button size="sm" variant="outline" leftIcon={<RefreshCw size={13} />} onClick={loadStatus}>
              {t("memoryCleanupPro.refresh")}
            </Button>
          </HStack>
        </HStack>

        <Text fontSize="xs" color={subColor}>
          {t("memoryCleanupPro.scopeHint")}
        </Text>

        {error && (
          <Text fontSize="sm" color="#E53E3E">
            {error}
          </Text>
        )}
        {message && (
          <Text fontSize="sm" color={activeColor}>
            {message}
          </Text>
        )}

        <SimpleGrid columns={{ base: 2, md: 4 }} spacing={3}>
          {cards.map((c) => (
            <LiquidGlassCard key={c.key} p={3}>
              <VStack spacing={0.5} align="start">
                <Text
                  fontSize="lg"
                  fontWeight="bold"
                  color={mainTextColor}
                  noOfLines={1}
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {c.value}
                </Text>
                <Text fontSize="xs" color={subColor} noOfLines={1}>
                  {c.label}
                </Text>
              </VStack>
            </LiquidGlassCard>
          ))}
        </SimpleGrid>

        <LiquidGlassCard p={4}>
          <VStack align="stretch" spacing={3}>
            <HStack justify="space-between" flexWrap="wrap">
              <HStack spacing={2}>
                <Layers size={16} color={activeColor} />
                <Text fontSize="sm" fontWeight="semibold" color={mainTextColor}>
                  {t("memoryCleanupPro.scope")}
                </Text>
              </HStack>
              <HStack spacing={3}>
                <Text fontSize="xs" color={subColor}>
                  {t("memoryCleanupPro.selfOnly")}
                </Text>
                <Switch
                  size="sm"
                  isChecked={selfOnly}
                  onChange={(e) => setSelfOnly(e.target.checked)}
                  sx={{ "span.chakra-switch__track": { bg: selfOnly ? activeColor : undefined } }}
                />
              </HStack>
            </HStack>

            <HStack spacing={2} flexWrap="wrap">
              <Button
                size="sm"
                variant="outline"
                leftIcon={<Search size={13} />}
                isLoading={previewing}
                onClick={preview}
              >
                {t("memoryCleanupPro.preview")}
              </Button>
              <Badge px={2} py={1} borderRadius="full" fontSize="xs" colorScheme={previewed ? "blue" : "gray"}>
                {previewed ? t("memoryCleanupPro.previewCount", { n: affectedCount }) : t("memoryCleanupPro.notPreviewed")}
              </Badge>
              {previewed && !selfOnly && (
                <HStack spacing={2}>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => setSelected(targets.filter((p) => !p.is_self).map((p) => p.pid))}
                  >
                    {t("memoryCleanupPro.selectAll")}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setSelected([])}>
                    {t("memoryCleanupPro.clearAll")}
                  </Button>
                </HStack>
              )}
              <Button
                size="sm"
                colorScheme="blue"
                leftIcon={<Trash2 size={13} />}
                isLoading={cleaning}
                isDisabled={!previewed}
                onClick={runClean}
              >
                {t("memoryCleanupPro.clean")}
              </Button>
            </HStack>

            {!selfOnly && previewed && (
              <>
                <InputGroup size="sm" maxW="min(17.5rem, 100%)">
                  <InputLeftElement pointerEvents="none">
                    <Search size={13} color={subColor} />
                  </InputLeftElement>
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("memoryCleanupPro.searchPlaceholder")}
                    borderRadius="lg"
                    borderColor={trackColor}
                  />
                </InputGroup>
                <Box maxH="min(17.5rem, 50vh)" overflowY="auto">
                  <VStack align="stretch" spacing={1}>
                    {filtered.map((p) => (
                      <Checkbox
                        key={p.pid}
                        size="sm"
                        isChecked={p.is_self || selected.includes(p.pid)}
                        isDisabled={p.is_self}
                        onChange={(e) => {
                          if (p.is_self) return; // 自身总是被清理，不进入勾选集合（防重复计数）
                          setSelected((prev) =>
                            e.target.checked ? [...prev, p.pid] : prev.filter((id) => id !== p.pid)
                          );
                        }}
                      >
                        <HStack spacing={2}>
                          <Text fontSize="sm" color={mainTextColor} noOfLines={1} maxW="min(15rem, 100%)">
                            {p.name}
                          </Text>
                          <Text fontSize="xs" color={subColor} style={{ fontVariantNumeric: "tabular-nums" }}>
                            PID {p.pid} · {fmtMb(p.memory_mb)}
                          </Text>
                          {p.is_self && (
                            <Badge fontSize="0.625rem" colorScheme="blue">
                              {t("memoryCleanupPro.selfBadge")}
                            </Badge>
                          )}
                        </HStack>
                      </Checkbox>
                    ))}
                    {filtered.length === 0 && (
                      <Text fontSize="xs" color={subColor}>
                        {t("memoryCleanupPro.empty")}
                      </Text>
                    )}
                  </VStack>
                </Box>
              </>
            )}
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={4}>
          <HStack justify="space-between" flexWrap="wrap">
            <VStack align="start" spacing={0}>
              <Text fontSize="sm" fontWeight="semibold" color={mainTextColor}>
                {t("memoryCleanupPro.autoClean")}
              </Text>
              <Text fontSize="xs" color={subColor}>
                {t("memoryCleanupPro.autoCleanHint")}
              </Text>
            </VStack>
            <Switch
              isChecked={autoOn}
              onChange={(e) => toggleAuto(e.target.checked)}
              sx={{ "span.chakra-switch__track": { bg: autoOn ? activeColor : undefined } }}
            />
          </HStack>
        </LiquidGlassCard>

        <Text fontSize="xs" color={subColor}>
          {t("memoryCleanupPro.note")}
        </Text>
      </VStack>
    </Box>
  );
}
