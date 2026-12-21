/**
 * 文件工具箱：哈希校验、重复文件、批量重命名、文件夹占用热图、hosts 体检。
 *
 * 除了重命名和 hosts 改动，其余全部只读。重命名有预览与撤销日志，hosts 每次改动前先备份。
 * 重复文件只报告不删除，删除动作留给用户在文件管理器里自己做。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, Input, Switch, Spinner, Table, Tbody, Td, Th, Thead, Tr, Tabs, Tab, TabList, TabPanel, TabPanels, useColorModeValue, useToast } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Copy, Eye, FileSearch, FolderOpen, Grid3x3, Hash, RefreshCw, Repeat, ScrollText, Undo } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";
import TextCodecPanel from "@/components/filekit/text-codec-panel";
import { store } from "@/lib/store";

interface HashResult {
  path: string;
  size: number;
  modified: string;
  md5: string;
  sha256: string;
  sha512: string;
  seconds: number;
}

interface DupGroup {
  size: number;
  files: string[];
  sha256: string;
  waste: number;
}

interface DupReport {
  groups: DupGroup[];
  scanned: number;
  total_waste: number;
  cancelled: boolean;
  note: string;
}

interface RenameOp {
  from: string;
  to: string;
  ok: boolean;
  reason: string;
}

interface RenamePlan {
  ops: RenameOp[];
  journal: string;
  skipped: number;
}

interface MapNode {
  name: string;
  path: string;
  bytes: number;
  kind: string;
  children: MapNode[];
  hidden_children: number;
}

interface HostsLine {
  index: number;
  raw: string;
  kind: string;
  ip: string;
  domain: string;
}

interface HostsView {
  path: string;
  lines: HostsLine[];
  duplicates: string[];
  backups: string[];
  writable: boolean;
  note: string;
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

type Tile = { node: MapNode; x: number; y: number; w: number; h: number };

/// 经典 squarified 布局：让每块面积接近正方形，热图看着才不别扭
function squarify(nodes: MapNode[], x: number, y: number, w: number, h: number): Tile[] {
  const total = nodes.reduce((a, b) => a + b.bytes, 0);
  if (total <= 0 || w <= 0 || h <= 0) return [];
  const scaled = nodes.map((node) => ({ node, area: (node.bytes / total) * (w * h) }));
  const worst = (row: typeof scaled, side: number) => {
    const s = row.reduce((a, b) => a + b.area, 0);
    const mx = Math.max(...row.map((r) => r.area));
    const mn = Math.min(...row.map((r) => r.area));
    if (s <= 0 || mn <= 0) return Infinity;
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  const out: Tile[] = [];
  let rest = scaled.slice();
  let cur = { x, y, w, h };
  while (rest.length) {
    const horizontal = cur.w >= cur.h;
    const side = horizontal ? cur.h : cur.w;
    const row = [rest[0]];
    for (let i = 1; i < rest.length; i++) {
      if (worst(row.concat(rest[i]), side) <= worst(row, side)) row.push(rest[i]);
      else break;
    }
    const s = row.reduce((a, b) => a + b.area, 0);
    const thick = s / side;
    let off = 0;
    for (const r of row) {
      const len = thick > 0 ? r.area / thick : 0;
      out.push(
        horizontal
          ? { node: r.node, x: cur.x, y: cur.y + off, w: thick, h: len }
          : { node: r.node, x: cur.x + off, y: cur.y, w: len, h: thick }
      );
      off += len;
    }
    cur = horizontal ? { ...cur, x: cur.x + thick, w: cur.w - thick } : { ...cur, y: cur.y + thick, h: cur.h - thick };
    rest = rest.slice(row.length);
  }
  return out;
}

export default function FileKitPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();

  const sub = useColorModeValue("gray.500", "#888888");
  const label = useColorModeValue("gray.700", "#cccccc");
  const main = useColorModeValue("#000000", "#ffffff");
  const border = useColorModeValue("gray.200", "whiteAlpha.200");
  const chipBg = useColorModeValue("blackAlpha.50", "whiteAlpha.100");

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const [busy, setBusy] = useState(false);

  // ---- 哈希 ----
  const [hash, setHash] = useState<HashResult | null>(null);
  const [official, setOfficial] = useState("");
  const [matched, setMatched] = useState<string[]>([]);

  // ---- 重复文件 ----
  const [dupRoot, setDupRoot] = useState("");
  const [dupMin, setDupMin] = useState(50);
  const [dups, setDups] = useState<DupReport | null>(null);
  const [dupRunning, setDupRunning] = useState(false);
  const [dupProgress, setDupProgress] = useState<{ files: number; bytes: number }>({ files: 0, bytes: 0 });
  const pollRef = useRef<number | null>(null);

  // ---- 批量重命名 ----
  const [renDir, setRenDir] = useState("");
  const [rule, setRule] = useState({ find: "", replace: "", only_contains: "", prefix: "", suffix: "", mode: "none", number_start: 1, number_pad: 3, lower_ext: false });
  const [plan, setPlan] = useState<RenamePlan | null>(null);

  // ---- 占用热图 ----
  const [mapRoot, setMapRoot] = useState("");
  const [mapData, setMapData] = useState<MapNode | null>(null);
  const [trail, setTrail] = useState<string[]>([]);

  // ---- hosts ----
  const [hosts, setHosts] = useState<HostsView | null>(null);
  const [hostsLoading, setHostsLoading] = useState(true);
  const [hostsError, setHostsError] = useState(false);
  const hostsRequestRef = useRef(0);

  const pickDir = useCallback(async (): Promise<string> => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false, title: t("filekit.pickDir") });
    return typeof picked === "string" ? picked : "";
  }, [t]);

  const loadHosts = useCallback(async () => {
    const requestId = ++hostsRequestRef.current;
    setHostsLoading(true);
    setHostsError(false);
    try {
      const next = await invoke<HostsView>("filekit_hosts");
      if (requestId !== hostsRequestRef.current) return;
      setHosts(next);
    } catch (err) {
      if (requestId !== hostsRequestRef.current) return;
      console.error("Failed to load hosts view:", err);
      setHostsError(true);
    } finally {
      if (requestId === hostsRequestRef.current) setHostsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHosts();
    return () => {
      hostsRequestRef.current += 1;
    };
  }, [loadHosts]);

  useEffect(() => {
    return () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    };
  }, []);

  const guard = useCallback(
    async (fn: () => Promise<void>) => {
      setBusy(true);
      try {
        await fn();
      } catch (err) {
        toast({ title: t("filekit.failed"), description: typeof err === "string" ? err : String(err), status: "error", duration: 6000, isClosable: true });
      } finally {
        setBusy(false);
      }
    },
    [toast, t]
  );

  // ---------- 哈希 ----------
  const chooseFile = useCallback(() => {
    void guard(async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        multiple: false,
        title: t("filekit.pickFile"),
        filters: [{ name: "All", extensions: ["*"] }],
      });
      if (typeof picked !== "string") return;
      setHash(await invoke<HashResult>("filekit_hash", { path: picked }));
      setMatched([]);
    });
  }, [guard, t]);

  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        toast({ title: t("filekit.copied"), status: "success", duration: 1200, isClosable: true });
      } catch {
        toast({ title: text, status: "info", duration: 4000, isClosable: true });
      }
    },
    [toast, t]
  );

  const compare = useCallback(() => {
    if (!hash || !official.trim()) return;
    invoke<string[]>("filekit_compare", { local: { md5: hash.md5, sha256: hash.sha256, sha512: hash.sha512 }, official })
      .then((hits) => {
        setMatched(hits);
        toast({
          title: hits.length ? t("filekit.matchYes") : t("filekit.matchNo"),
          description: hits.length ? hits.join(" / ") : t("filekit.matchNoDesc"),
          status: hits.length ? "success" : "error",
          duration: 5000,
          isClosable: true,
        });
      })
      .catch((e) => toast({ title: String(e), status: "error", isClosable: true }));
  }, [hash, official, toast, t]);

  // ---------- 重复文件 ----------
  const runDupes = useCallback(() => {
    if (!dupRoot) {
      toast({ title: t("filekit.pickDir"), status: "warning", duration: 2000, isClosable: true });
      return;
    }
    setDupRunning(true);
    setDups(null);
    invoke("filekit_duplicates", { root: dupRoot, minMb: dupMin, limit: 200 })
      .then((r) => setDups(r as DupReport))
      .catch((e) => toast({ title: t("filekit.failed"), description: String(e), status: "error", duration: 6000, isClosable: true }))
      .finally(() => {
        setDupRunning(false);
        if (pollRef.current !== null) {
          window.clearInterval(pollRef.current);
          pollRef.current = null;
        }
      });
    pollRef.current = window.setInterval(() => {
      invoke<{ files: number; bytes: number }>("filekit_progress")
        .then((p) => setDupProgress({ files: p.files, bytes: p.bytes }))
        .catch(() => {});
    }, 1000);
  }, [dupRoot, dupMin, toast, t]);

  // ---------- 批量重命名 ----------
  const preview = useCallback(() => {
    void guard(async () => {
      if (!renDir) return;
      setPlan(await invoke<RenamePlan>("filekit_rename_preview", { root: renDir, rule }));
    });
  }, [guard, renDir, rule]);

  const applyRename = useCallback(() => {
    if (!plan) return;
    void guard(async () => {
      const msg = await invoke<string>("filekit_rename_apply", { ops: plan.ops, journal: plan.journal });
      toast({ title: msg, status: msg.includes("失败") ? "warning" : "success", duration: 5000, isClosable: true });
      setPlan(null);
    });
  }, [guard, plan, toast]);

  const undoRename = useCallback(() => {
    void guard(async () => {
      const last = await store.get<string>("filekit_last_journal");
      if (typeof last !== "string" || !last) {
        toast({ title: t("filekit.noUndo"), status: "info", duration: 3000, isClosable: true });
        return;
      }
      const msg = await invoke<string>("filekit_rename_undo", { journal: last });
      toast({ title: msg, status: msg.includes("失败") ? "warning" : "success", duration: 5000, isClosable: true });
    });
  }, [guard, toast, t]);

  const doApplyRename = useCallback(() => {
    if (!plan) return;
    const run = applyRename;
    void store.set("filekit_last_journal", plan.journal).then(() => run());
  }, [plan, applyRename]);

  // ---------- 热图 ----------
  const loadMap = useCallback(
    (path: string) => {
      void guard(async () => {
        const node = await invoke<MapNode>("filekit_treemap", { root: path, depth: 2 });
        setMapData(node);
        setMapRoot(path);
      });
    },
    [guard]
  );

  // ---------- hosts ----------
  const toggleHostsLine = useCallback(
    (index: number) => {
      void guard(async () => {
        const msg = await invoke<string>("filekit_hosts_toggle", { index });
        toast({ title: msg, status: "success", duration: 4000, isClosable: true });
        loadHosts();
      });
    },
    [guard, toast, loadHosts]
  );

  const restoreHosts = useCallback(
    (backup: string) => {
      void guard(async () => {
        const msg = await invoke<string>("filekit_hosts_restore", { backup });
        toast({ title: msg, status: "success", duration: 5000, isClosable: true });
        loadHosts();
      });
    },
    [guard, toast, loadHosts]
  );

  const tiles = mapData ? squarify(mapData.children.slice().sort((a, b) => b.bytes - a.bytes), 0, 0, 100, 100) : [];

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack spacing={3}>
          <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate("/builtin-tools")} />
          <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
            {t("filekit.title")}
          </Heading>
        </HStack>
        <Text fontSize="sm" color={sub} px={1}>
          {t("filekit.desc")}
        </Text>

        <Tabs variant="soft-rounded" colorScheme="blue" size="sm" isLazy>
          <TabList flexWrap="wrap">
            <Tab>{t("filekit.tabHash")}</Tab>
            <Tab>{t("filekit.tabDupes")}</Tab>
            <Tab>{t("filekit.tabRename")}</Tab>
            <Tab>{t("filekit.tabMap")}</Tab>
            <Tab>{t("filekit.tabHosts")}</Tab>
            <Tab>{t("filekit.codec")}</Tab>
          </TabList>

          <TabPanels>
            {/* ---------- 哈希 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={2} wrap="wrap">
                  <Button size="sm" colorScheme="blue" leftIcon={<FileSearch size={14} />} isLoading={busy} onClick={chooseFile}>
                    {t("filekit.pickFile")}
                  </Button>
                  <Text fontSize="xs" color={sub}>
                    {hash ? `${hash.size.toLocaleString("en-US")} B · ${hash.modified}` : t("filekit.hashHint")}
                  </Text>
                </HStack>

                {hash && (
                  <LiquidGlassCard p={4}>
                    <VStack align="stretch" spacing={2}>
                      <Text fontSize="xs" color={main} wordBreak="break-all">
                        {hash.path}
                      </Text>
                      {[
                        ["MD5", hash.md5],
                        ["SHA-256", hash.sha256],
                        ["SHA-512", hash.sha512],
                      ].map(([k, v]) => (
                        <HStack key={k} spacing={2} align="flex-start" wrap="wrap">
                          <Badge colorScheme="purple" fontSize="0.625rem">
                            {k}
                          </Badge>
                          <Text fontSize="xs" color={label} wordBreak="break-all" flex={1} minW="min(13.75rem, 100%)">
                            {v}
                          </Text>
                          <IconButton aria-label={`copy ${k}`} icon={<Copy size={13} />} size="xs" variant="ghost" onClick={() => copy(v)} />
                        </HStack>
                      ))}
                      <Text fontSize="0.625rem" color={sub}>
                        {t("filekit.hashSeconds", { n: hash.seconds.toFixed(2) })}
                      </Text>
                    </VStack>
                  </LiquidGlassCard>
                )}

                {hash && (
                  <LiquidGlassCard p={4}>
                    <VStack align="stretch" spacing={2}>
                      <Text fontSize="sm" fontWeight="bold" color={main}>
                        {t("filekit.matchTitle")}
                      </Text>
                      <Input size="sm" placeholder={t("filekit.matchPlaceholder")} value={official} onChange={(e) => setOfficial(e.target.value)} />
                      <HStack spacing={2} wrap="wrap">
                        <Button size="xs" colorScheme="blue" onClick={compare} isDisabled={!official.trim()}>
                          {t("filekit.matchButton")}
                        </Button>
                        {matched.map((m) => (
                          <Badge key={m} colorScheme="green">
                            {m} ✓
                          </Badge>
                        ))}
                      </HStack>
                      <Text fontSize="0.625rem" color={sub}>
                        {t("filekit.matchNote")}
                      </Text>
                    </VStack>
                  </LiquidGlassCard>
                )}
              </VStack>
            </TabPanel>

            {/* ---------- 重复文件 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={2} wrap="wrap">
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<FolderOpen size={14} />}
                    onClick={async () => {
                      const picked = await pickDir();
                      if (picked) setDupRoot(picked);
                    }}
                  >
                    {t("filekit.pickDir")}
                  </Button>
                  <Text fontSize="xs" color={label} wordBreak="break-all" flex={1}>
                    {dupRoot || t("filekit.noDir")}
                  </Text>
                  <CustomSelect
                    width="min(8.125rem, 100%)"
                    value={String(dupMin)}
                    onChange={(value) => setDupMin(Number(value))}
                    options={[10, 50, 100, 500, 1024].map((n) => ({ value: String(n), label: t("filekit.minSize", { n }) }))}
                    aria-label={t("filekit.minSize", { n: dupMin })}
                  />
                  <Button size="sm" colorScheme="blue" isLoading={dupRunning} onClick={runDupes}>
                    {t("filekit.scanStart")}
                  </Button>
                  {dupRunning && (
                    <Button size="sm" variant="outline" onClick={() => invoke("filekit_cancel").catch(() => {})}>
                      {t("filekit.cancel")}
                    </Button>
                  )}
                </HStack>

                {dupRunning && (
                  <HStack spacing={2}>
                    <Spinner size="xs" />
                    <Text fontSize="xs" color={sub}>
                      {t("filekit.scanning", { files: dupProgress.files, size: human(dupProgress.bytes) })}
                    </Text>
                  </HStack>
                )}

                {dups && (
                  <VStack align="stretch" spacing={2}>
                    <Text fontSize="sm" color={main}>
                      {t("filekit.dupResult", { groups: dups.groups.length, waste: human(dups.total_waste) })}
                    </Text>
                    <Text fontSize="0.625rem" color={sub}>
                      {dups.note}
                    </Text>
                    <Box maxH="min(26.25rem, 70vh)" overflowY="auto">
                      {dups.groups.map((g) => (
                        <LiquidGlassCard key={g.sha256} p={3} mb={2}>
                          <VStack align="stretch" spacing={1}>
                            <HStack justify="space-between">
                              <Text fontSize="xs" fontWeight="bold" color={main}>
                                {human(g.size)} × {g.files.length}
                              </Text>
                              <Text fontSize="0.625rem" color={sub}>
                                {t("filekit.waste", { n: human(g.waste) })}
                              </Text>
                            </HStack>
                            {g.files.map((f) => (
                              <HStack key={f} spacing={2}>
                                <Text fontSize="0.625rem" color={label} wordBreak="break-all" flex={1}>
                                  {f}
                                </Text>
                                <IconButton
                                  aria-label="reveal"
                                  icon={<Eye size={12} />}
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => invoke("filekit_reveal", { path: f }).catch(() => {})}
                                />
                              </HStack>
                            ))}
                          </VStack>
                        </LiquidGlassCard>
                      ))}
                    </Box>
                  </VStack>
                )}
              </VStack>
            </TabPanel>

            {/* ---------- 批量重命名 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={2} wrap="wrap">
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<FolderOpen size={14} />}
                    onClick={async () => {
                      const picked = await pickDir();
                      if (picked) setRenDir(picked);
                    }}
                  >
                    {t("filekit.pickDir")}
                  </Button>
                  <Text fontSize="xs" color={label} wordBreak="break-all" flex={1}>
                    {renDir || t("filekit.noDir")}
                  </Text>
                </HStack>

                <LiquidGlassCard p={4}>
                  <VStack align="stretch" spacing={3}>
                    <HStack spacing={2} wrap="wrap">
                      <Box flex={1} minW="min(9.375rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("filekit.find")}
                        </Text>
                        <Input size="sm" value={rule.find} onChange={(e) => setRule({ ...rule, find: e.target.value })} />
                      </Box>
                      <Box flex={1} minW="min(9.375rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("filekit.replace")}
                        </Text>
                        <Input size="sm" value={rule.replace} onChange={(e) => setRule({ ...rule, replace: e.target.value })} />
                      </Box>
                      <Box flex={1} minW="min(9.375rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("filekit.onlyContains")}
                        </Text>
                        <Input size="sm" value={rule.only_contains} onChange={(e) => setRule({ ...rule, only_contains: e.target.value })} />
                      </Box>
                    </HStack>
                    <HStack spacing={2} wrap="wrap">
                      <Box flex={1} minW="min(7.5rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("filekit.prefix")}
                        </Text>
                        <Input size="sm" value={rule.prefix} onChange={(e) => setRule({ ...rule, prefix: e.target.value })} />
                      </Box>
                      <Box flex={1} minW="min(7.5rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("filekit.suffix")}
                        </Text>
                        <Input size="sm" value={rule.suffix} onChange={(e) => setRule({ ...rule, suffix: e.target.value })} />
                      </Box>
                      <Box minW="min(8.125rem, 100%)">
                        <Text fontSize="0.625rem" color={sub}>
                          {t("filekit.mode")}
                        </Text>
                        <CustomSelect
                          value={rule.mode}
                          onChange={(value) => setRule({ ...rule, mode: value })}
                          options={[
                            { value: "none", label: t("filekit.modeKeep") },
                            { value: "number", label: t("filekit.modeNumber") },
                          ]}
                          aria-label={t("filekit.mode")}
                        />
                      </Box>
                      <HStack spacing={1}>
                        <Text fontSize="0.625rem" color={sub}>
                          {t("filekit.lowerExt")}
                        </Text>
                        <Switch size="sm" isChecked={rule.lower_ext} onChange={(e) => setRule({ ...rule, lower_ext: e.target.checked })} colorScheme="blue" />
                      </HStack>
                    </HStack>
                    {rule.mode === "number" && (
                      <HStack spacing={2}>
                        <Text fontSize="0.625rem" color={sub}>
                          {t("filekit.startAt")}
                        </Text>
                        <Input size="sm" w="4.375rem" type="number" value={rule.number_start} onChange={(e) => setRule({ ...rule, number_start: Number(e.target.value) || 0 })} />
                        <Text fontSize="0.625rem" color={sub}>
                          {t("filekit.digits")}
                        </Text>
                        <Input size="sm" w="4.375rem" type="number" value={rule.number_pad} onChange={(e) => setRule({ ...rule, number_pad: Number(e.target.value) || 1 })} />
                      </HStack>
                    )}
                    <HStack spacing={2} wrap="wrap">
                      <Button size="sm" colorScheme="blue" isDisabled={!renDir} isLoading={busy} onClick={preview}>
                        {t("filekit.preview")}
                      </Button>
                      {plan && (
                        <Button
                          size="sm"
                          colorScheme="red"
                          variant="outline"
                          onClick={() => {
                            void doApplyRename();
                          }}
                        >
                          {t("filekit.applyRename", { n: plan.ops.filter((o) => o.ok).length })}
                        </Button>
                      )}
                      <Button size="xs" variant="ghost" leftIcon={<Undo size={12} />} onClick={undoRename}>
                        {t("filekit.undo")}
                      </Button>
                    </HStack>
                  </VStack>
                </LiquidGlassCard>

                {plan && (
                  <Box maxH="min(20rem, 60vh)" overflowY="auto" border="1px solid" borderColor={border} borderRadius="lg">
                    <Table size="sm" variant="striped">
                      <Thead>
                        <Tr>
                          <Th>{t("filekit.from")}</Th>
                          <Th>{t("filekit.to")}</Th>
                        </Tr>
                      </Thead>
                      <Tbody>
                        {plan.ops.map((o) => (
                          <Tr key={o.from} opacity={o.ok ? 1 : 0.45}>
                            <Td fontSize="xs" color={label}>
                              {o.from.split(/[\\/]/).pop()}
                            </Td>
                            <Td fontSize="xs" color={o.ok ? main : "#E53E3E"}>
                              {o.to.split(/[\\/]/).pop()}
                              {!o.ok && ` · ${o.reason}`}
                            </Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                    <Text fontSize="0.625rem" color={sub} px={3} py={2}>
                      {t("filekit.planNote", { n: plan.ops.filter((o) => o.ok).length, skip: plan.skipped })}
                    </Text>
                  </Box>
                )}
              </VStack>
            </TabPanel>

            {/* ---------- 占用热图 ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                <HStack spacing={2} wrap="wrap">
                  <Button size="sm" variant="outline" leftIcon={<FolderOpen size={14} />} onClick={async () => {
                    const picked = await pickDir();
                    if (picked) {
                      setTrail([picked]);
                      loadMap(picked);
                    }
                  }}>
                    {t("filekit.pickDir")}
                  </Button>
                  {mapData && (
                    <Button size="xs" variant="ghost" leftIcon={<RefreshCw size={12} />} onClick={() => loadMap(mapRoot)}>
                      {t("filekit.recalc")}
                    </Button>
                  )}
                  <Text fontSize="xs" color={label} wordBreak="break-all">
                    {mapData ? `${mapData.name} · ${human(mapData.bytes)}` : t("filekit.mapHint")}
                  </Text>
                </HStack>

                {trail.length > 0 && (
                  <HStack spacing={1} wrap="wrap">
                    {trail.map((p, i) => (
                      <Button key={p} size="xs" variant="ghost" onClick={() => {
                        setTrail(trail.slice(0, i + 1));
                        loadMap(p);
                      }}>
                        {i === 0 ? p.split(/[\\/]/).pop() || p : p.split(/[\\/]/).pop()}
                      </Button>
                    ))}
                  </HStack>
                )}

                {tiles.length > 0 && (
                  <Box position="relative" w="100%" h="min(21.25rem, 60vh)" borderRadius="lg" overflow="hidden" border="1px solid" borderColor={border}>
                    {tiles.map((tile) => (
                      <Box
                        key={tile.node.path || tile.node.name}
                        position="absolute"
                        left={`${tile.x}%`}
                        top={`${tile.y}%`}
                        width={`${tile.w}%`}
                        height={`${tile.h}%`}
                        bg={tile.node.kind === "rest" ? chipBg : `${activeColor}${tile.node.bytes > 0 ? "55" : "22"}`}
                        border="1px solid"
                        borderColor={border}
                        p={1}
                        cursor={tile.node.kind === "dir" && tile.node.path ? "pointer" : "default"}
                        title={`${tile.node.name} · ${human(tile.node.bytes)}`}
                        onClick={() => {
                          if (tile.node.kind === "dir" && tile.node.path) {
                            setTrail((prev) => [...prev, tile.node.path]);
                            loadMap(tile.node.path);
                          }
                        }}
                        sx={{ "&:hover": { filter: "brightness(1.12)" } }}
                      >
                        {tile.w > 10 && tile.h > 12 && (
                          <VStack align="start" spacing={0}>
                            <Text fontSize="0.625rem" color={main} noOfLines={1}>
                              {tile.node.name}
                            </Text>
                            <Text fontSize="0.625rem" color={sub}>
                              {human(tile.node.bytes)}
                              {tile.node.hidden_children > 0 ? ` · +${tile.node.hidden_children}` : ""}
                            </Text>
                          </VStack>
                        )}
                      </Box>
                    ))}
                  </Box>
                )}
                <Text fontSize="0.625rem" color={sub}>
                  {t("filekit.mapNote")}
                </Text>
              </VStack>
            </TabPanel>

            {/* ---------- hosts ---------- */}
            <TabPanel px={0}>
              <VStack align="stretch" spacing={3}>
                {hostsLoading && (
                  <HStack spacing={2} color={sub}>
                    <Spinner size="xs" />
                    <Text fontSize="xs">{t("syscheck.loading")}</Text>
                  </HStack>
                )}
                {!hostsLoading && hostsError && (
                  <HStack spacing={3}>
                    <Text fontSize="sm" color="red.400">{t("filekit.hostsFail")}</Text>
                    <Button size="xs" variant="outline" onClick={() => void loadHosts()}>
                      {t("home.randomImage.retry")}
                    </Button>
                  </HStack>
                )}
                {hosts && (
                  <>
                    <HStack spacing={2} wrap="wrap">
                      <Text fontSize="xs" color={label} wordBreak="break-all">
                        {hosts.path}
                      </Text>
                      <Button size="xs" variant="outline" leftIcon={<RefreshCw size={12} />} onClick={loadHosts}>
                        {t("filekit.reload")}
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => invoke("filekit_hosts_flush").then((m) => toast({ title: String(m), status: "success", duration: 2500, isClosable: true }))}>
                        {t("filekit.flushDns")}
                      </Button>
                    </HStack>
                    <Text fontSize="0.625rem" color={sub}>
                      {hosts.note}
                    </Text>
                    {hosts.duplicates.length > 0 && (
                      <Badge colorScheme="red">
                        {t("filekit.dupDomains", { n: hosts.duplicates.join("、") })}
                      </Badge>
                    )}
                    <Box maxH="min(20.625rem, 60vh)" overflowY="auto" border="1px solid" borderColor={border} borderRadius="lg">
                      {hosts.lines.map((l) => (
                        <HStack key={l.index} spacing={2} px={2} py={1} borderBottom="1px solid" borderColor={border}>
                          <Badge fontSize="0.5625rem" colorScheme={l.kind === "entry" ? "blue" : l.kind === "bad" ? "red" : "gray"}>
                            {l.kind === "entry" ? t("filekit.hostsActive") : l.kind === "bad" ? t("filekit.hostsBad") : l.kind === "comment" ? t("filekit.hostsComment") : t("filekit.hostsEmpty")}
                          </Badge>
                          <Text fontSize="0.625rem" color={l.kind === "entry" ? main : sub} wordBreak="break-all" flex={1}>
                            {l.raw}
                          </Text>
                          {hosts.duplicates.includes(l.domain.toLowerCase()) && <Badge fontSize="0.5625rem" colorScheme="orange">{t("filekit.hostsDuplicate")}</Badge>}
                          {(l.kind === "entry" || l.raw.includes("LunathBox 停用")) && (
                            <Button size="xs" variant="outline" onClick={() => toggleHostsLine(l.index)}>
                              {l.kind === "entry" ? t("filekit.disableLine") : t("filekit.enableLine")}
                            </Button>
                          )}
                        </HStack>
                      ))}
                    </Box>
                    {hosts.backups.length > 0 && (
                      <VStack align="stretch" spacing={1}>
                        <Text fontSize="xs" fontWeight="bold" color={main}>
                          {t("filekit.backups")}
                        </Text>
                        {hosts.backups.slice(-6).reverse().map((b) => (
                          <HStack key={b} spacing={2}>
                            <Text fontSize="0.625rem" color={label} flex={1}>
                              {b}
                            </Text>
                            <Button size="xs" variant="ghost" onClick={() => restoreHosts(`${b}`)}>
                              {t("filekit.restore")}
                            </Button>
                          </HStack>
                        ))}
                      </VStack>
                    )}
                  </>
                )}
              </VStack>
            </TabPanel>
            <TabPanel px={0}>
              <TextCodecPanel />
            </TabPanel>

          </TabPanels>
        </Tabs>
      </VStack>
    </Box>
  );
}
