/**
 * 程序内存排行：把 list_running_processes 的工作集内存按程序名合并排序，
 * 找出真正吃内存的应用（同名多进程合并后往往比单进程视图更准）。
 */
import {
  Box,
  Text,
  Heading,
  VStack,
  HStack,
  IconButton,
  Button,
  Input,
  Switch,
  Badge,
  Progress,
  useColorModeValue,
} from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, MemoryStick, RefreshCw } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface RunningProcessInfo {
  name: string;
  pid: number;
  memory_mb: number;
  exe_path: string;
}

interface MemoryData {
  physical_total: number;
  physical_used: number;
  physical_available: number;
}

interface Group {
  name: string;
  totalMb: number;
  count: number;
  pids: number[];
}

const AUTO_MS = 5000;
const SHOW_LIMIT = 30;

function aggKey(name: string): string {
  // 同一程序的多个进程名大小写可能不同，统一按小写归并，展示仍用第一次出现的写法
  return name.toLowerCase();
}

export default function MemoryRankPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const rowBg = useColorModeValue("whiteAlpha.50", "whiteAlpha.100");
  const trackBg = useColorModeValue("gray.200", "whiteAlpha.200");

  const [procs, setProcs] = useState<RunningProcessInfo[]>([]);
  const [mem, setMem] = useState<MemoryData | null>(null);
  const [keyword, setKeyword] = useState("");
  const [merge, setMerge] = useState(true);
  const [auto, setAuto] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const [list, status] = await Promise.all([
        invoke<RunningProcessInfo[]>("list_running_processes"),
        invoke<MemoryData>("get_detailed_memory_status"),
      ]);
      setProcs(list);
      setMem(status);
    } catch (err) {
      console.error("load process memory failed:", err);
      setError(String(err));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!auto) return;
    const id = setInterval(refresh, AUTO_MS);
    return () => clearInterval(id);
  }, [auto, refresh]);

  const rows = useMemo(() => {
    let list: (Group & { single?: boolean })[];
    if (merge) {
      const map = new Map<string, Group>();
      for (const p of procs) {
        const key = aggKey(p.name);
        const cur = map.get(key);
        if (cur) {
          cur.totalMb += p.memory_mb;
          cur.count += 1;
          cur.pids.push(p.pid);
        } else {
          map.set(key, { name: p.name, totalMb: p.memory_mb, count: 1, pids: [p.pid] });
        }
      }
      list = [...map.values()];
    } else {
      list = procs.map((p) => ({ name: p.name, totalMb: p.memory_mb, count: 1, pids: [p.pid], single: true }));
    }
    const kw = keyword.trim().toLowerCase();
    const filtered = kw ? list.filter((g) => g.name.toLowerCase().includes(kw)) : list;
    return filtered.sort((a, b) => b.totalMb - a.totalMb).slice(0, SHOW_LIMIT);
  }, [procs, merge, keyword]);

  const peak = rows.length ? Math.max(...rows.map((r) => r.totalMb)) : 0;
  const sumTop = rows.reduce((acc, r) => acc + r.totalMb, 0);
  const totalMb = mem?.physical_total ?? 0;
  const usedMb = mem?.physical_used ?? 0;
  const usedPercent = totalMb > 0 ? Math.min(100, Math.round((usedMb / totalMb) * 100)) : 0;

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <MemoryStick color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("memoryRank.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={3}>
            <HStack spacing={1.5}>
              <Text fontSize="xs" color={subColor}>
                {t("memoryRank.autoRefresh")}
              </Text>
              <Switch size="sm" isChecked={auto} onChange={(e) => setAuto(e.target.checked)} colorScheme="blue" />
            </HStack>
            <Button size="sm" variant="outline" leftIcon={<RefreshCw size={13} />} isLoading={loading} onClick={refresh}>
              {t("memoryRank.refresh")}
            </Button>
          </HStack>
        </HStack>

        {error && (
          <Text fontSize="sm" color="#E53E3E">
            {error}
          </Text>
        )}

        <LiquidGlassCard p={4}>
          <VStack align="stretch" spacing={2}>
            <HStack justify="space-between">
              <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
                {t("memoryRank.physical")}
              </Text>
              <Text fontSize="xs" color={subColor} style={{ fontVariantNumeric: "tabular-nums" }}>
                {totalMb > 0 ? `${(usedMb / 1024).toFixed(1)} / ${(totalMb / 1024).toFixed(1)} GB · ${usedPercent}%` : "--"}
              </Text>
            </HStack>
            <Progress value={usedPercent} size="sm" borderRadius="full" colorScheme="blue" bg={trackBg} />
            <Text fontSize="xs" color={subColor}>
              {t("memoryRank.topSumHint", { n: rows.length, mb: Math.round(sumTop) })}
            </Text>
          </VStack>
        </LiquidGlassCard>

        <HStack spacing={2} flexWrap="wrap">
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t("memoryRank.searchPlaceholder")}
            size="sm"
            maxW="min(16.25rem, 100%)"
            borderRadius="lg"
            border="1px solid"
            borderColor={borderColor}
            bg={rowBg}
          />
          <HStack spacing={1.5}>
            <Text fontSize="xs" color={subColor}>
              {t("memoryRank.mergeSameName")}
            </Text>
            <Switch size="sm" isChecked={merge} onChange={(e) => setMerge(e.target.checked)} colorScheme="blue" />
          </HStack>
        </HStack>

        <LiquidGlassCard p={3} flex={1}>
          {rows.length === 0 ? (
            <Text fontSize="sm" color={subColor}>
              {t("memoryRank.empty")}
            </Text>
          ) : (
            <VStack align="stretch" spacing={1.5} maxH="100%" overflowY="auto">
              {rows.map((row, i) => (
                <VStack key={`${row.name}-${i}`} align="stretch" spacing={1} px={2.5} py={2} borderRadius="lg" bg={rowBg}>
                  <HStack justify="space-between" spacing={3}>
                    <HStack spacing={2} minW={0}>
                      <Text fontSize="xs" color={subColor} w="1.25rem" textAlign="right">
                        {i + 1}
                      </Text>
                      <Text fontSize="sm" color={mainTextColor} noOfLines={1} flex={1} title={row.name}>
                        {row.name}
                      </Text>
                      {!row.single && row.count > 1 && (
                        <Badge size="sm" colorScheme="gray" variant="subtle">
                          {t("memoryRank.instances", { n: row.count })}
                        </Badge>
                      )}
                    </HStack>
                    <HStack spacing={2}>
                      <Text fontSize="sm" fontWeight="bold" color={mainTextColor} style={{ fontVariantNumeric: "tabular-nums" }}>
                        {row.totalMb >= 1024 ? `${(row.totalMb / 1024).toFixed(2)} GB` : `${Math.round(row.totalMb)} MB`}
                      </Text>
                      <Text fontSize="xs" color={subColor} w="2.875rem" textAlign="right" style={{ fontVariantNumeric: "tabular-nums" }}>
                        {totalMb > 0 ? `${((row.totalMb / totalMb) * 100).toFixed(1)}%` : "--"}
                      </Text>
                    </HStack>
                  </HStack>
                  <Box h="0.25rem" borderRadius="full" bg={trackBg} overflow="hidden">
                    <Box h="100%" borderRadius="full" bg={activeColor} w={`${peak > 0 ? Math.max(2, (row.totalMb / peak) * 100) : 0}%`} />
                  </Box>
                </VStack>
              ))}
            </VStack>
          )}
        </LiquidGlassCard>

        <Text fontSize="xs" color={subColor}>
          {t("memoryRank.note")}
        </Text>
      </VStack>
    </Box>
  );
}
