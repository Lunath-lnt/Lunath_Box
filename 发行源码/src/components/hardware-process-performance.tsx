import {
  Box,
  Button,
  Flex,
  HStack,
  Spinner,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { invoke } from "@tauri-apps/api/core";
import { Activity, ArrowDown, ArrowUp, ArrowUpDown, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import {
  formatByteRate,
  formatProcessMemoryBytes,
  formatProcessPercent,
  normalizeProcessSnapshot,
  sortProcessPerformance,
  type HardwareProcessSnapshot,
  type ProcessSortKey,
  type SortDirection,
} from "@/lib/process-performance";

const REFRESH_INTERVAL_MS = 5000;
const GRID_COLUMNS = "minmax(200px, 1fr) 72px 88px 132px 128px 128px";

function SortButton({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
  align = "left",
}: {
  label: string;
  sortKey: ProcessSortKey;
  activeKey: ProcessSortKey;
  direction: SortDirection;
  onSort: (key: ProcessSortKey) => void;
  align?: "left" | "right";
}) {
  const textColor = useColorModeValue("gray.600", "gray.300");
  const active = sortKey === activeKey;
  const SortIcon = !active ? ArrowUpDown : direction === "asc" ? ArrowUp : ArrowDown;

  return (
    <Button
      variant="unstyled"
      size="xs"
      h="auto"
      minW={0}
      px={1}
      py={1}
      display="flex"
      alignItems="center"
      justifyContent={align === "right" ? "flex-end" : "flex-start"}
      color={active ? "currentColor" : textColor}
      fontWeight={active ? "700" : "600"}
      onClick={() => onSort(sortKey)}
      aria-label={label}
      title={label}
    >
      <HStack spacing={1} minW={0}>
        <Text as="span" fontSize="xs" noOfLines={1}>
          {label}
        </Text>
        <SortIcon size={13} />
      </HStack>
    </Button>
  );
}

function formatSampleTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "--:--:--";
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function HardwareProcessPerformanceContent({
  snapshot,
  loading,
  error,
  sortKey,
  sortDirection,
  onSort,
  onRefresh,
}: {
  snapshot: HardwareProcessSnapshot | null;
  loading: boolean;
  error: string | null;
  sortKey: ProcessSortKey;
  sortDirection: SortDirection;
  onSort: (key: ProcessSortKey) => void;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "gray.400");
  const headerBg = useColorModeValue("gray.50", "whiteAlpha.100");
  const rowHover = useColorModeValue("gray.50", "whiteAlpha.100");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");

  const rows = useMemo(
    () => sortProcessPerformance(snapshot?.processes ?? [], sortKey, sortDirection),
    [snapshot, sortKey, sortDirection],
  );

  return (
    <LiquidGlassCard p={5} data-testid="hardware-process-performance">
      <VStack align="stretch" spacing={4}>
        <Flex justify="space-between" align="center" gap={3} wrap="wrap">
          <HStack spacing={2} minW={0}>
            <Activity size={18} />
            <Text fontSize="md" fontWeight="700" color={textColor}>
              {t("hardware.processPerformance")}
            </Text>
          </HStack>
          <HStack spacing={3} flexShrink={0}>
            {snapshot && (
              <Text fontSize="xs" color={subTextColor} whiteSpace="nowrap">
                {t("hardware.processCount", { count: snapshot.total_process_count })}
                {" · "}
                {t("hardware.processSampleTime", {
                  time: formatSampleTime(snapshot.sampled_at_ms),
                })}
              </Text>
            )}
            <Button
              size="xs"
              variant="outline"
              leftIcon={<RefreshCw size={14} />}
              isLoading={loading}
              loadingText={t("hardware.processLoading")}
              onClick={onRefresh}
            >
              {t("hardware.processRefresh")}
            </Button>
          </HStack>
        </Flex>

        {error && (
          <Flex
            align="center"
            justify="space-between"
            gap={3}
            px={3}
            py={2}
            border="1px solid"
            borderColor="orange.300"
            borderRadius="lg"
            wrap="wrap"
          >
            <Text fontSize="sm" color="orange.300">
              {t("hardware.processRefreshFailed", { message: error })}
            </Text>
            <Button size="xs" variant="outline" onClick={onRefresh}>
              {t("hardware.processRetry")}
            </Button>
          </Flex>
        )}

        {!snapshot && loading ? (
          <HStack justify="center" spacing={2} py={8} color={subTextColor}>
            <Spinner size="sm" />
            <Text fontSize="sm">{t("hardware.processLoading")}</Text>
          </HStack>
        ) : !snapshot && error ? null : rows.length === 0 ? (
          <Text fontSize="sm" color={subTextColor} py={6} textAlign="center">
            {t("hardware.processEmpty")}
          </Text>
        ) : (
          <Box
            role="table"
            aria-label={t("hardware.processPerformance")}
            overflowX="auto"
            border="1px solid"
            borderColor={borderColor}
            borderRadius="lg"
          >
            <Box minW="760px">
              <Box
                role="row"
                display="grid"
                gridTemplateColumns={GRID_COLUMNS}
                alignItems="center"
                position="sticky"
                top={0}
                zIndex={1}
                bg={headerBg}
                borderBottom="1px solid"
                borderColor={borderColor}
                px={2}
                py={1}
                color={textColor}
              >
                <SortButton
                  label={t("hardware.processColumnName")}
                  sortKey="name"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                />
                <Text role="columnheader" fontSize="xs" fontWeight="600">
                  {t("hardware.processColumnPid")}
                </Text>
                <SortButton
                  label={t("hardware.processColumnCpu")}
                  sortKey="cpu"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  align="right"
                />
                <SortButton
                  label={t("hardware.processColumnMemory")}
                  sortKey="memory"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  align="right"
                />
                <SortButton
                  label={t("hardware.processColumnDiskRead")}
                  sortKey="diskRead"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  align="right"
                />
                <SortButton
                  label={t("hardware.processColumnDiskWrite")}
                  sortKey="diskWrite"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  align="right"
                />
              </Box>

              <Box maxH="440px" overflowY="auto">
                {rows.map((item) => (
                  <Box
                    key={`${item.pid}-${item.name}`}
                    role="row"
                    display="grid"
                    gridTemplateColumns={GRID_COLUMNS}
                    alignItems="center"
                    minH="42px"
                    px={2}
                    borderBottom="1px solid"
                    borderColor={borderColor}
                    _last={{ borderBottom: "none" }}
                    _hover={{ bg: rowHover }}
                  >
                    <Box role="cell" minW={0} pr={2}>
                      <Text
                        fontSize="sm"
                        color={textColor}
                        fontWeight="500"
                        noOfLines={1}
                        title={item.name}
                      >
                        {item.name}
                      </Text>
                    </Box>
                    <Text role="cell" fontSize="xs" color={subTextColor} fontFamily="mono">
                      {item.pid}
                    </Text>
                    <Text
                      role="cell"
                      fontSize="sm"
                      color={textColor}
                      textAlign="right"
                      style={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      {formatProcessPercent(item.cpu_usage_percent)}
                    </Text>
                    <Text
                      role="cell"
                      fontSize="sm"
                      color={textColor}
                      textAlign="right"
                      style={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      {formatProcessMemoryBytes(item.memory_bytes)}
                    </Text>
                    <Text
                      role="cell"
                      fontSize="sm"
                      color={subTextColor}
                      textAlign="right"
                      style={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      {formatByteRate(item.disk_read_bytes_per_second)}
                    </Text>
                    <Text
                      role="cell"
                      fontSize="sm"
                      color={subTextColor}
                      textAlign="right"
                      style={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      {formatByteRate(item.disk_write_bytes_per_second)}
                    </Text>
                  </Box>
                ))}
              </Box>
            </Box>
          </Box>
        )}
      </VStack>
    </LiquidGlassCard>
  );
}

export default function HardwareProcessPerformance() {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<HardwareProcessSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<ProcessSortKey>("cpu");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  const fetchSnapshot = useCallback(async (showSpinner: boolean) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (showSpinner && mountedRef.current) setLoading(true);
    try {
      const raw = await invoke<unknown>("get_hardware_process_snapshot");
      const normalized = normalizeProcessSnapshot(raw);
      if (!normalized) throw new Error("invalid snapshot payload");
      if (!mountedRef.current) return;
      setSnapshot(normalized);
      setError(null);
    } catch (cause) {
      if (!mountedRef.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void fetchSnapshot(true);

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchSnapshot(false);
      }
    }, REFRESH_INTERVAL_MS);

    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }, [fetchSnapshot]);

  const handleSort = useCallback(
    (nextKey: ProcessSortKey) => {
      if (nextKey === sortKey) {
        setSortDirection((current) => (current === "desc" ? "asc" : "desc"));
      } else {
        setSortKey(nextKey);
        setSortDirection(nextKey === "name" ? "asc" : "desc");
      }
    },
    [sortKey],
  );

  return (
    <HardwareProcessPerformanceContent
      snapshot={snapshot}
      loading={loading}
      error={error}
      sortKey={sortKey}
      sortDirection={sortDirection}
      onSort={handleSort}
      onRefresh={() => {
        setError(null);
        void fetchSnapshot(true);
      }}
    />
  );
}
