import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createBatchSuccessTracker } from "@/lib/optimizer-batch-outcome";
import {
  Badge,
  Box,
  Button,
  Checkbox,
  Flex,
  HStack,
  Heading,
  IconButton,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  SimpleGrid,
  Spinner,
  Text,
  Textarea,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { ArrowLeft, FileText, RefreshCw, RotateCcw, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { ensureV2Namespace, V2_NAMESPACE } from "@/lib/i18n";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { CustomSelect } from "@/components/special/custom-select";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import {
  OPTIMIZER_V2_CATEGORY_COUNTS,
  OPTIMIZER_V2_CATEGORY_LABEL_KEYS,
  OPTIMIZER_V2_CATEGORY_ORDER,
  OPTIMIZER_V2_ITEMS,
  buildOptimizerV2States,
  optimizerV2ApplyName,
  optimizerV2Recommendations,
  optimizerV2RestoreNames,
  optimizerV2ScanNames,
  type OptimizerV2Category,
  type OptimizerV2Item,
  type OptimizerV2ItemState,
  type OptimizerV2Risk,
} from "@/config/system-optimizer-v2";

/** 首次进入的风险确认是否已确认（localStorage，确认一次后不再弹） */
const NOTICE_KEY = "system_optimizer_v2_notice_agreed";
/** 推荐区最多展示几项 */
const RECOMMEND_LIMIT = 15;
/** 左侧导航的「全部」伪分类 */
const ALL_CATEGORY = "all";
type CategoryFilter = OptimizerV2Category | typeof ALL_CATEGORY;

type TFunc = (key: string, options?: Record<string, unknown>) => string;

const RISK_SCHEME: Record<OptimizerV2Risk, string> = {
  low: "green",
  medium: "orange",
  high: "red",
};

/** 初始状态：开关全关，下拉用默认档位。后端扫描成功后整体覆盖。 */
function initialStates(): Record<string, OptimizerV2ItemState> {
  const out: Record<string, OptimizerV2ItemState> = {};
  for (const item of OPTIMIZER_V2_ITEMS) {
    out[item.id] = item.type === "select" ? (item.defaultSelectValue ?? "") : false;
  }
  return out;
}

/** 复制到剪贴板：优先用 Clipboard API，失败退回临时 textarea + execCommand */
async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

interface ReportInput {
  t: TFunc;
  total: number;
  baseline: number | null;
  applied: number;
  scanned: boolean;
  generatedAt: string;
  riskCounts: Record<OptimizerV2Risk, number>;
  rebootCount: number;
  categoryCounts: Record<OptimizerV2Category, number>;
  appliedItems: OptimizerV2Item[];
  titleOf: (item: OptimizerV2Item) => string;
}

/** 生成纯文本报告：改前/改后项数、风险分布、分类分布、已应用项清单 */
function buildReport(input: ReportInput): string {
  const { t } = input;
  const lines: string[] = [];
  lines.push("===== " + t("page.title") + " =====");
  lines.push(t("page.reportGeneratedAt") + ": " + input.generatedAt);
  lines.push(
    t("page.reportSource") +
      ": " +
      (input.scanned ? t("page.reportSourceScan") : t("page.reportSourceConfig")),
  );
  lines.push("");
  lines.push("[" + t("page.reportTotal") + "] " + input.total);
  lines.push(
    "[" + t("page.reportBefore") + "] " + (input.baseline === null ? t("page.neverScanned") : input.baseline),
  );
  lines.push("[" + t("page.reportAfter") + "] " + input.applied);
  lines.push("[" + t("page.reportPending") + "] " + Math.max(0, input.total - input.applied));
  lines.push("");
  lines.push(
    "[" +
      t("page.reportRiskDist") +
      "] " +
      t("risk.low") +
      " " +
      input.riskCounts.low +
      " / " +
      t("risk.medium") +
      " " +
      input.riskCounts.medium +
      " / " +
      t("risk.high") +
      " " +
      input.riskCounts.high,
  );
  lines.push("[" + t("page.reportReboot") + "] " + input.rebootCount);
  lines.push("");
  lines.push("[" + t("page.reportCategories") + "]");
  for (const cat of OPTIMIZER_V2_CATEGORY_ORDER) {
    lines.push("  " + t(OPTIMIZER_V2_CATEGORY_LABEL_KEYS[cat]) + ": " + input.categoryCounts[cat]);
  }
  lines.push("");
  lines.push("[" + t("page.reportAppliedList") + "] " + input.appliedItems.length);
  if (input.appliedItems.length === 0) {
    lines.push("  -");
  } else {
    for (const item of input.appliedItems) {
      lines.push("  - " + input.titleOf(item) + " (" + item.risk + ")");
    }
  }
  return lines.join("\n");
}

// ============ 模块级 memo 卡片：父组件重渲染时不会反复卸载重挂 ============

interface ItemCardProps {
  item: OptimizerV2Item;
  title: string;
  desc: string;
  riskLabel: string;
  riskNote: string;
  rebootLabel: string;
  appliedLabel: string;
  selected: boolean;
  applied: boolean;
  selectValue: string;
  optionLabels: Record<string, string>;
  onToggle: (id: string) => void;
  onSelectChange: (id: string, value: string) => void;
  activeColor: string;
  headingColor: string;
  subTextColor: string;
  cardBg: string;
  cardBorder: string;
}

const ItemCard = memo(function ItemCard({
  item,
  title,
  desc,
  riskLabel,
  riskNote,
  rebootLabel,
  appliedLabel,
  selected,
  applied,
  selectValue,
  optionLabels,
  onToggle,
  onSelectChange,
  activeColor,
  headingColor,
  subTextColor,
  cardBg,
  cardBorder,
}: ItemCardProps) {
  return (
    <Box
      position="relative"
      bg={cardBg}
      borderWidth="1px"
      borderColor={selected ? activeColor : cardBorder}
      borderRadius="xl"
      p={3}
      pr={4}
      cursor="pointer"
      tabIndex={0}
      role="button"
      aria-pressed={selected}
      transition="border-color 0.15s ease, box-shadow 0.15s ease"
      boxShadow={selected ? "0 0 0 1px " + activeColor : "none"}
      onClick={() => onToggle(item.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggle(item.id);
        }
      }}
      _hover={{ borderColor: activeColor }}
    >
      {/* 需要重启才生效的角标 */}
      {item.requiresReboot ? (
        <Badge
          position="absolute"
          top={0}
          right={0}
          fontSize="0.5625rem"
          colorScheme="purple"
          variant="solid"
          borderTopRightRadius="xl"
          borderBottomLeftRadius="md"
          px={2}
          py={0.5}
        >
          {rebootLabel}
        </Badge>
      ) : null}

      <HStack align="start" spacing={2.5} pr={item.requiresReboot ? 10 : 0}>
        <Checkbox
          isChecked={selected}
          isReadOnly
          pointerEvents="none"
          tabIndex={-1}
          mt={0.5}
          colorScheme="blue"
          aria-hidden
        />
        <Box minW={0} flex={1}>
          <HStack spacing={2} align="center" flexWrap="wrap" rowGap={1}>
            <Text color={headingColor} fontSize="sm" fontWeight="bold" noOfLines={1}>
              {title}
            </Text>
            {applied ? (
              <Badge fontSize="0.5625rem" colorScheme="green" variant="subtle" borderRadius="full">
                {appliedLabel}
              </Badge>
            ) : null}
          </HStack>
          <Text color={subTextColor} fontSize="xs" mt={1} noOfLines={2}>
            {desc}
          </Text>
          <HStack spacing={2} mt={2} align="center">
            <Badge
              fontSize="0.5625rem"
              colorScheme={RISK_SCHEME[item.risk]}
              variant="subtle"
              borderRadius="full"
              flexShrink={0}
            >
              {riskLabel}
            </Badge>
            <Text fontSize="0.625rem" color={subTextColor} noOfLines={1} title={riskNote}>
              {riskNote}
            </Text>
          </HStack>
          {item.type === "select" ? (
            <Box mt={2} onClick={(e) => e.stopPropagation()}>
              {/* 用内置下拉：原生/组件库 Select 的弹出列表与全站主题不搭（用户点名要求统一） */}
              <CustomSelect
                value={selectValue}
                onChange={(v) => onSelectChange(item.id, v)}
                options={(item.options ?? []).map((opt) => ({
                  value: opt.value,
                  label: optionLabels[opt.value] ?? opt.value,
                }))}
                width="min(11rem, 100%)"
                aria-label={title}
              />
            </Box>
          ) : null}
        </Box>
      </HStack>
    </Box>
  );
});

// ============ v2 语言包加载：按需挂到 i18next 的 v2 命名空间 ============

function useV2Text(): { t: TFunc; ready: boolean; failed: boolean } {
  const { i18n: i18nInstance } = useTranslation();
  const [loadedLang, setLoadedLang] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = (lang?: string) => {
      ensureV2Namespace(lang)
        .then((ok) => {
          if (!alive) return;
          if (ok) {
            setFailed(false);
            setLoadedLang(lang || i18nInstance.language || "zh");
          } else {
            setFailed(true);
          }
        })
        .catch(() => {
          if (alive) setFailed(true);
        });
    };
    load(i18nInstance.language);
    const onChange = (lng: string) => load(lng);
    i18nInstance.on("languageChanged", onChange);
    return () => {
      alive = false;
      i18nInstance.off("languageChanged", onChange);
    };
  }, [i18nInstance]);

  const t = useCallback<TFunc>(
    (key, options) => i18nInstance.t(key, { ns: V2_NAMESPACE, ...(options ?? {}) }) as string,
    // loadedLang 参与依赖：语言包挂上之后重新生成 t，确保拿到的是新文案
    [i18nInstance, loadedLang],
  );

  return { t, ready: loadedLang !== null, failed };
}

// ============ 页面 ============

export default function SystemOptimizerV2Page({ headerExtra }: { headerExtra?: ReactNode }) {
  const navigate = useNavigate();
  const toast = useDynamicIsland("sparkles");
  const { getActiveColor, getHoverColor, getContrastTextColor } = useThemeColor();
  const adaptiveTitle = useAdaptiveTextColor();
  const { t, ready, failed } = useV2Text();

  const headingColor = useColorModeValue("gray.900", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#9ca3af");
  const cardBg = useColorModeValue("white", "#111111");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const activeColor = getActiveColor();
  const contrastText = getContrastTextColor();
  const hoverBg = getHoverColor(false);

  const [activeCategory, setActiveCategory] = useState<CategoryFilter>(ALL_CATEGORY);
  const [states, setStates] = useState<Record<string, OptimizerV2ItemState>>(initialStates);
  const [appliedMap, setAppliedMap] = useState<Record<string, boolean>>({});
  const [appliedCount, setAppliedCount] = useState(0);
  const [scanned, setScanned] = useState(false);
  const [scanFailed, setScanFailed] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [lastScanAt, setLastScanAt] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [pendingHigh, setPendingHigh] = useState<{
    /** 本次要应用的全部项（含非高风险项） */
    all: OptimizerV2Item[];
    /** 其中属于高风险、需要二次确认的项 */
    high: OptimizerV2Item[];
  } | null>(null);
  const [report, setReport] = useState<string | null>(null);

  // 本次进入页面第一次扫描到的已应用数，作为报告里的「改前」
  const baselineRef = useRef<number | null>(null);

  const total = OPTIMIZER_V2_ITEMS.length;
  const riskCounts = useMemo(() => {
    const counts: Record<OptimizerV2Risk, number> = { low: 0, medium: 0, high: 0 };
    for (const item of OPTIMIZER_V2_ITEMS) counts[item.risk] += 1;
    return counts;
  }, []);
  const rebootCount = useMemo(
    () => OPTIMIZER_V2_ITEMS.filter((item) => item.requiresReboot === true).length,
    [],
  );

  const titleOf = useCallback((item: OptimizerV2Item) => t(item.titleKey), [t]);

  // 扫描注册表真实状态（复用 1.0 页面在用的后端命令）
  // 返回本次扫描的结果：报告要用「刚扫出来的」数据，不能读上一次的 state
  const runScan = useCallback(
    async (
      silent: boolean,
    ): Promise<{ applied: Record<string, boolean>; appliedCount: number } | null> => {
      setScanning(true);
      try {
        const results = await invoke<{ name: string; applied: boolean }[]>("scan_registry_tweaks", {
          names: optimizerV2ScanNames(),
        });
        const next = buildOptimizerV2States(results ?? []);
        setStates(next.states);
        setAppliedMap(next.applied);
        setAppliedCount(next.appliedCount);
        setScanned(true);
        setScanFailed(false);
        if (baselineRef.current === null) baselineRef.current = next.appliedCount;
        setLastScanAt(new Date().toLocaleTimeString());
        if (!silent) {
          toast({
            title: t("page.scanDone", { applied: next.appliedCount, total }),
            status: "success",
            duration: 2500,
            isClosable: true,
          });
        }
        return { applied: next.applied, appliedCount: next.appliedCount };
      } catch (err) {
        setScanFailed(true);
        if (!silent) {
          toast({
            title: t("page.scanFailed", { error: String(err) }),
            status: "error",
            duration: 4000,
            isClosable: true,
          });
        }
        return null;
      } finally {
        setScanning(false);
      }
    },
    [toast, t, total],
  );

  // 进页面先扫一次
  useEffect(() => {
    void runScan(true);
  }, [runScan]);

  // 首次进入弹风险确认
  useEffect(() => {
    try {
      if (localStorage.getItem(NOTICE_KEY) !== "1") setNoticeOpen(true);
    } catch {
      setNoticeOpen(true);
    }
  }, []);

  const confirmNotice = useCallback(() => {
    try {
      localStorage.setItem(NOTICE_KEY, "1");
    } catch {}
    setNoticeOpen(false);
  }, []);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const changeSelectValue = useCallback((id: string, value: string) => {
    setStates((prev) => ({ ...prev, [id]: value }));
  }, []);

  const selectedItems = useMemo(
    () => OPTIMIZER_V2_ITEMS.filter((item) => selected.has(item.id)),
    [selected],
  );

  // 真正下发：批量应用
  const applyItems = useCallback(
    async (items: OptimizerV2Item[]) => {
      if (items.length === 0) {
        toast({ title: t("page.nothingSelected"), status: "warning", duration: 2500, isClosable: true });
        return;
      }
      setBusy(true);
      try {
        const names = items.map((item) => optimizerV2ApplyName(item, states[item.id]));
        const rawRes = await invoke<unknown>("batch_apply_registry_tweaks", { names });
        const tracker = createBatchSuccessTracker(rawRes);
        const okCount = names.filter((n) => tracker.isNameSucceeded(n)).length;
        const failCount = names.length - okCount;
        const reboot = items.filter((item) => item.requiresReboot === true).length;
        setSelected(new Set());
        await runScan(true);
        toast({
          title: t("page.applyDone", { count: failCount > 0 ? okCount : items.length }),
          description: failCount > 0
            ? (tracker.message || undefined)
            : reboot > 0
              ? t("page.rebootNotice", { count: reboot })
              : undefined,
          status: failCount > 0 ? "warning" : "success",
          duration: failCount > 0 ? 5000 : 3500,
          isClosable: true,
        });
      } catch (err) {
        toast({
          title: t("page.applyFailed", { error: String(err) }),
          status: "error",
          duration: 4000,
          isClosable: true,
        });
      } finally {
        setBusy(false);
      }
    },
    [runScan, states, t, toast],
  );

  // 应用已选：高风险项先走二次确认
  const handleApplySelected = useCallback(() => {
    if (selectedItems.length === 0) {
      toast({ title: t("page.nothingSelected"), status: "warning", duration: 2500, isClosable: true });
      return;
    }
    const highRisk = selectedItems.filter((item) => item.risk === "high");
    if (highRisk.length > 0) {
      setPendingHigh({ all: selectedItems, high: highRisk });
      return;
    }
    void applyItems(selectedItems);
  }, [applyItems, selectedItems, t, toast]);

  // 恢复已应用
  const handleRestoreApplied = useCallback(async () => {
    const appliedItems = OPTIMIZER_V2_ITEMS.filter((item) => appliedMap[item.id] === true);
    if (appliedItems.length === 0) {
      toast({ title: t("page.nothingApplied"), status: "info", duration: 2500, isClosable: true });
      return;
    }
    setBusy(true);
    try {
      const names = appliedItems.flatMap((item) => optimizerV2RestoreNames(item));
      const rawRes = await invoke<unknown>("batch_restore_registry_tweaks", { names });
      const tracker = createBatchSuccessTracker(rawRes);
      const okItems = appliedItems.filter((item) =>
        optimizerV2RestoreNames(item).every((rn) => tracker.isNameSucceeded(rn)),
      ).length;
      const failItems = appliedItems.length - okItems;
      await runScan(true);
      toast({
        title: t("page.restoreDone", { count: failItems > 0 ? okItems : appliedItems.length }),
        description: failItems > 0 ? (tracker.message || undefined) : undefined,
        status: failItems > 0 ? "warning" : "success",
        duration: failItems > 0 ? 5000 : 3000,
        isClosable: true,
      });
    } catch (err) {
      toast({
        title: t("page.restoreFailed", { error: String(err) }),
        status: "error",
        duration: 4000,
        isClosable: true,
      });
    } finally {
      setBusy(false);
    }
  }, [appliedMap, runScan, t, toast]);

  // 生成报告：先扫一次真实状态再拼文本
  const handleGenerateReport = useCallback(async () => {
    setReportBusy(true);
    try {
      // 生成前先扫一次：报告要反映点按钮这一刻的真实状态
      const fresh = await runScan(true);
      const appliedNow = fresh ? fresh.applied : appliedMap;
      const appliedCountNow = fresh ? fresh.appliedCount : appliedCount;
      const appliedItems = OPTIMIZER_V2_ITEMS.filter((item) => appliedNow[item.id] === true);
      const text = buildReport({
        t,
        total,
        baseline: baselineRef.current,
        applied: appliedCountNow,
        scanned: fresh !== null,
        generatedAt: new Date().toLocaleString(),
        riskCounts,
        rebootCount,
        categoryCounts: OPTIMIZER_V2_CATEGORY_COUNTS,
        appliedItems,
        titleOf,
      });
      setReport(text);
    } finally {
      setReportBusy(false);
    }
  }, [appliedCount, appliedMap, rebootCount, riskCounts, runScan, t, titleOf, total]);

  const copyReport = useCallback(async () => {
    if (!report) return;
    const ok = await copyToClipboard(report);
    toast({
      title: ok ? t("page.reportCopied") : t("page.reportCopy"),
      status: ok ? "success" : "warning",
      duration: 2000,
      isClosable: true,
    });
  }, [report, t, toast]);

  const itemsByCategory = useMemo(() => {
    const map: Record<string, OptimizerV2Item[]> = {};
    for (const cat of OPTIMIZER_V2_CATEGORY_ORDER) map[cat] = [];
    for (const item of OPTIMIZER_V2_ITEMS) map[item.category].push(item);
    return map;
  }, []);

  const visibleItems = useMemo(
    () => (activeCategory === ALL_CATEGORY ? OPTIMIZER_V2_ITEMS : itemsByCategory[activeCategory]),
    [activeCategory, itemsByCategory],
  );

  // 推荐区：低风险 + 不需要重启，当前分类下最多 15 个（全部视图直接用配置表给的候选）
  const recommended = useMemo(() => {
    if (activeCategory === ALL_CATEGORY) return optimizerV2Recommendations(RECOMMEND_LIMIT);
    const pool = visibleItems.filter((item) => item.risk === "low" && item.requiresReboot !== true);
    return pool.slice(0, RECOMMEND_LIMIT);
  }, [activeCategory, visibleItems]);

  const selectAllVisible = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of visibleItems) next.add(item.id);
      return next;
    });
  }, [visibleItems]);

  const selectRecommended = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of recommended) next.add(item.id);
      return next;
    });
  }, [recommended]);

  const navEntries = useMemo(() => {
    const entries: { key: CategoryFilter; label: string; count: number }[] = [
      { key: ALL_CATEGORY, label: t("page.allCategories"), count: total },
    ];
    for (const cat of OPTIMIZER_V2_CATEGORY_ORDER) {
      entries.push({
        key: cat,
        label: t(OPTIMIZER_V2_CATEGORY_LABEL_KEYS[cat]),
        count: OPTIMIZER_V2_CATEGORY_COUNTS[cat],
      });
    }
    return entries;
  }, [t, total]);

  const optionLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const item of OPTIMIZER_V2_ITEMS) {
      if (item.type !== "select") continue;
      for (const opt of item.options ?? []) labels[opt.value] = t(opt.labelKey);
    }
    return labels;
  }, [t]);

  if (!ready) {
    return (
      <Box pt={8}>
        <Flex minH="20rem" align="center" justify="center" direction="column" gap={3}>
          {failed ? null : <Spinner size="xl" color={activeColor} thickness="3px" />}
          <Text color={subTextColor} fontSize="sm">
            {failed ? t("page.copyLoadFailed") : t("optimization.memoryCleanup.loading")}
          </Text>
        </Flex>
      </Box>
    );
  }

  const activeLabel =
    activeCategory === ALL_CATEGORY
      ? t("page.allCategories")
      : t(OPTIMIZER_V2_CATEGORY_LABEL_KEYS[activeCategory]);

  return (
    <Box pt={8}>
      <VStack align="stretch" spacing={5}>
        {/* 顶部操作条 */}
        <Flex
          w="full"
          justify="space-between"
          align={{ base: "start", md: "center" }}
          direction={{ base: "column", md: "row" }}
          gap={3}
        >
          <HStack spacing={3} align="start">
            <IconButton
              aria-label={t("page.back")}
              icon={<ArrowLeft size={20} />}
              variant="ghost"
              onClick={() => navigate("/optimization")}
              color={headingColor}
            />
            <Box>
              {/* 标题行：headerExtra（经典 | 2.0 切换）紧跟在标题右侧，间距沿用外层的 spacing={3} */}
              <HStack spacing={3} align="center">
                <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                  {t("page.title")}
                </Heading>
                {headerExtra}
              </HStack>
              <Text fontSize="xs" color={subTextColor} mt={1} maxW="36rem">
                {t("page.subtitle")}
              </Text>
            </Box>
          </HStack>
          <HStack spacing={2} flexWrap="wrap" rowGap={2} justify="flex-end">
            <Button
              size="sm"
              variant="outline"
              leftIcon={<RefreshCw size={15} />}
              onClick={() => void runScan(false)}
              isLoading={scanning}
              loadingText={t("page.scanning")}
              sx={{ borderColor: activeColor, color: activeColor, _hover: { bg: hoverBg } }}
            >
              {t("page.scan")}
            </Button>
            <Button
              size="sm"
              bg={activeColor}
              color={contrastText}
              _hover={{ opacity: 0.9 }}
              _active={{ transform: "scale(0.97)" }}
              onClick={handleApplySelected}
              isLoading={busy}
              loadingText={t("page.working")}
              isDisabled={selected.size === 0}
            >
              {t("page.applySelected", { count: selected.size })}
            </Button>
            <Button
              size="sm"
              variant="outline"
              leftIcon={<RotateCcw size={15} />}
              onClick={() => void handleRestoreApplied()}
              isLoading={busy}
              loadingText={t("page.working")}
              isDisabled={appliedCount === 0}
              sx={{ borderColor: activeColor, color: activeColor, _hover: { bg: hoverBg } }}
            >
              {t("page.restoreApplied")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              leftIcon={<FileText size={15} />}
              onClick={() => void handleGenerateReport()}
              isLoading={reportBusy}
              loadingText={t("page.working")}
              sx={{ borderColor: activeColor, color: activeColor, _hover: { bg: hoverBg } }}
            >
              {t("page.generateReport")}
            </Button>
          </HStack>
        </Flex>

        {/* 扫描状态条 */}
        <HStack
          spacing={3}
          flexWrap="wrap"
          rowGap={2}
          px={4}
          py={2.5}
          borderRadius="xl"
          borderWidth="1px"
          borderColor={cardBorder}
          bg={cardBg}
        >
          <Badge
            colorScheme={scanned ? "green" : scanFailed ? "orange" : "gray"}
            variant="subtle"
            borderRadius="full"
            px={2}
          >
            {scanned && lastScanAt ? t("page.lastScan", { time: lastScanAt }) : t("page.neverScanned")}
          </Badge>
          <Text fontSize="xs" color={headingColor}>
            {t("page.appliedSummary", { applied: appliedCount, total })}
          </Text>
          <Text fontSize="xs" color={subTextColor}>
            {t("page.selectedCount", { count: selected.size })}
          </Text>
          {scanFailed ? (
            <Text fontSize="xs" color="orange.400">
              {t("page.notScannedHint")}
            </Text>
          ) : null}
        </HStack>

        {/* 首屏推荐区 */}
        <Box w="full" p={4} borderRadius="2xl" borderWidth="1px" borderColor={cardBorder} bg={cardBg}>
          <Flex justify="space-between" align="center" mb={3} gap={2} direction={{ base: "column", md: "row" }}>
            <HStack spacing={2} align="center" flexWrap="wrap" rowGap={1}>
              <Sparkles size={16} color={activeColor} />
              <Text fontWeight="bold" fontSize="sm" color={headingColor}>
                {t("page.recommendTitle")}
              </Text>
              <Text fontSize="xs" color={subTextColor}>
                {t("page.recommendHint", { limit: RECOMMEND_LIMIT })}
              </Text>
            </HStack>
            <Button
              size="xs"
              variant="ghost"
              color={activeColor}
              onClick={selectRecommended}
              isDisabled={recommended.length === 0}
            >
              {t("page.recommendAddAll")}
            </Button>
          </Flex>
          {recommended.length === 0 ? (
            <Text fontSize="xs" color={subTextColor}>
              {t("page.recommendEmpty")}
            </Text>
          ) : (
            <HStack spacing={2} flexWrap="wrap" rowGap={2}>
              {recommended.map((item) => {
                const isOn = selected.has(item.id);
                return (
                  <Box
                    key={item.id}
                    as="button"
                    type="button"
                    onClick={() => toggleSelect(item.id)}
                    px={3}
                    py={1.5}
                    borderRadius="full"
                    borderWidth="1px"
                    borderColor={isOn ? activeColor : cardBorder}
                    bg={isOn ? hoverBg : "transparent"}
                    color={headingColor}
                    fontSize="xs"
                    fontWeight={isOn ? "semibold" : "normal"}
                    _hover={{ borderColor: activeColor }}
                  >
                    {t(item.titleKey)}
                  </Box>
                );
              })}
            </HStack>
          )}
        </Box>

        {/* 左分类导航 + 右内容区 */}
        <Flex gap={5} align="flex-start" direction={{ base: "column", lg: "row" }} w="full">
          <Box
            as="nav"
            w={{ base: "full", lg: "220px" }}
            flexShrink={0}
            position={{ lg: "sticky" }}
            top={{ lg: 4 }}
          >
            <VStack
              align="stretch"
              spacing={1}
              p={2}
              borderRadius="2xl"
              borderWidth="1px"
              borderColor={cardBorder}
              bg={cardBg}
            >
              {navEntries.map((entry) => {
                const isActive = entry.key === activeCategory;
                return (
                  <Box
                    key={entry.key}
                    as="button"
                    type="button"
                    onClick={() => setActiveCategory(entry.key)}
                    px={3}
                    py={2}
                    borderRadius="lg"
                    textAlign="left"
                    bg={isActive ? activeColor : "transparent"}
                    color={isActive ? contrastText : headingColor}
                    _hover={{ bg: isActive ? activeColor : hoverBg }}
                    transition="background 0.15s ease"
                  >
                    <Flex justify="space-between" align="center" gap={2}>
                      <Text fontSize="sm" fontWeight={isActive ? "semibold" : "normal"} noOfLines={1}>
                        {entry.label}
                      </Text>
                      <Text fontSize="xs" opacity={0.7}>
                        {entry.count}
                      </Text>
                    </Flex>
                  </Box>
                );
              })}
            </VStack>
          </Box>

          <Box flex={1} minW={0} w="full">
            <Flex justify="space-between" align="center" mb={3} gap={2} flexWrap="wrap" rowGap={2}>
              <HStack spacing={2} align="center">
                <Heading size="md" color={headingColor}>
                  {activeLabel}
                </Heading>
                <Badge variant="subtle" borderRadius="full" px={2} fontSize="0.625rem">
                  {t("page.itemUnit", { count: visibleItems.length })}
                </Badge>
              </HStack>
              <HStack spacing={2}>
                <Button size="xs" variant="ghost" color={activeColor} onClick={selectAllVisible}>
                  {t("page.selectAll")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  color={subTextColor}
                  onClick={() => setSelected(new Set())}
                  isDisabled={selected.size === 0}
                >
                  {t("page.clearSelection")}
                </Button>
              </HStack>
            </Flex>

            {visibleItems.length === 0 ? (
              <Text fontSize="sm" color={subTextColor} py={8}>
                {t("page.emptyCategory")}
              </Text>
            ) : (
              <SimpleGrid columns={{ base: 1, md: 2, xl: 3 }} spacing={3}>
                {visibleItems.map((item) => (
                  <ItemCard
                    key={item.id}
                    item={item}
                    title={t(item.titleKey)}
                    desc={t(item.descKey)}
                    riskLabel={t("risk." + item.risk)}
                    riskNote={item.riskNoteKey ? t(item.riskNoteKey) : ""}
                    rebootLabel={t("page.rebootBadge")}
                    appliedLabel={t("page.appliedBadge")}
                    selected={selected.has(item.id)}
                    applied={appliedMap[item.id] === true}
                    selectValue={typeof states[item.id] === "string" ? (states[item.id] as string) : ""}
                    optionLabels={optionLabels}
                    onToggle={toggleSelect}
                    onSelectChange={changeSelectValue}
                    activeColor={activeColor}
                    headingColor={headingColor}
                    subTextColor={subTextColor}
                    cardBg={cardBg}
                    cardBorder={cardBorder}
                  />
                ))}
              </SimpleGrid>
            )}
          </Box>
        </Flex>
      </VStack>

      {/* 首次进入的风险确认（确认后写 localStorage，不再弹） */}
      <Modal isOpen={noticeOpen} onClose={confirmNotice} isCentered size="md">
        <ModalOverlay />
        <ModalContent borderRadius="2xl">
          <ModalHeader fontSize="md">{t("page.riskConfirmTitle")}</ModalHeader>
          <ModalBody>
            <Text fontSize="sm" color={subTextColor}>
              {t("page.riskConfirmBody")}
            </Text>
          </ModalBody>
          <ModalFooter>
            <Button
              size="sm"
              bg={activeColor}
              color={contrastText}
              _hover={{ opacity: 0.9 }}
              onClick={confirmNotice}
            >
              {t("page.riskConfirmOk")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* 高风险项二次确认 */}
      <Modal isOpen={pendingHigh !== null} onClose={() => setPendingHigh(null)} isCentered size="md">
        <ModalOverlay />
        <ModalContent borderRadius="2xl">
          <ModalHeader fontSize="md" color="red.400">
            {t("page.highRiskTitle")}
          </ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Text fontSize="sm" color={subTextColor} mb={3}>
              {t("page.highRiskBody", { count: pendingHigh?.high.length ?? 0 })}
            </Text>
            <VStack align="stretch" spacing={1.5} maxH="16rem" overflowY="auto">
              {(pendingHigh?.high ?? []).map((item) => (
                <Box
                  key={item.id}
                  p={2}
                  borderRadius="md"
                  borderWidth="1px"
                  borderColor="red.500"
                  bg="transparent"
                >
                  <Text fontSize="xs" fontWeight="bold" color={headingColor}>
                    {t(item.titleKey)}
                  </Text>
                  <Text fontSize="0.625rem" color={subTextColor} mt={0.5}>
                    {item.riskNoteKey ? t(item.riskNoteKey) : ""}
                  </Text>
                </Box>
              ))}
            </VStack>
          </ModalBody>
          <ModalFooter gap={2}>
            <Button size="sm" variant="ghost" onClick={() => setPendingHigh(null)}>
              {t("page.cancel")}
            </Button>
            <Button
              size="sm"
              colorScheme="red"
              onClick={() => {
                // 确认后把「本次全部已选项」一起应用，不只是高风险那几项
                const items = pendingHigh?.all ?? [];
                setPendingHigh(null);
                void applyItems(items);
              }}
            >
              {t("page.confirmApply")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* 报告弹窗 */}
      <Modal isOpen={report !== null} onClose={() => setReport(null)} isCentered size="xl">
        <ModalOverlay />
        <ModalContent borderRadius="2xl">
          <ModalHeader fontSize="md">{t("page.reportTitle")}</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Textarea
              value={report ?? ""}
              readOnly
              rows={18}
              fontSize="xs"
              fontFamily="mono"
              resize="vertical"
              borderRadius="lg"
            />
          </ModalBody>
          <ModalFooter gap={2}>
            <Button size="sm" variant="ghost" onClick={() => setReport(null)}>
              {t("page.reportClose")}
            </Button>
            <Button
              size="sm"
              bg={activeColor}
              color={contrastText}
              _hover={{ opacity: 0.9 }}
              onClick={() => void copyReport()}
            >
              {t("page.reportCopy")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
