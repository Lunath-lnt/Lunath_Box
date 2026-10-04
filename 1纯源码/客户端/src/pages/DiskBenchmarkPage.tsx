/**
 * 磁盘测速：后端在选定分区写一个临时文件，跑顺序写/顺序读/4K 随机读/4K 随机写，
 * 前端每 300ms 拉一次进度快照，结束后展示四项成绩。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, Tooltip, useColorModeValue, Wrap, WrapItem } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, HardDrive, RotateCcw, Square, Zap } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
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
}

const POLL_MS = 300;
const PHASE_KEYS: Record<string, string> = {
  seq_write: "seqWrite",
  seq_read: "seqRead",
  rand_read: "randRead",
  rand_write: "randWrite",
};

function fmt(n: number, digits = 1): string {
  if (!Number.isFinite(n) || n <= 0) return "--";
  return n.toFixed(digits);
}

export default function DiskBenchmarkPage() {
  const { t } = useTranslation();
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
  const pollingRef = useRef<number | null>(null);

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
      await invoke("start_disk_benchmark", { path: selected });
      invoke<BenchSnapshot>("get_disk_benchmark_state").then(setSnap).catch(() => {});
      poll();
    } catch (err) {
      console.error("start disk benchmark failed:", err);
      setError(String(err));
    }
  }, [selected, poll]);

  const cancel = useCallback(async () => {
    try {
      await invoke("cancel_disk_benchmark");
    } catch (err) {
      console.error("cancel disk benchmark failed:", err);
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const running = snap?.state === "running";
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
                onClick={start}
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
                          <Text fontSize="xs" color={subColor} maxW="180px" noOfLines={1}>
                            {p.model || p.fileSystem}
                          </Text>
                          <Text fontSize="10px" color={subColor} style={{ fontVariantNumeric: "tabular-nums" }}>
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

        {error && (
          <Text fontSize="sm" color="#E53E3E">
            {error}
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
              <Box h="6px" borderRadius="full" bg={trackColor} overflow="hidden">
                <Box
                  h="100%"
                  w={`${Math.round(Math.max(0, Math.min(1, snap.progress)) * 100)}%`}
                  bg={activeColor}
                  transition="width 0.2s linear"
                />
              </Box>
              <HStack justify="space-between" fontSize="10px" color={subColor}>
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
                <Text fontSize="10px" color={subColor} noOfLines={2}>
                  {c.sub}
                </Text>
              </VStack>
            </LiquidGlassCard>
          ))}
        </Box>

        <HStack spacing={1.5} align="start">
          <Box color={subColor} flexShrink={0} mt="2px">
            <RotateCcw size={12} />
          </Box>
          <Text fontSize="xs" color={subColor}>
            {t("diskBench.note")}
          </Text>
        </HStack>
      </VStack>
    </Box>
  );
}
