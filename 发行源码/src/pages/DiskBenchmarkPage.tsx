/**
 * 磁盘测速：后端在选定分区写一个临时文件，跑顺序写/顺序读/4K 随机读/4K 随机写，
 * 前端每 300ms 拉一次进度快照，结束后展示四项成绩。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, Tooltip, Switch, SimpleGrid, useColorModeValue, useToast, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Wrap, WrapItem } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, HardDrive, RotateCcw, Square, Zap } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface BenchPartition {
  path: string;
  letter: string;
  model: string;
  fileSystem: string;
  totalGb: number;
  freeGb: number;
  removable: boolean;
}

interface BenchResults {
  seqWriteMbps: number;
  seqReadMbps: number;
  randReadIops: number;
  randReadMbps: number;
  randWriteIops: number;
  randWriteMbps: number;
  /** 每次操作延迟分位（微秒） */
  seqWriteP50Us: number;
  seqWriteP99Us: number;
  seqReadP50Us: number;
  seqReadP99Us: number;
  randReadP50Us: number;
  randReadP99Us: number;
  randWriteP50Us: number;
  randWriteP99Us: number;
}

interface BenchConfigView {
  blockSize: number;
  threads: number;
  sweep: boolean;
  slcSeconds: number;
}

interface LevelThroughput {
  blockSize: number;
  threads: number;
  seqWriteMbps: number;
  seqReadMbps: number;
}

interface BenchSnapshot {
  state: string;
  phase: string;
  phaseIndex: number;
  phaseCount: number;
  progress: number;
  speedMbps: number;
  target: string;
  filePath: string;
  elapsedMs: number;
  error: string | null;
  results: BenchResults;
  config: BenchConfigView;
  levels: LevelThroughput[];
  slcSamples: number[];
}

const POLL_MS = 300;
const PHASE_KEYS: Record<string, string> = {
  seq_write: "seqWrite",
  seq_read: "seqRead",
  rand_read: "randRead",
  rand_write: "randWrite",
  levels: "levels",
  slc: "slc",
};

/** 顺序块大小档位（字节） */
const BLOCK_CHOICES = [512, 4096, 65536, 1048576];
/** 并发提交线程档位 */
const THREAD_CHOICES = [1, 4, 8];

function fmtBlock(bytes: number): string {
  if (bytes >= 1048576) return `${bytes / 1048576}M`;
  if (bytes >= 1024) return `${bytes / 1024}K`;
  return `${bytes}B`;
}

function fmt(n: number, digits = 1): string {
  if (!Number.isFinite(n) || n <= 0) return "--";
  return n.toFixed(digits);
}

export default function DiskBenchmarkPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const trackColor = useColorModeValue("gray.100", "whiteAlpha.100");

  const [partitions, setPartitions] = useState<BenchPartition[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [snap, setSnap] = useState<BenchSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 块大小 / 并发线程 / 档位对比 / SLC 衰减都由用户选，默认 1M + 单线程 + 不开对比
  const [blockSize, setBlockSize] = useState<number>(1048576);
  const [threads, setThreads] = useState<number>(1);
  const [sweep, setSweep] = useState<boolean>(false);
  const [slcOn, setSlcOn] = useState<boolean>(true);
  const pollingRef = useRef<number | null>(null);
  const runningRef = useRef(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  useEffect(() => {
    invoke<BenchPartition[]>("list_disk_bench_partitions")
      .then((list) => {
        setPartitions(list);
        const fixed = list.find((p) => !p.removable);
        if (fixed) setSelected(fixed.path);
      })
      .catch((err) => {
        console.error("list partitions failed:", err);
        setError(String(err));
      });
  }, []);

  const stopPolling = useCallback(() => {
    if (pollingRef.current !== null) {
      window.clearInterval(pollingRef.current);
      pollingRef.current = null;
    }
  }, []);

  const poll = useCallback(() => {
    stopPolling();
    pollingRef.current = window.setInterval(() => {
      invoke<BenchSnapshot>("get_disk_benchmark_state")
        .then((s) => {
          setSnap(s);
          if (s.state !== "running") stopPolling();
        })
        .catch((err) => {
          console.error("get bench state failed:", err);
          stopPolling();
        });
    }, POLL_MS);
  }, [stopPolling]);

  const start = useCallback(async () => {
    if (!selected) return;
    setError(null);
    try {
      await invoke("start_disk_benchmark", {
        path: selected,
        blockSize,
        threads,
        sweep,
        // SLC 衰减默认采样 30 秒，关掉就传 0（后端会跳过该阶段）
        slcSeconds: slcOn ? 30 : 0,
      });
      invoke<BenchSnapshot>("get_disk_benchmark_state").then(setSnap).catch(() => {});
      poll();
    } catch (err) {
      console.error("start disk benchmark failed:", err);
      setError(String(err));
    }
  }, [selected, blockSize, threads, sweep, slcOn, poll]);

  const cancel = useCallback(async () => {
    try {
      await invoke("cancel_disk_benchmark");
    } catch (err) {
      console.error("cancel disk benchmark failed:", err);
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const running = snap?.state === "running";
  useEffect(() => { runningRef.current = running; }, [running]);
  useEffect(() => () => {
    if (runningRef.current) {
      toast({
        title: t("diskBenchmark.bgRunning"),
        description: t("diskBenchmark.bgRunningDesc"),
        status: "info",
        duration: 4500,
        isClosable: true,
      });
    }
  }, [toast]);
  const stateBadge =
    snap?.state === "done"
      ? { text: t("diskBench.done"), scheme: "green" }
      : snap?.state === "cancelled"
        ? { text: t("diskBench.cancelled"), scheme: "orange" }
        : snap?.state === "failed"
          ? { text: t("diskBench.failed"), scheme: "red" }
          : running
            ? { text: t("diskBench.running"), scheme: "blue" }
            : { text: t("diskBench.idle"), scheme: "gray" };

  const results = snap?.results;
  const phaseLabel = snap && PHASE_KEYS[snap.phase] ? t(`diskBench.${PHASE_KEYS[snap.phase]}`) : "";

  const scoreCards = [
    { key: "seqWrite", title: t("diskBench.seqWrite"), unit: "MB/s", value: results ? fmt(results.seqWriteMbps) : "--", sub: results ? `${fmt(results.seqWriteMbps * 8 / 1024, 2)} Gb/s` : "" },
    { key: "seqRead", title: t("diskBench.seqRead"), unit: "MB/s", value: results ? fmt(results.seqReadMbps) : "--", sub: t("diskBench.cachedReadHint") },
    { key: "randRead", title: t("diskBench.randRead"), unit: "IOPS", value: results ? fmt(results.randReadIops, 0) : "--", sub: results ? `${fmt(results.randReadMbps)} MB/s` : "" },
    { key: "randWrite", title: t("diskBench.randWrite"), unit: "IOPS", value: results ? fmt(results.randWriteIops, 0) : "--", sub: results ? `${fmt(results.randWriteMbps)} MB/s` : "" },
  ];

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <HardDrive color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("diskBench.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={stateBadge.scheme}>
              {stateBadge.text}
            </Badge>
            {running ? (
              <Button size="sm" leftIcon={<Square size={13} />} variant="outline" onClick={cancel}>
                {t("diskBench.cancel")}
              </Button>
            ) : (
              <Button
                size="sm"
                leftIcon={<Zap size={13} />}
                colorScheme="blue"
                isDisabled={!selected || partitions.length === 0}
                onClick={() => setConfirmOpen(true)}
              >
                {results ? t("diskBench.retest") : t("diskBench.start")}
              </Button>
            )}
          </HStack>
        </HStack>

        <VStack align="stretch" spacing={2}>
          <Text fontSize="xs" color={subColor}>
            {t("diskBench.pickPartition")}
          </Text>
          <Wrap gap={2}>
            {partitions.map((p) => {
              const on = p.path === selected;
              return (
                <WrapItem key={p.path}>
                  <Tooltip label={p.removable ? t("diskBench.removableWarn") : p.model}>
                    <Box
                      as="button"
                      onClick={() => !running && setSelected(p.path)}
                      px={3}
                      py={2}
                      borderRadius="lg"
                      borderWidth="1px"
                      borderColor={on ? activeColor : "transparent"}
                      bg={on ? `${activeColor}1A` : trackColor}
                      textAlign="left"
                      cursor={running ? "not-allowed" : "pointer"}
                      transition="background-color 0.15s ease, border-color 0.15s ease"
                    >
                      <HStack spacing={2}>
                        <Text fontWeight="bold" color={mainTextColor}>
                          {p.letter}:
                        </Text>
                        <VStack spacing={0} align="start">
                          <Text fontSize="xs" color={subColor} maxW="min(11.25rem, 100%)" noOfLines={1}>
                            {p.model || p.fileSystem}
                          </Text>
                          <Text fontSize="0.625rem" color={subColor} style={{ fontVariantNumeric: "tabular-nums" }}>
                            {t("diskBench.free")}: {p.freeGb.toFixed(0)} / {p.totalGb.toFixed(0)} GB
                          </Text>
                        </VStack>
                      </HStack>
                    </Box>
                  </Tooltip>
                </WrapItem>
              );
            })}
          </Wrap>
        </VStack>

        <VStack align="stretch" spacing={2}>
          <Text fontSize="xs" color={subColor}>
            {t("diskBench.advancedTitle")}
          </Text>
          <HStack spacing={4} flexWrap="wrap">
            <HStack spacing={2}>
              <Text fontSize="xs" color={subColor}>
                {t("diskBench.blockSize")}
              </Text>
              <CustomSelect
                width="min(6.875rem, 100%)"
                value={String(blockSize)}
                disabled={running}
                onChange={(value) => setBlockSize(Number(value))}
                options={BLOCK_CHOICES.map((b) => ({ value: String(b), label: fmtBlock(b) }))}
                aria-label={t("diskBench.blockSize")}
              />
            </HStack>
            <HStack spacing={2}>
              <Text fontSize="xs" color={subColor}>
                {t("diskBench.threads")}
              </Text>
              <CustomSelect
                width="min(6.25rem, 100%)"
                value={String(threads)}
                disabled={running}
                onChange={(value) => setThreads(Number(value))}
                options={THREAD_CHOICES.map((n) => ({ value: String(n), label: String(n) }))}
                aria-label={t("diskBench.threads")}
              />
            </HStack>
            <HStack spacing={2}>
              <Text fontSize="xs" color={subColor}>
                {t("diskBench.sweep")}
              </Text>
              <Switch
                size="sm"
                isChecked={sweep}
                isDisabled={running}
                onChange={(e) => setSweep(e.target.checked)}
                colorScheme="blue"
              />
            </HStack>
            <HStack spacing={2}>
              <Text fontSize="xs" color={subColor}>
                {t("diskBench.slcDecay")}
              </Text>
              <Switch
                size="sm"
                isChecked={slcOn}
                isDisabled={running}
                onChange={(e) => setSlcOn(e.target.checked)}
                colorScheme="blue"
              />
            </HStack>
          </HStack>
          <Text fontSize="0.625rem" color={subColor}>
            {t("diskBench.advancedHint")}
          </Text>
        </VStack>

        {error && (
          <Text fontSize="sm" color="#E53E3E">
            {error}
          </Text>
        )}
        {running && (
          <Text fontSize="xs" color={subColor}>
            {t("diskBenchmark.bgRunningToast")}
          </Text>
        )}

        {snap && (running || snap.state !== "idle") && (
          <LiquidGlassCard p={4}>
            <VStack align="stretch" spacing={2}>
              <HStack justify="space-between">
                <Text fontSize="sm" fontWeight="semibold" color={mainTextColor}>
                  {running ? phaseLabel : t("diskBench.finished")}
                </Text>
                <Text fontSize="sm" color={activeColor} fontWeight="bold" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {running ? `${fmt(snap.speedMbps)} MB/s` : `${(snap.elapsedMs / 1000).toFixed(1)} s`}
                </Text>
              </HStack>
              <Box h="0.375rem" borderRadius="full" bg={trackColor} overflow="hidden">
                <Box
                  h="100%"
                  w={`${Math.round(Math.max(0, Math.min(1, snap.progress)) * 100)}%`}
                  bg={activeColor}
                  transition="width 0.2s linear"
                />
              </Box>
              <HStack justify="space-between" fontSize="0.625rem" color={subColor}>
                <Text noOfLines={1} title={snap.filePath}>
                  {snap.filePath}
                </Text>
                <Text style={{ fontVariantNumeric: "tabular-nums" }}>
                  {snap.phaseIndex}/{snap.phaseCount}
                </Text>
              </HStack>
              {snap.error && (
                <Text fontSize="xs" color="#E53E3E">
                  {snap.error}
                </Text>
              )}
            </VStack>
          </LiquidGlassCard>
        )}

        <Box display="grid" gridTemplateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }} gap={3}>
          {scoreCards.map((c) => (
            <LiquidGlassCard key={c.key} p={4}>
              <VStack spacing={1} align="start">
                <Text fontSize="xs" color={subColor}>
                  {c.title}
                </Text>
                <HStack spacing={1} align="baseline">
                  <Text
                    fontSize="2xl"
                    fontWeight="bold"
                    color={activeColor}
                    style={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {c.value}
                  </Text>
                  <Text fontSize="xs" color={subColor}>
                    {c.unit}
                  </Text>
                </HStack>
                <Text fontSize="0.625rem" color={subColor} noOfLines={2}>
                  {c.sub}
                </Text>
              </VStack>
            </LiquidGlassCard>
          ))}
        </Box>

        {results && (
          <LiquidGlassCard p={4}>
            <VStack align="stretch" spacing={3}>
              <Text fontSize="sm" fontWeight="semibold" color={mainTextColor}>
                {t("diskBench.latencyTitle")}
              </Text>
              <SimpleGrid columns={{ base: 2, md: 4 }} spacing={3}>
                {[
                  { key: "seqWrite", label: t("diskBench.seqWrite"), p50: results.seqWriteP50Us, p99: results.seqWriteP99Us },
                  { key: "seqRead", label: t("diskBench.seqRead"), p50: results.seqReadP50Us, p99: results.seqReadP99Us },
                  { key: "randRead", label: t("diskBench.randRead"), p50: results.randReadP50Us, p99: results.randReadP99Us },
                  { key: "randWrite", label: t("diskBench.randWrite"), p50: results.randWriteP50Us, p99: results.randWriteP99Us },
                ].map((row) => (
                  <VStack key={row.key} align="start" spacing={0.5}>
                    <Text fontSize="xs" color={subColor}>
                      {row.label}
                    </Text>
                    <Text
                      fontSize="sm"
                      fontWeight="bold"
                      color={mainTextColor}
                      style={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      {t("diskBench.latencyP50")} {fmt(row.p50, 0)} µs
                    </Text>
                    <Text fontSize="sm" color={subColor} style={{ fontVariantNumeric: "tabular-nums" }}>
                      {t("diskBench.latencyP99")} {fmt(row.p99, 0)} µs
                    </Text>
                  </VStack>
                ))}
              </SimpleGrid>
            </VStack>
          </LiquidGlassCard>
        )}

        {snap && snap.levels.length > 0 && (
          <LiquidGlassCard p={4}>
            <VStack align="stretch" spacing={2}>
              <Text fontSize="sm" fontWeight="semibold" color={mainTextColor}>
                {t("diskBench.levelsTitle")}
              </Text>
              <HStack justify="space-between" px={2}>
                <Text fontSize="xs" color={subColor} flex="1">
                  {t("diskBench.levelsBlock")}
                </Text>
                <Text fontSize="xs" color={subColor} w="3rem">
                  {t("diskBench.levelsThreads")}
                </Text>
                <Text fontSize="xs" color={subColor} w="5.625rem" textAlign="right">
                  {t("diskBench.seqWrite")}
                </Text>
                <Text fontSize="xs" color={subColor} w="5.625rem" textAlign="right">
                  {t("diskBench.seqRead")}
                </Text>
              </HStack>
              {snap.levels.map((lv) => (
                <HStack key={`${lv.blockSize}-${lv.threads}`} justify="space-between" px={2} py={1}>
                  <Text fontSize="sm" color={mainTextColor} flex="1">
                    {fmtBlock(lv.blockSize)}
                  </Text>
                  <Text fontSize="sm" color={subColor} w="3rem">
                    {lv.threads}
                  </Text>
                  <Text
                    fontSize="sm"
                    color={mainTextColor}
                    w="5.625rem"
                    textAlign="right"
                    style={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {fmt(lv.seqWriteMbps)}
                  </Text>
                  <Text
                    fontSize="sm"
                    color={mainTextColor}
                    w="5.625rem"
                    textAlign="right"
                    style={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {fmt(lv.seqReadMbps)}
                  </Text>
                </HStack>
              ))}
            </VStack>
          </LiquidGlassCard>
        )}

        {snap && snap.slcSamples.length > 0 && (
          <LiquidGlassCard p={4}>
            <VStack align="stretch" spacing={2}>
              <HStack justify="space-between">
                <Text fontSize="sm" fontWeight="semibold" color={mainTextColor}>
                  {t("diskBench.slcTitle")}
                </Text>
                <Text fontSize="xs" color={subColor}>
                  {t("diskBench.slcHint")}
                </Text>
              </HStack>
              <Box h="5.5rem" display="flex" alignItems="flex-end" gap="3px">
                {snap.slcSamples.map((v, i) => (
                  <Box
                    key={i}
                    flex={1}
                    minW="0.1875rem"
                    h={`${Math.max(4, (v / Math.max(...snap.slcSamples, 1)) * 100)}%`}
                    bg={i === snap.slcSamples.length - 1 ? activeColor : trackColor}
                    borderRadius="2px"
                  />
                ))}
              </Box>
            </VStack>
          </LiquidGlassCard>
        )}

        <HStack spacing={1.5} align="start">
          <Box color={subColor} flexShrink={0} mt="2px">
            <RotateCcw size={12} />
          </Box>
          <Text fontSize="xs" color={subColor}>
            {t("diskBench.note")}
          </Text>
        </HStack>
      </VStack>

      <Modal isOpen={confirmOpen} onClose={() => setConfirmOpen(false)} isCentered size="md">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>{t("diskBench.start")}</ModalHeader>
          <ModalBody>
            <Text fontSize="sm" color={subColor}>{t("diskBench.note")}</Text>
            <Text fontSize="sm" color={subColor} mt={3}>{t("diskBench.advancedHint")}</Text>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="ghost" mr={3} onClick={() => setConfirmOpen(false)}>{t("diskBench.cancel")}</Button>
            <Button size="sm" colorScheme="blue" onClick={() => { setConfirmOpen(false); void start(); }}>{t("diskBench.start")}</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
