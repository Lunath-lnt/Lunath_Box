/**
 * 右键菜单防护面板。
 *
 * 三件事：给受管的注册表根键加"禁止新增"的拒绝项；后台周期性复查，把基线之外的陌生菜单项记下来；
 * 同一个条目在时间窗内重复出现到阈值就强制阻止（删除 + 占位键拒绝 ACL），并留下可查的事件流水。
 */
import { Box, Text, VStack, HStack, Button, Badge, Switch, Input, Spinner, Tooltip, useColorModeValue, useToast } from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { BellOff, Copy, RefreshCw, ScanSearch, ShieldCheck, ShieldOff, Trash2 } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useVisibleInterval } from "@/hooks/use-visible-interval";

interface MenuEntry {
  id: string;
  root_label: string;
  root_category: string;
  verb: string;
  display: string;
  target: string;
  dll: string;
  state: string;
  root_locked: boolean;
}

interface GuardEvent {
  at: number;
  entry_id: string;
  display: string;
  root_label: string;
  action: string;
  detail: string;
  repeat: number;
}

interface BlockedRow {
  id: string;
  display: string;
  root_label: string;
  at: number;
  stub_locked: boolean;
}

interface RootRow {
  id: string;
  label: string;
  category: string;
  exists: boolean;
  locked: boolean;
  entries: number;
}

interface GuardSettings {
  enabled: boolean;
  interval_secs: number;
  window_secs: number;
  repeat_limit: number;
  remove_on_first_sight: boolean;
  lock_roots: boolean;
}

interface GuardView {
  settings: GuardSettings;
  running: boolean;
  baseline_count: number;
  blocked: BlockedRow[];
  locked_roots: string[];
  roots: RootRow[];
  events: GuardEvent[];
  last_scan_at: number;
  removed_total: number;
  blocked_total: number;
  elevated: boolean;
}

const FILTERS = ["all", "unknown", "trusted", "blocked"] as const;

function clockText(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export default function ContextGuardPanel() {
  const { t } = useTranslation();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const labelColor = useColorModeValue("gray.700", "#cccccc");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const rowBorder = useColorModeValue("gray.200", "whiteAlpha.200");

  const [view, setView] = useState<GuardView | null>(null);
  const [entries, setEntries] = useState<MenuEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const [keyword, setKeyword] = useState("");
  const [draft, setDraft] = useState<GuardSettings | null>(null);
  const [failures, setFailures] = useState<string[]>([]);

  const loadState = useCallback(async () => {
    try {
      const v = await invoke<GuardView>("guard_get_state");
      setView(v);
      setDraft((prev) => (prev && JSON.stringify(prev) === JSON.stringify(v.settings) ? prev : v.settings));
    } catch (err) {
      console.error("guard_get_state failed:", err);
    }
  }, []);

  const loadEntries = useCallback(async () => {
    setLoading(true);
    try {
      setEntries(await invoke<MenuEntry[]>("guard_scan_entries"));
    } catch (err) {
      console.error("guard_scan_entries failed:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadState();
    loadEntries();
  }, [loadState, loadEntries]);

  // 守卫线程每轮扫描都会广播事件，界面跟着刷新计数与流水
  useEffect(() => {
    const unsub = listen<GuardEvent>("context-guard", () => {
      loadState();
    });
    return () => {
      unsub.then((fn) => fn()).catch(() => {});
    };
  }, [loadState]);

  // 面板开着时每 5 秒回读一次总览（扫描间隔本身由后端控制）。
  // 改用 useVisibleInterval：文档隐藏/窗口失焦时暂停，恢复时立即补一次 ——
  // 用户切进游戏后这 5s 一次的 guard_get_state 就是纯浪费（后台 CPU 与 IPC）。
  useVisibleInterval(loadState, 5000);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return entries.filter((e) => {
      if (filter !== "all" && e.state !== filter) return false;
      if (!kw) return true;
      return (
        e.display.toLowerCase().includes(kw) ||
        e.verb.toLowerCase().includes(kw) ||
        e.target.toLowerCase().includes(kw) ||
        e.dll.toLowerCase().includes(kw) ||
        e.root_label.toLowerCase().includes(kw)
      );
    });
  }, [entries, filter, keyword]);

  const run = useCallback(
    async (label: string, fn: () => Promise<unknown>, after?: () => void) => {
      setBusy(true);
      try {
        await fn();
        toast({ title: label, status: "success", duration: 2000, isClosable: true });
      } catch (err) {
        toast({
          title: t("contextMenu.guardError"),
          description: typeof err === "string" ? err : String(err),
          status: "error",
          duration: 5000,
          isClosable: true,
        });
      } finally {
        setBusy(false);
        loadState();
        loadEntries();
        after?.();
      }
    },
    [toast, t, loadState, loadEntries]
  );

  const toggleGuard = useCallback(
    (enabled: boolean) => {
      run(enabled ? t("contextMenu.guardStarted") : t("contextMenu.guardStopped"), () =>
        invoke("guard_set_enabled", { enabled })
      );
    },
    [run, t]
  );

  const toggleLock = useCallback(
    (enable: boolean) => {
      run(enable ? t("contextMenu.guardLockOnToast") : t("contextMenu.guardLockOffToast"), async () => {
        const bad = await invoke<string[]>("guard_set_lock", { enable });
        setFailures(bad);
        if (bad.length) {
          toast({
            title: t("contextMenu.guardLockFailures"),
            description: bad.slice(0, 4).join("；"),
            status: "warning",
            duration: 7000,
            isClosable: true,
          });
        }
      });
    },
    [run, t, toast]
  );

  const saveSettings = useCallback(() => {
    if (!draft) return;
    run(t("contextMenu.guardSaved"), () =>
      invoke("guard_set_settings", {
        input: {
          interval_secs: draft.interval_secs,
          window_secs: draft.window_secs,
          repeat_limit: draft.repeat_limit,
          remove_on_first_sight: draft.remove_on_first_sight,
        },
      })
    );
  }, [draft, run, t]);

  const lockedCount = view?.locked_roots.length ?? 0;
  const rootsTotal = view?.roots.length ?? 0;

  return (
    <VStack align="stretch" spacing={4}>
      <Text fontSize="sm" color={subColor}>
        {t("contextMenu.guardDesc")}
      </Text>

      <LiquidGlassCard p={5}>
        <VStack align="stretch" spacing={3}>
          <HStack justify="space-between" flexWrap="wrap">
            <HStack spacing={2}>
              {view?.running ? <ShieldCheck size={16} color="#22C55E" /> : <ShieldOff size={16} color={subColor} />}
              <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
                {t("contextMenu.guardTitle")}
              </Text>
            </HStack>
            <HStack spacing={3}>
              <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={view?.running ? "green" : "gray"}>
                {view?.running ? t("contextMenu.guardRunning") : t("contextMenu.guardIdle")}
              </Badge>
              <Switch size="sm" isChecked={!!view?.running} isDisabled={busy} onChange={(e) => toggleGuard(e.target.checked)} colorScheme="blue" />
            </HStack>
          </HStack>
          <HStack spacing={5} wrap="wrap" fontSize="xs" color={labelColor}>
            <Text>
              {t("contextMenu.guardLastScan")}: {view && view.last_scan_at ? clockText(view.last_scan_at) : t("contextMenu.guardNever")}
            </Text>
            <Text>
              {t("contextMenu.guardRemovedTotal")}: {view?.removed_total ?? 0}
            </Text>
            <Text>
              {t("contextMenu.guardBlockedTotal")}: {view?.blocked_total ?? 0}
            </Text>
            <Text>
              {t("contextMenu.guardBaselineCount")}: {view?.baseline_count ?? 0}
            </Text>
            <Text>
              {t("contextMenu.guardLockedRoots")}: {lockedCount}/{rootsTotal}
            </Text>
          </HStack>
          {view && !view.elevated && (
            <Text fontSize="xs" color="#DD6B20">
              {t("contextMenu.guardElevateHint")}
            </Text>
          )}
          <HStack spacing={2} wrap="wrap">
            <Button size="sm" variant="outline" leftIcon={<ScanSearch size={13} />} isDisabled={busy} onClick={() => run(t("contextMenu.guardScanDone"), () => invoke("guard_scan_now"))}>
              {t("contextMenu.guardScanNow")}
            </Button>
            <Button size="sm" variant="outline" leftIcon={<RefreshCw size={13} />} isDisabled={busy} onClick={() => run(t("contextMenu.guardBaselineDone"), () => invoke("guard_rebuild_baseline"))}>
              {t("contextMenu.guardRebuildBaseline")}
            </Button>
            <Button size="sm" variant="ghost" leftIcon={<Trash2 size={13} />} isDisabled={busy} onClick={() => run(t("contextMenu.guardEventsCleared"), () => invoke("guard_clear_events"))}>
              {t("contextMenu.guardClearEvents")}
            </Button>
          </HStack>
        </VStack>
      </LiquidGlassCard>

      <LiquidGlassCard p={5}>
        <VStack align="stretch" spacing={3}>
          <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
            {t("contextMenu.guardLockTitle")}
          </Text>
          <Text fontSize="xs" color={subColor}>
            {t("contextMenu.guardLockDesc")}
          </Text>
          <HStack justify="space-between" flexWrap="wrap">
            <HStack spacing={2}>
              <BellOff size={15} color={activeColor} />
              <Text fontSize="sm" color={labelColor}>
                {t("contextMenu.guardLockSwitch")}
              </Text>
            </HStack>
            <Switch size="sm" isChecked={!!view?.settings.lock_roots} isDisabled={busy} onChange={(e) => toggleLock(e.target.checked)} colorScheme="red" />
          </HStack>
          {failures.length > 0 && (
            <Box p={3} borderRadius="lg" border="1px solid" borderColor={rowBorder} fontSize="xs" color="#E53E3E">
              {failures.slice(0, 6).map((line) => (
                <Text key={line} wordBreak="break-all">
                  {line}
                </Text>
              ))}
            </Box>
          )}
          <Box maxH="min(11.875rem, 45vh)" overflowY="auto">
            <VStack align="stretch" spacing={1}>
              {(view?.roots ?? []).map((root) => (
                <HStack key={root.id} justify="space-between" spacing={3} px={1} py={1} borderBottom="1px solid" borderColor={rowBorder}>
                  <Text fontSize="xs" color={labelColor} noOfLines={1}>
                    {root.label}
                  </Text>
                  <HStack spacing={3}>
                    <Text fontSize="xs" color={subColor}>
                      {t("contextMenu.guardRootEntries", { n: root.entries })}
                    </Text>
                    <Badge px={2} py={0.5} borderRadius="full" fontSize="0.625rem" colorScheme={!root.exists ? "gray" : root.locked ? "green" : "orange"}>
                      {!root.exists
                        ? t("contextMenu.guardRootMissing")
                        : root.locked
                          ? t("contextMenu.guardRootLocked")
                          : t("contextMenu.guardRootUnlocked")}
                    </Badge>
                  </HStack>
                </HStack>
              ))}
            </VStack>
          </Box>
        </VStack>
      </LiquidGlassCard>

      <LiquidGlassCard p={5}>
        <VStack align="stretch" spacing={3}>
          <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
            {t("contextMenu.guardSettingsTitle")}
          </Text>
          <HStack spacing={3} wrap="wrap">
            <Box flex={1} minW="min(10.625rem, 100%)">
              <Text fontSize="xs" color={labelColor} mb={1}>
                {t("contextMenu.guardInterval")}
              </Text>
              <CustomSelect
                value={String(draft?.interval_secs ?? 45)}
                onChange={(v) => setDraft((d) => (d ? { ...d, interval_secs: Number(v) } : d))}
                options={[
                  { value: "15", label: t("contextMenu.guardSec15") },
                  { value: "45", label: t("contextMenu.guardSec45") },
                  { value: "120", label: t("contextMenu.guardSec120") },
                  { value: "600", label: t("contextMenu.guardSec600") },
                ]}
                width="min(9.375rem, 100%)"
              />
            </Box>
            <Box flex={1} minW="min(10.625rem, 100%)">
              <Text fontSize="xs" color={labelColor} mb={1}>
                {t("contextMenu.guardWindow")}
              </Text>
              <CustomSelect
                value={String(draft?.window_secs ?? 600)}
                onChange={(v) => setDraft((d) => (d ? { ...d, window_secs: Number(v) } : d))}
                options={[
                  { value: "120", label: t("contextMenu.guardWin2") },
                  { value: "600", label: t("contextMenu.guardWin10") },
                  { value: "1800", label: t("contextMenu.guardWin30") },
                  { value: "7200", label: t("contextMenu.guardWin120") },
                ]}
                width="min(9.375rem, 100%)"
              />
            </Box>
            <Box flex={1} minW="min(10.625rem, 100%)">
              <Text fontSize="xs" color={labelColor} mb={1}>
                {t("contextMenu.guardRepeatLimit")}
              </Text>
              <CustomSelect
                value={String(draft?.repeat_limit ?? 2)}
                onChange={(v) => setDraft((d) => (d ? { ...d, repeat_limit: Number(v) } : d))}
                options={[
                  { value: "1", label: t("contextMenu.guardOnce") },
                  { value: "2", label: t("contextMenu.guardTwice") },
                  { value: "3", label: t("contextMenu.guardThrice") },
                  { value: "5", label: t("contextMenu.guardFive") },
                ]}
                width="min(9.375rem, 100%)"
              />
            </Box>
          </HStack>
          <HStack justify="space-between" flexWrap="wrap">
            <VStack align="start" spacing={0}>
              <Text fontSize="sm" color={labelColor}>
                {t("contextMenu.guardRemoveFirst")}
              </Text>
              <Text fontSize="xs" color={subColor}>
                {t("contextMenu.guardRemoveFirstDesc")}
              </Text>
            </VStack>
            <Switch
              size="sm"
              isChecked={!!draft?.remove_on_first_sight}
              onChange={(e) => setDraft((d) => (d ? { ...d, remove_on_first_sight: e.target.checked } : d))}
              colorScheme="orange"
            />
          </HStack>
          <HStack spacing={2}>
            <Button size="sm" colorScheme="blue" isDisabled={busy || !draft} onClick={saveSettings}>
              {t("contextMenu.guardSave")}
            </Button>
            <Text fontSize="xs" color={subColor}>
              {t("contextMenu.guardRepeatHint", { limit: draft?.repeat_limit ?? 2, window: Math.round((draft?.window_secs ?? 600) / 60) })}
            </Text>
          </HStack>
        </VStack>
      </LiquidGlassCard>

      <LiquidGlassCard p={5}>
        <VStack align="stretch" spacing={3}>
          <HStack justify="space-between" flexWrap="wrap">
            <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
              {t("contextMenu.guardEntriesTitle")}
            </Text>
            <Box w="min(12.5rem, 100%)">
              <Input size="xs" placeholder={t("contextMenu.guardSearch")} value={keyword} onChange={(e) => setKeyword(e.target.value)} />
            </Box>
          </HStack>
          <HStack spacing={2} wrap="wrap">
            {FILTERS.map((f) => (
              <Button key={f} size="xs" variant={filter === f ? "solid" : "outline"} colorScheme="blue" onClick={() => setFilter(f)}>
                {t(`contextMenu.guardFilter_${f}`)}
              </Button>
            ))}
            <HStack spacing={1}>
              {loading && <Spinner size="xs" />}
              <Text fontSize="xs" color={subColor}>
                {t("contextMenu.guardFilteredCount", { n: filtered.length })}
              </Text>
            </HStack>
          </HStack>

          {filtered.length === 0 && !loading && (
            <Text fontSize="sm" color={subColor}>
              {t("contextMenu.guardNoEntries")}
            </Text>
          )}

          <Box maxH="min(20rem, 60vh)" overflowY="auto">
            <VStack align="stretch" spacing={1}>
              {filtered.map((e) => (
                <HStack key={e.id} spacing={3} py={1} px={1} borderBottom="1px solid" borderColor={rowBorder} align="flex-start">
                  <VStack align="start" spacing={0} flex={1}>
                    <HStack spacing={2}>
                      <Text fontSize="sm" color={mainTextColor} noOfLines={1}>
                        {e.display}
                      </Text>
                      <Badge px={1.5} py={0.5} borderRadius="full" fontSize="0.625rem" colorScheme={e.state === "blocked" ? "red" : e.state === "trusted" ? "green" : "orange"}>
                        {t(`contextMenu.guardState_${e.state}`)}
                      </Badge>
                    </HStack>
                    <Text fontSize="xs" color={subColor} noOfLines={2} wordBreak="break-all">
                      {e.root_label} · {e.dll || e.target || e.verb}
                    </Text>
                  </VStack>
                  <HStack spacing={1}>
                    <Tooltip label={t("contextMenu.guardCopyPath")} placement="top">
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={t("contextMenu.guardCopyPath")}
                        leftIcon={<Copy size={12} />}
                        onClick={() => {
                          navigator.clipboard
                            .writeText(`${e.id.replace(/\|/g, "\\")}`)
                            .then(() => toast({ title: t("contextMenu.guardCopied"), status: "success", duration: 1500, isClosable: true }))
                            .catch(() => {});
                        }}
                      />
                    </Tooltip>
                    {e.state === "blocked" ? (
                      <Button size="xs" variant="outline" colorScheme="blue" isDisabled={busy} onClick={() => run(t("contextMenu.guardUnblockedToast"), () => invoke("guard_unblock_entry", { entryId: e.id }))}>
                        {t("contextMenu.guardUnblock")}
                      </Button>
                    ) : (
                      <>
                        <Button size="xs" variant="outline" colorScheme="green" isDisabled={busy} onClick={() => run(t("contextMenu.guardTrustedToast"), () => invoke("guard_trust_entry", { entryId: e.id }))}>
                          {t("contextMenu.guardTrust")}
                        </Button>
                        <Button size="xs" variant="outline" colorScheme="red" isDisabled={busy} onClick={() => run(t("contextMenu.guardBlockedToast"), () => invoke("guard_block_entry", { entryId: e.id }))}>
                          {t("contextMenu.guardBlock")}
                        </Button>
                      </>
                    )}
                  </HStack>
                </HStack>
              ))}
            </VStack>
          </Box>

          {(view?.blocked.length ?? 0) > 0 && (
            <VStack align="stretch" spacing={2}>
              <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
                {t("contextMenu.guardBlockedTitle")}
              </Text>
              {(view?.blocked ?? []).map((b) => (
                <HStack key={b.id} justify="space-between" spacing={3}>
                  <VStack align="start" spacing={0}>
                    <Text fontSize="xs" color={labelColor}>
                      {b.display}
                    </Text>
                    <Text fontSize="0.625rem" color={subColor}>
                      {b.root_label} · {clockText(b.at)} · {b.stub_locked ? t("contextMenu.guardStubLocked") : t("contextMenu.guardStubUnlocked")}
                    </Text>
                  </VStack>
                  <Button size="xs" variant="outline" isDisabled={busy} onClick={() => run(t("contextMenu.guardUnblockedToast"), () => invoke("guard_unblock_entry", { entryId: b.id }))}>
                    {t("contextMenu.guardUnblock")}
                  </Button>
                </HStack>
              ))}
            </VStack>
          )}
        </VStack>
      </LiquidGlassCard>

      <LiquidGlassCard p={5}>
        <VStack align="stretch" spacing={2}>
          <Text fontSize="sm" fontWeight="bold" color={mainTextColor}>
            {t("contextMenu.guardEventsTitle")}
          </Text>
          {(view?.events.length ?? 0) === 0 && (
            <Text fontSize="sm" color={subColor}>
              {t("contextMenu.guardNoEvents")}
            </Text>
          )}
          <Box maxH="min(15rem, 50vh)" overflowY="auto">
            <VStack align="stretch" spacing={1}>
              {(view?.events ?? []).map((ev, i) => (
                <HStack key={`${ev.at}-${i}`} spacing={3} align="flex-start">
                  <Text fontSize="xs" color={subColor} minW="4rem">
                    {clockText(ev.at)}
                  </Text>
                  <Badge px={1.5} py={0.5} borderRadius="full" fontSize="0.625rem" colorScheme={ev.action === "force_blocked" || ev.action === "re_blocked" ? "red" : ev.action === "noticed" ? "orange" : "gray"}>
                    {t(`contextMenu.guardEv_${ev.action}`)}
                  </Badge>
                  <VStack align="start" spacing={0} flex={1}>
                    <Text fontSize="xs" color={mainTextColor}>
                      {ev.display || ev.root_label}
                      {ev.repeat > 0 ? ` · ${t("contextMenu.guardEvRepeat", { n: ev.repeat })}` : ""}
                    </Text>
                    <Text fontSize="0.625rem" color={subColor} wordBreak="break-all">
                      {ev.detail}
                    </Text>
                  </VStack>
                </HStack>
              ))}
            </VStack>
          </Box>
        </VStack>
      </LiquidGlassCard>
    </VStack>
  );
}
