import { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge,
  Box,
  Button,
  Divider,
  Flex,
  HStack,
  IconButton,
  Input,
  Progress,
  SimpleGrid,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { QRCodeCanvas } from "qrcode.react";
import { useTranslation } from "react-i18next";
import { Check, Copy, FolderOpen, QrCode, RefreshCw, Send, StopCircle, Trash2, Zap } from "lucide-react";
import { useThemeColor } from "@/contexts/theme-color-context";
import { CustomSelect } from "@/components/special/custom-select";
import {
  applyImportedPairToSendTarget,
  isReceiveCodeDirty,
  normalizeLanCodeInput,
  resolveOutboundLanCode,
  resolveReceivePairString,
} from "@/lib/lan-code-state";
import {
  buildLanPairPayload,
  clearLanTransferHistory,
  discoverLanDevices,
  getLanTransferHistory,
  getLanTransferStatus,
  lanDiagnose,
  parseLanPairPayload,
  sendLanFileNative,
  startLanReceive,
  stopLanReceive,
  type LanDiagnoseResult,
  type LanDiscoveredPeer,
  type LanTransferHistoryEntry,
  type LanTransferStatus,
} from "@/lib/lan-transfer";

interface QueueItem {
  id: string;
  path: string;
  name: string;
  status: "pending" | "sending" | "done" | "skipped" | "failed";
  progress: number;
  speed: number;
  detail: string;
  targetPeer?: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

async function writeClipboardText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      const mod = await import("@tauri-apps/plugin-clipboard-manager");
      await mod.writeText(text);
      return true;
    }
  } catch {
    /* 退回浏览器剪贴板 */
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 局域网专属传输码文件传输面板（PC <-> PC / PC <-> 手机，协议 lb-lan-transfer/1）。
 * 归属：左侧「内置工具」中的独立工具页（/builtin-tools/lan-transfer）。
 */
export function LanTransferPanel() {
  const { t } = useTranslation();
  const { getActiveColor, getHoverColor } = useThemeColor();
  const [status, setStatus] = useState<LanTransferStatus | null>(null);
  const [receiveCode, setReceiveCode] = useState("");
  const [sendCode, setSendCode] = useState("");
  const [receiveDir, setReceiveDir] = useState("");
  const [peerInput, setPeerInput] = useState("");
  const [pairImport, setPairImport] = useState("");
  const [conflictPolicy, setConflictPolicy] = useState<"rename" | "skip" | "ask">("rename");
  const [peers, setPeers] = useState<LanDiscoveredPeer[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [history, setHistory] = useState<LanTransferHistoryEntry[]>([]);
  const [diag, setDiag] = useState<LanDiagnoseResult | null>(null);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [queueRunning, setQueueRunning] = useState(false);
  const queueRef = useRef<QueueItem[]>([]);
  const activePeerRef = useRef("");
  const receiveEnabledRef = useRef(false);

  const textColor = useColorModeValue("gray.600", "gray.400");
  const boxBg = useColorModeValue("gray.50", "rgba(255,255,255,0.04)");
  const cardBg = useColorModeValue("white", "rgba(20,21,24,0.92)");
  const borderColor = useColorModeValue("gray.200", "rgba(255,255,255,0.09)");

  useEffect(() => {
    receiveEnabledRef.current = Boolean(status?.enabled);
  }, [status?.enabled]);

  const refresh = useCallback(async () => {
    try {
      const current = await getLanTransferStatus();
      setStatus(current);
      setReceiveCode(current.code || "");
      if (current.receive_dir) setReceiveDir(current.receive_dir);
    } catch (error) {
      setMessage(String(error));
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    try {
      setHistory(await getLanTransferHistory(100));
    } catch (error) {
      setMessage(String(error));
    }
  }, []);

  useEffect(() => {
    void refresh();
    void refreshHistory();
  }, [refresh, refreshHistory]);

  // 页面挂载期间监听发送进度；离开本页（组件卸载）时若仍在监听接收则自动停止，不留下隐藏的后台监听
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<{ name: string; sent: number; total: number; speed_mbps: number; peer: string }>(
      "lan-transfer-progress",
      (event) => {
        const { sent, total, speed_mbps, peer } = event.payload;
        setQueue((prev) =>
          prev.map((item) =>
            item.status === "sending" && activePeerRef.current === peer
              ? {
                  ...item,
                  progress: total > 0 ? Math.min(100, (sent / total) * 100) : 0,
                  speed: speed_mbps,
                  detail: `${formatBytes(sent)} / ${formatBytes(total)}`,
                }
              : item,
          ),
        );
      },
    ).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
      if (receiveEnabledRef.current) {
        receiveEnabledRef.current = false;
        void stopLanReceive().catch(() => {});
      }
    };
  }, []);

  const updateQueue = (next: QueueItem[]) => {
    queueRef.current = next;
    setQueue(next);
  };

  const pairString = resolveReceivePairString(
    {
      enabled: Boolean(status?.enabled),
      serviceCode: status?.code,
      host: status?.local_ip || "127.0.0.1",
      port: status?.port || 52712,
      name: "LunathBox PC",
    },
    buildLanPairPayload,
  );
  const localIp = status?.local_ip || "";
  const myEndpoint = localIp && status?.enabled && status.port ? `${localIp}:${status.port}` : "";

  const chooseDir = async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: t("lanTransfer.pickDir") });
      if (selected && typeof selected === "string") setReceiveDir(selected);
    } catch (error) {
      setMessage(String(error));
    }
  };

  const toggleReceive = async () => {
    setBusy(true);
    try {
      if (status?.enabled) {
        setStatus(await stopLanReceive());
        setMessage(t("lanTransfer.stoppedMsg"));
      } else {
        if (!receiveDir) {
          setMessage(t("lanTransfer.needDirMsg"));
          return;
        }
        const next = await startLanReceive(receiveDir, receiveCode.trim() || undefined);
        setStatus(next);
        if (next.code) setReceiveCode(next.code);
        setMessage(t("lanTransfer.startedOnPort", { port: next.port }));
      }
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (text: string) => {
    if (!text) {
      setMessage(t("lanTransfer.pairEmpty"));
      return;
    }
    const ok = await writeClipboardText(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      setMessage(t("lanTransfer.copyOk"));
    } else {
      setMessage(t("lanTransfer.copyFailed"));
    }
  };

  const discover = async () => {
    setBusy(true);
    try {
      const found = await discoverLanDevices(resolveOutboundLanCode(sendCode) || undefined);
      setPeers(found);
      setMessage(found.length ? t("lanTransfer.foundPeers", { count: found.length }) : t("lanTransfer.noPeers"));
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  };

  const importPair = () => {
    const parsed = parseLanPairPayload(pairImport);
    if (!parsed) {
      setMessage(t("lanTransfer.pairInvalid"));
      return;
    }
    const target = applyImportedPairToSendTarget(parsed);
    setSendCode(target.sendCode);
    setPeerInput(target.peerInput);
    setPairImport("");
    setMessage(t("lanTransfer.pairImported", { peer: parsed.peer }));
  };

  const qStatusLabel = (s: QueueItem["status"]): string =>
    ({
      pending: t("lanTransfer.qStatusPending"),
      sending: t("lanTransfer.qStatusSending"),
      done: t("lanTransfer.qStatusDone"),
      skipped: t("lanTransfer.qStatusSkipped"),
      failed: t("lanTransfer.qStatusFailed"),
    })[s] ?? s;

  const historyResultLabel = (r: string): string =>
    ({
      success: t("lanTransfer.resSuccess"),
      failed: t("lanTransfer.resFailed"),
      skipped: t("lanTransfer.resSkipped"),
    })[r] ?? r;

  const runQueue = async (targetPeer: string, items: QueueItem[]) => {
    if (queueRunning) return;
    setQueueRunning(true);
    activePeerRef.current = targetPeer;
    const normalizedCode = resolveOutboundLanCode(sendCode);
    let okCount = 0;
    let skipCount = 0;
    let failCount = 0;
    const targetIdList = items
      .filter((i) => i.status !== "done" && i.status !== "skipped")
      .map((i) => i.id);
    try {
      for (const item of items) {
        if (item.status === "done" || item.status === "skipped") continue;
        const patch = (p: Partial<QueueItem>) => {
          updateQueue(queueRef.current.map((q) => (q.id === item.id ? { ...q, ...p } : q)));
        };
        patch({ status: "sending", detail: t("lanTransfer.preparingSend"), progress: 0 });
        try {
          const result = await sendLanFileNative(
            item.path,
            targetPeer,
            normalizedCode,
            conflictPolicy === "ask" ? "error" : conflictPolicy,
          );
          if (result.skipped) {
            skipCount += 1;
            patch({ status: "skipped", progress: 100, detail: t("lanTransfer.skippedSameName"), speed: 0 });
          } else {
            okCount += 1;
            patch({
              status: "done",
              progress: 100,
              speed: result.speed_mbps,
              detail: `${result.speed_mbps.toFixed(1)} MB/s · ${(result.duration_ms / 1000).toFixed(2)}s${
                result.resumed_from > 0 ? ` · ${t("lanTransfer.resumedFrom", { size: formatBytes(result.resumed_from) })}` : ""
              }`,
            });
          }
        } catch (err) {
          const msg = String(err);
          if (conflictPolicy === "ask" && (msg.includes("409") || msg.includes("target_exists"))) {
            const yes = window.confirm(t("lanTransfer.conflictConfirmMsg", { name: item.name }));
            if (yes) {
              try {
                const retry = await sendLanFileNative(item.path, targetPeer, normalizedCode, "rename");
                okCount += 1;
                patch({
                  status: "done",
                  progress: 100,
                  speed: retry.speed_mbps,
                  detail: `${t("lanTransfer.renamedTo", { name: retry.target_name })} · ${retry.speed_mbps.toFixed(1)} MB/s`,
                });
                continue;
              } catch (err2) {
                failCount += 1;
                patch({ status: "failed", detail: String(err2) });
                continue;
              }
            }
            skipCount += 1;
            patch({ status: "skipped", detail: t("lanTransfer.skippedByUser"), progress: 0 });
          } else {
            failCount += 1;
            patch({ status: "failed", detail: msg });
          }
        }
      }
      // 如实汇报成功/跳过/失败计数，绝不在全部失败时也提示“处理完成”冒充成功
      if (targetIdList.length > 0) {
        setMessage(t("lanTransfer.queueSummary", { ok: okCount, skip: skipCount, fail: failCount }));
      }
      void refreshHistory();
    } finally {
      setQueueRunning(false);
      activePeerRef.current = "";
    }
  };

  const pickAndSend = async (targetPeer: string) => {
    if (!resolveOutboundLanCode(sendCode)) {
      setMessage(t("lanTransfer.sendCodeRequired"));
      return;
    }
    if (!targetPeer.trim()) {
      setMessage(t("lanTransfer.needPeerMsg"));
      return;
    }
    try {
      const selected = await open({ multiple: true, title: t("lanTransfer.pickFileDialogTitle") });
      const paths = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (paths.length === 0) return;
      const newItems: QueueItem[] = paths.map((p) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        path: p,
        name: p.split(/[\\/]/).pop() || p,
        status: "pending",
        progress: 0,
        speed: 0,
        detail: t("lanTransfer.waitingSend"),
        targetPeer: targetPeer.trim(),
      }));
      updateQueue([...queueRef.current, ...newItems]);
      void runQueue(targetPeer, newItems);
    } catch (error) {
      setMessage(String(error));
    }
  };

  const diagnose = async (targetPeer: string) => {
    if (!targetPeer.trim()) {
      setMessage(t("lanTransfer.needTargetMsg"));
      return;
    }
    setBusy(true);
    setDiag(null);
    try {
      const res = await lanDiagnose(targetPeer.trim(), resolveOutboundLanCode(sendCode), 8 * 1024 * 1024);
      setDiag(res);
    } catch (error) {
      setDiag({ ok: false, rtt_ms: null, download_mbps: null, message: String(error) });
    } finally {
      setBusy(false);
    }
  };

  const inputH = "38px";
  const cardProps = {
    bg: cardBg,
    borderWidth: "1px",
    borderColor,
    borderRadius: "xl",
    p: { base: 4, md: 5 },
    minW: 0,
  } as const;

  const diagCard = diag ? (
    <Box bg={boxBg} p={3} borderRadius="md" fontSize="sm">
      <Text color={diag.ok ? "green.500" : "red.500"} fontWeight="600" overflowWrap="anywhere">
        {diag.message}
      </Text>
      {(diag.rtt_ms !== null || diag.download_mbps !== null) && (
        <Text fontSize="xs" color={textColor} mt={1}>
          {diag.rtt_ms !== null ? `RTT ${diag.rtt_ms.toFixed(1)} ms` : ""}
          {diag.rtt_ms !== null && diag.download_mbps !== null ? " · " : ""}
          {diag.download_mbps !== null ? `${diag.download_mbps.toFixed(1)} MB/s` : ""}
        </Text>
      )}
    </Box>
  ) : null;

  return (
    <VStack align="stretch" spacing={5} w="full" minW={0}>
      <SimpleGrid columns={{ base: 1, lg: pairString ? 2 : 1 }} spacing={5} w="full">
        {/* 接收设置卡 */}
        <Box {...cardProps}>
          <Flex justify="space-between" align="center" mb={4} gap={2} flexWrap="wrap">
            <HStack spacing={2}>
              <Text fontWeight="600" fontSize="md">{t("lanTransfer.receiveCardTitle")}</Text>
              <Badge colorScheme={status?.enabled ? "green" : "gray"} borderRadius="full" px={2}>
                {status?.enabled ? `${t("lanTransfer.receivingBadge")} :${status.port}` : t("lanTransfer.idleBadge")}
              </Badge>
            </HStack>
            <Button
              size="sm"
              h={inputH}
              px={4}
              flexShrink={0}
              whiteSpace="nowrap"
              bg={status?.enabled ? "red.400" : getActiveColor()}
              color="white"
              _hover={{ bg: status?.enabled ? "red.500" : getHoverColor() }}
              isDisabled={busy}
              onClick={() => void toggleReceive()}
              leftIcon={status?.enabled ? <StopCircle size={14} /> : undefined}
            >
              {status?.enabled ? t("lanTransfer.stopReceive") : t("lanTransfer.startReceive")}
            </Button>
          </Flex>

          <VStack align="stretch" spacing={4}>
            <Box bg={boxBg} borderWidth="1px" borderColor={borderColor} borderRadius="lg" p={3.5} minW={0}>
              <VStack align="stretch" spacing={2.5}>
                <Flex justify="space-between" align="center" gap={2} flexWrap="wrap">
                  <Text fontSize="xs" color={textColor} flexShrink={0}>{t("lanTransfer.myIpLabel")}</Text>
                  <HStack spacing={2} flexWrap="wrap">
                    <Text fontFamily="mono" fontSize="xl" fontWeight="700" color={localIp ? getActiveColor() : textColor}>
                      {localIp || t("lanTransfer.noLocalIp")}
                    </Text>
                    {localIp && (
                      <Button
                        size="xs"
                        variant="outline"
                        leftIcon={<Copy size={11} />}
                        whiteSpace="nowrap"
                        flexShrink={0}
                        onClick={() => void copyText(localIp)}
                      >
                        {t("lanTransfer.copyIp")}
                      </Button>
                    )}
                  </HStack>
                </Flex>
                <Divider />
                <Flex justify="space-between" align="center" gap={2} flexWrap="wrap">
                  <Text fontSize="xs" color={textColor} flexShrink={0}>{t("lanTransfer.myListenAddrLabel")}</Text>
                  <HStack spacing={2} flexWrap="wrap">
                    {myEndpoint ? (
                      <>
                        <Text fontFamily="mono" fontSize="sm" fontWeight="700">{myEndpoint}</Text>
                        <Button
                          size="xs"
                          variant="outline"
                          leftIcon={<Copy size={11} />}
                          whiteSpace="nowrap"
                          flexShrink={0}
                          onClick={() => void copyText(myEndpoint)}
                        >
                          {t("lanTransfer.copyAddr")}
                        </Button>
                      </>
                    ) : (
                      <Text fontSize="xs" color={textColor}>{t("lanTransfer.portAfterStart")}</Text>
                    )}
                  </HStack>
                </Flex>
              </VStack>
            </Box>

            <Box>
              <Text fontSize="xs" color={textColor} mb={2}>{t("lanTransfer.receiveDirLabel")}</Text>
              <Flex direction={{ base: "column", sm: "row" }} gap={2} align={{ base: "stretch", sm: "center" }}>
                <Button
                  size="sm"
                  h={inputH}
                  leftIcon={<FolderOpen size={14} />}
                  onClick={chooseDir}
                  flexShrink={0}
                  whiteSpace="nowrap"
                  variant="outline"
                >
                  {t("lanTransfer.changeDir")}
                </Button>
                <Text fontSize="sm" flex="1" minW={0} color={receiveDir ? undefined : textColor} overflowWrap="anywhere">
                  {receiveDir || t("lanTransfer.noDirSelected")}
                </Text>
              </Flex>
            </Box>

            <Box>
              <Text fontSize="xs" color={textColor} mb={2}>{t("lanTransfer.codeHint")}</Text>
              <HStack spacing={2}>
                <Input
                  h={inputH}
                  value={receiveCode}
                  onChange={(e) => setReceiveCode(normalizeLanCodeInput(e.target.value))}
                  fontFamily="mono"
                  letterSpacing="1.5px"
                  fontWeight="700"
                  minW={0}
                  placeholder={t("lanTransfer.codePlaceholder")}
                />
                <IconButton
                  h={inputH}
                  w={inputH}
                  flexShrink={0}
                  aria-label={t("lanTransfer.copyCode")}
                  title={t("lanTransfer.copyCode")}
                  icon={copied ? <Check size={15} /> : <Copy size={15} />}
                  variant="outline"
                  isDisabled={!receiveCode.trim()}
                  onClick={() => void copyText(receiveCode)}
                />
              </HStack>
              {isReceiveCodeDirty(receiveCode, status?.code, Boolean(status?.enabled)) && (
                <Text fontSize="xs" color="orange.500" mt={2} lineHeight="1.5">{t("lanTransfer.codeRestartHint")}</Text>
              )}
            </Box>

            <Text fontSize="xs" color={textColor}>{t("lanTransfer.leaveHint")}</Text>
          </VStack>
        </Box>

        {/* 扫码配对卡 */}
        <Box {...cardProps}>
          <Text fontWeight="600" fontSize="md" mb={4}>{t("lanTransfer.pairCardTitle")}</Text>
          {pairString ? (
            <HStack spacing={5} align="center" flexWrap="wrap">
              <Box bg="white" p={3} borderRadius="lg" borderWidth="1px" borderColor={borderColor} flexShrink={0}>
                <QRCodeCanvas value={pairString} size={148} level="M" />
              </Box>
              <VStack align="start" spacing={3} flex="1" minW="180px">
                <Badge colorScheme="blue" px={2} py={0.5} borderRadius="md">
                  <QrCode size={12} style={{ display: "inline", verticalAlign: "middle", marginRight: 4 }} />
                  {t("lanTransfer.scanPair")}
                </Badge>
                <Box minW={0} w="full">
                  <Text fontSize="xs" color={textColor} mb={0.5}>{t("lanTransfer.peerFillLabel")}</Text>
                  <Text fontFamily="mono" fontSize="lg" fontWeight="700">{myEndpoint}</Text>
                </Box>
                <HStack spacing={2} flexWrap="wrap">
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<Copy size={13} />}
                    onClick={() => void copyText(myEndpoint)}
                    isDisabled={!myEndpoint}
                    whiteSpace="nowrap"
                    flexShrink={0}
                  >
                    {t("lanTransfer.copyAddr")}
                  </Button>
                  <Button
                    size="sm"
                    h={inputH}
                    variant="outline"
                    leftIcon={<Copy size={14} />}
                    onClick={() => void copyText(pairString)}
                    title={t("lanTransfer.copyPairTip")}
                    whiteSpace="nowrap"
                    flexShrink={0}
                  >
                    {t("lanTransfer.copyPair")}
                  </Button>
                </HStack>
              </VStack>
            </HStack>
          ) : (
            <Box bg={boxBg} borderRadius="lg" p={4} textAlign="center">
              <Text fontSize="sm" color={textColor}>{t("lanTransfer.pairEmpty")}</Text>
            </Box>
          )}
        </Box>
      </SimpleGrid>

      {/* 发送、发现与历史 */}
      <Box {...cardProps}>
        <Tabs
          size="sm"
          variant="enclosed"
          isLazy
          sx={{
            "& .chakra-tabs__tab[aria-selected=true]": {
              color: getActiveColor(),
              borderTopColor: getActiveColor(),
              borderBottomColor: cardBg,
            },
            "& .chakra-tabs__tab": { fontSize: "sm" },
          }}
        >
          <TabList flexWrap="wrap" rowGap={1}>
            <Tab fontWeight="600">{t("lanTransfer.tabSend")}</Tab>
            <Tab fontWeight="600">{t("lanTransfer.tabPeers")}</Tab>
            <Tab fontWeight="600" onClick={() => void refreshHistory()}>
              {t("lanTransfer.tabHistory")} ({history.length})
            </Tab>
          </TabList>
          <TabPanels>
            <TabPanel px={0} pt={4}>
              <VStack align="stretch" spacing={4}>
                <Box>
                  <Flex align="center" justify="space-between" gap={2} mb={1.5} flexWrap="wrap">
                    <Text fontSize="xs" color={textColor}>{t("lanTransfer.localIpSendHint", { ip: localIp || t("lanTransfer.noLocalIp") })}</Text>
                    {localIp && (
                      <Button
                        size="xs"
                        variant="ghost"
                        leftIcon={<Copy size={11} />}
                        onClick={() => void copyText(localIp)}
                        whiteSpace="nowrap"
                        flexShrink={0}
                      >
                        {t("lanTransfer.copyIp")}
                      </Button>
                    )}
                  </Flex>
                  <Flex direction={{ base: "column", md: "row" }} gap={2} align={{ base: "stretch", md: "center" }}>
                    <Input
                      size="sm"
                      h={inputH}
                      flex="1"
                      minW={0}
                      placeholder={t("lanTransfer.targetPlaceholder")}
                      value={peerInput}
                      onChange={(e) => setPeerInput(e.target.value)}
                    />
                    <Button
                      size="sm"
                      h={inputH}
                      px={4}
                      flexShrink={0}
                      whiteSpace="nowrap"
                      leftIcon={<Send size={14} />}
                      bg={getActiveColor()}
                      color="white"
                      _hover={{ bg: getHoverColor() }}
                      isDisabled={queueRunning}
                      title={t("lanTransfer.pickSendHint")}
                      data-testid="lan-pick-file-btn"
                      onClick={() => void pickAndSend(peerInput.trim())}
                    >
                      {t("lanTransfer.pickSend")}
                    </Button>
                    <Button
                      size="sm"
                      h={inputH}
                      w={inputH}
                      flexShrink={0}
                      variant="outline"
                      aria-label={t("lanTransfer.diagnoseBtn")}
                      title={t("lanTransfer.diagnoseBtn")}
                      isDisabled={busy}
                      onClick={() => void diagnose(peerInput)}
                    >
                      <Zap size={15} />
                    </Button>
                  </Flex>
                  <Text fontSize="xs" color={textColor} mt={1.5}>{t("lanTransfer.pickSendHint")}</Text>
                </Box>

                <Box>
                  <Text fontSize="xs" color={textColor} mb={1.5}>{t("lanTransfer.sendCodeLabel")}</Text>
                  <Input
                    size="sm"
                    h={inputH}
                    value={sendCode}
                    onChange={(e) => setSendCode(normalizeLanCodeInput(e.target.value))}
                    fontFamily="mono"
                    letterSpacing="1px"
                    fontWeight="600"
                    placeholder={t("lanTransfer.sendCodePlaceholder")}
                    minW={0}
                  />
                </Box>

                <Flex direction={{ base: "column", sm: "row" }} gap={2} align={{ base: "stretch", sm: "center" }}>
                  <Input
                    size="sm"
                    h={inputH}
                    flex="1"
                    minW={0}
                    placeholder={t("lanTransfer.importPlaceholder")}
                    value={pairImport}
                    onChange={(e) => setPairImport(e.target.value)}
                  />
                  <Button size="sm" h={inputH} onClick={importPair} flexShrink={0} whiteSpace="nowrap" variant="outline">
                    {t("lanTransfer.importPair")}
                  </Button>
                </Flex>

                <Flex align="center" gap={3} flexWrap="wrap">
                  <Text fontSize="sm" color={textColor} flexShrink={0}>{t("lanTransfer.conflictLabel")}</Text>
                  <CustomSelect
                    aria-label="conflict-policy-select"
                    size="sm"
                    width="280px"
                    value={conflictPolicy}
                    onChange={(v) => setConflictPolicy(v as "rename" | "skip" | "ask")}
                    options={[
                      { value: "rename", label: t("lanTransfer.conflictRename") },
                      { value: "skip", label: t("lanTransfer.conflictSkip") },
                      { value: "ask", label: t("lanTransfer.conflictAsk") },
                    ]}
                  />
                </Flex>

                {diagCard}

                {queue.length > 0 && (
                  <VStack align="stretch" spacing={2} maxH="260px" overflowY="auto">
                    {queue.map((q) => (
                      <Box key={q.id} bg={boxBg} p={3} borderRadius="md" minW={0}>
                        <Flex justify="space-between" align="center" gap={2} fontSize="xs" flexWrap="wrap">
                          <Text fontWeight="600" minW={0} flex="1" overflowWrap="anywhere">{q.name}</Text>
                          <HStack spacing={2} flexShrink={0}>
                            <Badge colorScheme={q.status === "done" ? "green" : q.status === "failed" ? "red" : q.status === "sending" ? "orange" : "gray"}>
                              {qStatusLabel(q.status)}
                            </Badge>
                            {q.speed > 0 && <Text>{q.speed.toFixed(1)} MB/s</Text>}
                            {(q.status === "failed" || q.status === "pending") && (
                              <Button
                                size="xs"
                                variant="outline"
                                aria-label={`${t("lanTransfer.retry")} ${q.name}`}
                                isDisabled={queueRunning}
                                onClick={() =>
                                  void runQueue(q.targetPeer || peerInput.trim(), [
                                    { ...q, status: "pending", progress: 0, detail: t("lanTransfer.preparingSend") },
                                  ])
                                }
                              >
                                {t("lanTransfer.retry")}
                              </Button>
                            )}
                            {q.status !== "sending" && (
                              <Button
                                size="xs"
                                variant="ghost"
                                colorScheme="red"
                                aria-label={`${t("lanTransfer.remove")} ${q.name}`}
                                isDisabled={queueRunning}
                                onClick={() => updateQueue(queueRef.current.filter((item) => item.id !== q.id))}
                              >
                                {t("lanTransfer.remove")}
                              </Button>
                            )}
                          </HStack>
                        </Flex>
                        <Progress value={q.progress} size="xs" mt={2} colorScheme="blue" borderRadius="sm" />
                        <Text fontSize="xs" color={textColor} mt={1} overflowWrap="anywhere">{q.detail}</Text>
                      </Box>
                    ))}
                  </VStack>
                )}
              </VStack>
            </TabPanel>

            <TabPanel px={0} pt={4}>
              <VStack align="stretch" spacing={3}>
                <HStack flexWrap="wrap" gap={2}>
                  <Button size="sm" h={inputH} leftIcon={<RefreshCw size={13} />} isDisabled={busy} onClick={() => void discover()}>
                    {t("lanTransfer.discoverBtn")}
                  </Button>
                </HStack>
                {peers.length === 0 && (
                  <Text fontSize="xs" color={textColor}>{t("lanTransfer.noPeers")}</Text>
                )}
                {peers.map((p) => (
                  <Flex key={p.addr} justify="space-between" align="center" gap={2} bg={boxBg} px={3} py={2.5} borderRadius="md" flexWrap="wrap">
                    <Box minW={0}>
                      <Text fontSize="sm" fontWeight="600" overflowWrap="anywhere">{p.name}</Text>
                      <Text fontSize="xs" color={textColor}>{p.addr}</Text>
                    </Box>
                    <HStack spacing={2}>
                      <Button size="sm" variant="outline" onClick={() => void diagnose(p.addr)}>
                        {t("lanTransfer.diagnoseBtn")}
                      </Button>
                      <Button
                        size="sm"
                        bg={getActiveColor()}
                        color="white"
                        _hover={{ bg: getHoverColor() }}
                        leftIcon={<Send size={13} />}
                        onClick={() => void pickAndSend(p.addr)}
                      >
                        {t("lanTransfer.sendBtn")}
                      </Button>
                    </HStack>
                  </Flex>
                ))}
                {diagCard}
              </VStack>
            </TabPanel>

            <TabPanel px={0} pt={4}>
              <VStack align="stretch" spacing={3}>
                <Flex justify="space-between" gap={2} flexWrap="wrap">
                  <Button size="sm" variant="outline" leftIcon={<RefreshCw size={13} />} onClick={() => void refreshHistory()}>
                    {t("lanTransfer.refresh")}
                  </Button>
                  <Button
                    size="sm"
                    colorScheme="red"
                    variant="ghost"
                    leftIcon={<Trash2 size={13} />}
                    onClick={async () => {
                      try {
                        await clearLanTransferHistory();
                        setHistory([]);
                      } catch (e) {
                        setMessage(String(e));
                      }
                    }}
                  >
                    {t("lanTransfer.clearHistory")}
                  </Button>
                </Flex>
                <Divider />
                <VStack align="stretch" spacing={2} maxH="300px" overflowY="auto">
                  {history.length === 0 && (
                    <Text fontSize="sm" color={textColor}>{t("lanTransfer.emptyHistory")}</Text>
                  )}
                  {history.map((h) => (
                    <Box key={h.id} bg={boxBg} p={3} borderRadius="md" minW={0}>
                      <Flex justify="space-between" gap={2} fontSize="sm" flexWrap="wrap">
                        <Text fontWeight="600" flex="1" minW={0} overflowWrap="anywhere">
                          {h.direction === "send" ? t("lanTransfer.dirSend") : t("lanTransfer.dirRecv")} {h.name}
                        </Text>
                        <Badge colorScheme={h.result === "success" ? "green" : h.result === "failed" ? "red" : "gray"} flexShrink={0}>
                          {historyResultLabel(h.result)}
                        </Badge>
                      </Flex>
                      <Text fontSize="xs" color={textColor} mt={1} overflowWrap="anywhere">
                        {formatBytes(h.size)} · {(h.duration_ms / 1000).toFixed(2)}s · {h.speed_mbps.toFixed(1)} MB/s ·{" "}
                        {new Date(h.timestamp_ms).toLocaleString()}
                      </Text>
                      {h.error && (
                        <Text fontSize="xs" color="red.500" mt={1} overflowWrap="anywhere">
                          {t("lanTransfer.failReason")} {h.error}
                        </Text>
                      )}
                    </Box>
                  ))}
                </VStack>
              </VStack>
            </TabPanel>
          </TabPanels>
        </Tabs>

        {message && (
          <Box bg={boxBg} px={3} py={2.5} borderRadius="md" mt={4} role="status" minW={0}>
            <Text fontSize="sm" color={textColor} overflowWrap="anywhere">{message}</Text>
          </Box>
        )}
      </Box>
    </VStack>
  );
}
