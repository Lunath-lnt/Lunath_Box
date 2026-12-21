/**
 * 云盘直链解析（内置工具）。
 *
 * 解析在云端完成，本页只调 API、拿直链，不接触也不展示任何网盘登录态。
 * 删除操作先进入 30 天回收站；回收站内可由用户确认后立即永久删除。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  Badge,
  Box,
  Button,
  Checkbox,
  Divider,
  HStack,
  Heading,
  Icon,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  InputRightElement,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  Progress,
  Tag,
  Text,
  Tooltip,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import {
  Archive,
  ArrowLeft,
  Clock3,
  ClipboardPaste,
  Cloud,
  Copy,
  ExternalLink,
  FileArchive,
  KeyRound,
  Link2,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Trash2,
  UserRound,
  WifiOff,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { CustomSelect } from "@/components/special/custom-select";
import {
  CloudlinkError,
  type CloudLinkItem,
  type CloudProvider,
  type CloudSession,
  type CloudServerStatus,
  type QuotaInfo,
  TRASH_RETENTION_MS,
  analyzeShareText,
  buildDirectLinkUrl,
  deleteLink,
  filterAndSortCloudLinks,
  formatSize,
  getServerStatus,
  isDemoCloudDrive,
  isTrashExpired,
  listLinks,
  login,
  logout,
  me,
  normalizeCloudLinkItem,
  partitionCloudLinks,
  purgeLink,
  register,
  resolveLink,
  runSequentialLinkBatch,
  trashCountdown,
  type CloudLinkSort,
  type ResolvedLink,
} from "@/lib/cloudlink";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { hexToRgba } from "@/lib/color-utils";

type Mode = "login" | "register";

const AUTOPASTE_KEY = "lunathbox_clouddrive_autopaste";

async function readClipboardText(): Promise<string> {
  try {
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      const mod = await import("@tauri-apps/plugin-clipboard-manager");
      return (await mod.readText()) || "";
    }
  } catch {
    /* 退回浏览器剪贴板 */
  }
  try {
    return (await navigator.clipboard.readText()) || "";
  } catch {
    return "";
  }
}

async function writeClipboardText(text: string): Promise<boolean> {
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

const PROVIDER_META: Record<CloudProvider, { labelKey: string; labelFallback: string; color: string }> = {
  lanzou: {
    labelKey: "providerLanzou",
    labelFallback: "蓝奏云",
    color: "#2563EB",
  },
  youxiang: {
    labelKey: "providerYouxiang",
    labelFallback: "蓝奏云优享",
    color: "#7C3AED",
  },
};

export default function CloudDrivePage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const island = useDynamicIsland();
  const { getActiveColor, getContrastTextColor } = useThemeColor();
  const adaptiveTitle = useAdaptiveTextColor();
  const cancelPurgeRef = useRef<HTMLButtonElement>(null);

  const headingColor = useColorModeValue("gray.800", "white");
  const subTextColor = useColorModeValue("gray.500", "gray.400");
  const cardBg = useColorModeValue("white", "rgba(20, 24, 33, 0.96)");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const inputBg = useColorModeValue("white", "whiteAlpha.100");
  const softBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const modalBg = useColorModeValue("white", "#171b22");

  const activeColor = getActiveColor();
  const activeTextColor = getContrastTextColor();
  const activeSoftBg = hexToRgba(activeColor, 0.12);
  const activeBorder = hexToRgba(activeColor, 0.34);
  const activeHover = hexToRgba(activeColor, 0.84);

  const [session, setSession] = useState<CloudSession | null>(null);
  const [checking, setChecking] = useState(true);
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [banned, setBanned] = useState(false);

  const [provider, setProvider] = useState<CloudProvider>("lanzou");
  const [shareUrl, setShareUrl] = useState("");
  const [pwd, setPwd] = useState("");
  const [resolving, setResolving] = useState(false);
  const [result, setResult] = useState<ResolvedLink | null>(null);
  const [errorText, setErrorText] = useState("");

  const [items, setItems] = useState<CloudLinkItem[]>([]);
  const [quota, setQuota] = useState<QuotaInfo>({ used: 0, limit: 30 });
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [linkQuery, setLinkQuery] = useState("");
  const [linkProvider, setLinkProvider] = useState<CloudProvider | "all">("all");
  const [linkSort, setLinkSort] = useState<CloudLinkSort>("newest");
  const [selectedActiveIds, setSelectedActiveIds] = useState<string[]>([]);
  const [selectedTrashIds, setSelectedTrashIds] = useState<string[]>([]);

  const [trashOpen, setTrashOpen] = useState(false);
  const [pendingPurge, setPendingPurge] = useState<CloudLinkItem[] | null>(null);
  const [purgeBusyId, setPurgeBusyId] = useState<string | null>(null);
  const [purgeError, setPurgeError] = useState("");
  const [clock, setClock] = useState(Date.now());
  const [serverStatus, setServerStatus] = useState<CloudServerStatus | null>(null);
  const [serverStatusBusy, setServerStatusBusy] = useState(true);
  const [serverStatusError, setServerStatusError] = useState(false);

  const [autoPaste, setAutoPaste] = useState(() => {
    try {
      const raw = localStorage.getItem(AUTOPASTE_KEY);
      return raw === null ? true : raw === "1";
    } catch {
      return true;
    }
  });
  const lastClipRef = useRef("");

  const tx = useCallback(
    (key: string, fallback: string, options?: Record<string, unknown>) =>
      t(`cloudDrive.${key}`, { defaultValue: fallback, ...options }) as string,
    [t],
  );

  const providerFilterOptions = useMemo(
    () => [
      { value: "all", label: tx("filterAll", "全部网盘") },
      { value: "lanzou", label: tx("providerLanzou", "蓝奏云") },
      { value: "youxiang", label: tx("providerYouxiang", "蓝奏云优享") },
    ],
    [tx],
  );
  const linkSortOptions = useMemo(
    () => [
      { value: "newest", label: tx("sortNewest", "最新创建") },
      { value: "oldest", label: tx("sortOldest", "最早创建") },
      { value: "name", label: tx("sortName", "按文件名") },
      { value: "size", label: tx("sortSize", "按文件大小") },
      { value: "access", label: tx("sortAccess", "按访问次数") },
    ],
    [tx],
  );

  const { active: activeLinks, trash: trashLinks } = useMemo(() => partitionCloudLinks(items), [items]);
  const visibleActiveLinks = useMemo(
    () =>
      filterAndSortCloudLinks(activeLinks, {
        query: linkQuery,
        provider: linkProvider,
        sort: linkSort,
      }),
    [activeLinks, linkQuery, linkProvider, linkSort],
  );
  const visibleTrashLinks = useMemo(
    () =>
      filterAndSortCloudLinks(trashLinks, {
        query: linkQuery,
        provider: linkProvider,
        sort: linkSort,
      }),
    [trashLinks, linkQuery, linkProvider, linkSort],
  );
  const selectedActive = useMemo(
    () => visibleActiveLinks.filter((item) => selectedActiveIds.includes(item.id)),
    [visibleActiveLinks, selectedActiveIds],
  );
  const selectedTrash = useMemo(
    () => visibleTrashLinks.filter((item) => selectedTrashIds.includes(item.id)),
    [visibleTrashLinks, selectedTrashIds],
  );
  const quotaUsed = quota.used || 0;
  const quotaLimit = quota.limit || 30;
  const quotaRatio = Math.min(100, Math.round((quotaUsed / Math.max(1, quotaLimit)) * 100));
  const serverPurgeBlocked = Boolean(
    serverStatusError || (serverStatus && !serverStatus.capabilities.permanentDelete),
  );

  const formatTimestamp = useCallback(
    (value: number | null | undefined) => {
      if (!value) return tx("unknownTime", "时间未知");
      try {
        return new Intl.DateTimeFormat(i18n.language || "zh", {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }).format(value);
      } catch {
        return new Date(value).toLocaleString();
      }
    },
    [i18n.language, tx],
  );

  const loadList = useCallback(async () => {
    setListBusy(true);
    setListError("");
    try {
      const data = await listLinks();
      setItems(data.items || []);
      setQuota(data.quota || { used: 0, limit: 30 });
    } catch (err) {
      if (err instanceof CloudlinkError && err.code === "UNAUTHENTICATED") {
        setSession(null);
        return;
      }
      setListError(err instanceof CloudlinkError ? err.message : tx("listLoadFailed", "直链列表加载失败"));
    } finally {
      setListBusy(false);
    }
  }, [tx]);

  const loadServerStatus = useCallback(async () => {
    setServerStatusBusy(true);
    setServerStatusError(false);
    try {
      setServerStatus(await getServerStatus());
    } catch {
      setServerStatus(null);
      setServerStatusError(true);
    } finally {
      setServerStatusBusy(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await me();
        if (alive) setSession(s);
      } catch {
        if (alive) setSession(null);
      } finally {
        if (alive) setChecking(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    void loadServerStatus();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadServerStatus();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [loadServerStatus]);

  useEffect(() => {
    if (session) void loadList();
  }, [session, loadList]);

  useEffect(() => {
    if (!trashOpen) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [trashOpen]);

  // 自动粘贴：只在页面可见、已登录、开关打开时读剪贴板，并自动切换通道。
  useEffect(() => {
    if (!autoPaste || !session) return;
    let stop = false;
    const tick = async () => {
      if (stop || document.visibilityState !== "visible") return;
      const text = await readClipboardText();
      if (!text || text === lastClipRef.current) return;
      if (!/https?:\/\//i.test(text)) return;
      const parsed = analyzeShareText(text);
      if (!parsed.url || !parsed.provider) return;
      lastClipRef.current = text;
      setShareUrl(parsed.url);
      setPwd(parsed.pwd);
      setProvider(parsed.provider);
      setErrorText("");
    };
    const timer = window.setInterval(tick, 1200);
    void tick();
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [autoPaste, session]);

  const toggleAutoPaste = (next: boolean) => {
    setAutoPaste(next);
    try {
      localStorage.setItem(AUTOPASTE_KEY, next ? "1" : "0");
    } catch {
      /* 忽略隐私模式写入失败 */
    }
  };

  const submitAuth = async () => {
    setAuthError("");
    if (!username.trim() || !password) {
      setAuthError(tx("authEmpty", "请输入用户名和密码"));
      return;
    }
    setAuthBusy(true);
    try {
      const s = mode === "register" ? await register(username.trim(), password) : await login(username.trim(), password);
      setSession(s);
      setPassword("");
      setBanned(false);
      // 真机跨站请求必须回读 me()，确认 WebView 真正记住了会话 cookie。
      try {
        await me();
      } catch {
        setSession(null);
        setAuthError(tx("cookieBlocked", "登录态未能保存，请检查浏览器的第三方 Cookie 设置后重试。"));
        return;
      }
      island({
        title: mode === "register" ? tx("registerOk", "注册成功，已登录") : tx("loginOk", "登录成功"),
        status: "success",
        duration: 2200,
        isClosable: true,
      });
    } catch (err) {
      if (err instanceof CloudlinkError && err.code === "ACCOUNT_BANNED") {
        setBanned(true);
        setAuthError("");
        island({
          status: "error",
          title: tx("bannedTitle", "账户已被封禁"),
          description: err.message || tx("bannedNotice", "当前账号已被封禁，无法使用云盘直链功能。"),
          duration: 4000,
          isClosable: true,
        });
      } else {
        setBanned(false);
        setAuthError(err instanceof CloudlinkError ? err.message : tx("authFailed", "操作失败，请稍后再试"));
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const doLogout = async () => {
    try {
      await logout();
    } catch {
      /* 本地退出状态仍需清空 */
    }
    setSession(null);
    setItems([]);
    setResult(null);
    setListError("");
    setTrashOpen(false);
    setSelectedActiveIds([]);
    setSelectedTrashIds([]);
    setPendingPurge(null);
  };

  const doResolve = async () => {
    setErrorText("");
    setResult(null);
    if (!session) return;
    const parsed = analyzeShareText(shareUrl);
    if (!parsed.url) {
      setErrorText(tx("needLink", "请先粘贴蓝奏云分享链接"));
      return;
    }
    if (!parsed.provider) {
      setErrorText(tx("unsupportedLink", "未识别到蓝奏云或蓝奏云优享分享链接"));
      return;
    }
    if (parsed.provider !== provider) setProvider(parsed.provider);
    setResolving(true);
    try {
      const data = await resolveLink({
        provider: parsed.provider,
        shareUrl: parsed.url,
        pwd: pwd || parsed.pwd || undefined,
      });
      setResult(data);
      await loadList();
    } catch (err) {
      if (err instanceof CloudlinkError) {
        if (err.code === "QUOTA_EXCEEDED" && err.quota) setQuota(err.quota);
        setErrorText(err.message);
      } else {
        setErrorText(tx("resolveFailed", "解析失败，请稍后重试"));
      }
    } finally {
      setResolving(false);
    }
  };

  const handleSharePaste = useCallback(
    (event: React.ClipboardEvent<HTMLInputElement>) => {
      const text = event.clipboardData.getData("text");
      const parsed = analyzeShareText(text);
      if (!parsed.url) {
        event.preventDefault();
        setErrorText(tx("pasteUnsupported", "剪贴板里没有可用的蓝奏云分享链接"));
        return;
      }
      event.preventDefault();
      setShareUrl(parsed.url);
      setPwd(parsed.pwd);
      if (parsed.provider) setProvider(parsed.provider);
      setResult(null);
      setErrorText(parsed.provider ? "" : tx("unsupportedLink", "未识别到蓝奏云或蓝奏云优享分享链接"));
    },
    [tx],
  );

  const copyText = async (text: string) => {
    const ok = await writeClipboardText(text);
    island({
      title: ok ? tx("copied", "已复制") : tx("copyFailed", "复制失败，请手动选择复制"),
      status: ok ? "success" : "warning",
      duration: 1800,
      isClosable: true,
    });
  };

  const toggleSelected = (
    id: string,
    list: readonly CloudLinkItem[],
    setter: Dispatch<SetStateAction<string[]>>,
  ) => {
    const visibleIds = new Set(list.map((item) => item.id));
    setter((previous) =>
      previous.includes(id)
        ? previous.filter((item) => item !== id)
        : [...previous.filter((item) => visibleIds.has(item)), id],
    );
  };

  const toggleVisible = (
    list: readonly CloudLinkItem[],
    setter: Dispatch<SetStateAction<string[]>>,
  ) => {
    setter((previous) => {
      const visibleIds = list.map((item) => item.id);
      const allSelected = visibleIds.length > 0 && visibleIds.every((id) => previous.includes(id));
      const outside = previous.filter((id) => !visibleIds.includes(id));
      return allSelected ? outside : [...outside, ...visibleIds];
    });
  };

  const removeItem = async (item: CloudLinkItem) => {
    setDeletingId(item.id);
    setListError("");
    try {
      const response = await deleteLink(item.id);
      const movedAt = Date.now();
      const movedItem =
        response.item ||
        normalizeCloudLinkItem({
          ...item,
          status: "trashed",
          deletedAt: response.movedToTrash ? movedAt : null,
          purgeAt: response.movedToTrash ? movedAt + TRASH_RETENTION_MS : null,
          deletedType: response.movedToTrash ? tx("deletedByUser", "用户删除") : null,
          deletedBy: response.movedToTrash ? "user" : "legacy",
        });
      setItems((prev) => {
        const exists = prev.some((x) => x.id === item.id);
        return exists ? prev.map((x) => (x.id === item.id ? movedItem : x)) : [movedItem, ...prev];
      });
      setQuota((q) => ({ ...q, used: Math.max(0, (q.used || 1) - 1) }));
      setSelectedActiveIds((previous) => previous.filter((id) => id !== item.id));
      if (result?.id === item.id) setResult(null);
      await loadList();
      void loadServerStatus();
      island({
        title: tx("movedToTrash", "已移入回收站"),
        description: response.movedToTrash
          ? tx("movedToTrashHint", "30 天内可前往回收站永久删除，到期后由服务端自动清理。")
          : tx("movedToTrashLegacyHint", "当前服务端尚未返回自动清理期限，请在服务端升级后使用永久删除。"),
        status: "success",
        duration: 2600,
        isClosable: true,
      });
    } catch (err) {
      const message = err instanceof CloudlinkError ? err.message : tx("deleteFailed", "删除失败");
      setListError(message);
      island({
        title: message,
        status: "error",
        duration: 2400,
        isClosable: true,
      });
    } finally {
      setDeletingId(null);
    }
  };

  const batchMoveToTrash = async () => {
    const targets = selectedActive;
    if (targets.length === 0 || batchBusy) return;
    setBatchBusy(true);
    setListError("");
    try {
      const outcome = await runSequentialLinkBatch(
        targets.map((item) => item.id),
        (id) => deleteLink(id),
      );
      const succeeded = new Set(outcome.succeeded);
      if (result?.id && succeeded.has(result.id)) setResult(null);
      await loadList();
      void loadServerStatus();
      setSelectedActiveIds((previous) => previous.filter((id) => !succeeded.has(id)));
      if (outcome.failed.length > 0) {
        const message = tx(
          "batchTrashPartial",
          "{{ok}} 条已移入回收站，{{fail}} 条失败：{{reason}}",
          { ok: outcome.succeeded.length, fail: outcome.failed.length, reason: outcome.failed[0].message },
        );
        setListError(message);
        island({
          title: message,
          status: "warning",
          duration: 3600,
          isClosable: true,
        });
      } else {
        island({
          title: tx("batchTrashDone", "已将 {{count}} 条直链移入回收站", {
            count: outcome.succeeded.length,
          }),
          description: tx("movedToTrashHint", "30 天内可前往回收站永久删除，到期后由服务端自动清理。"),
          status: "success",
          duration: 2600,
          isClosable: true,
        });
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const confirmPurge = async () => {
    const targets = pendingPurge;
    if (!targets || targets.length === 0) return;
    setPurgeBusyId(targets.length === 1 ? targets[0].id : "batch");
    setPurgeError("");
    try {
      const outcome = await runSequentialLinkBatch(
        targets.map((item) => item.id),
        (id) => purgeLink(id),
      );
      const succeeded = new Set(outcome.succeeded);
      setItems((previous) => previous.filter((item) => !succeeded.has(item.id)));
      setSelectedTrashIds((previous) => previous.filter((id) => !succeeded.has(id)));
      await loadList();
      void loadServerStatus();
      if (outcome.failed.length > 0) {
        const failedIds = new Set(outcome.failed.map((item) => item.id));
        const remaining = targets.filter((item) => failedIds.has(item.id));
        setPendingPurge(remaining);
        const message = tx(
          "batchPurgePartial",
          "{{ok}} 条已永久删除，{{fail}} 条失败：{{reason}}",
          { ok: outcome.succeeded.length, fail: outcome.failed.length, reason: outcome.failed[0].message },
        );
        setPurgeError(message);
        island({
          title: message,
          description: tx("purgeFailedHint", "记录仍保留在回收站，可稍后重试。"),
          status: "error",
          duration: 3200,
          isClosable: true,
        });
      } else {
        setPendingPurge(null);
        island({
          title:
            targets.length > 1
              ? tx("batchPurgeDone", "已永久删除 {{count}} 条直链", { count: targets.length })
              : tx("purged", "已永久删除"),
          status: "success",
          duration: 2200,
          isClosable: true,
        });
      }
    } catch (err) {
      const message = err instanceof CloudlinkError ? err.message : tx("purgeFailed", "永久删除失败");
      setPurgeError(message);
      island({
        title: message,
        description: tx("purgeFailedHint", "记录仍保留在回收站，可稍后重试。"),
        status: "error",
        duration: 2800,
        isClosable: true,
      });
    } finally {
      setPurgeBusyId(null);
    }
  };

  const providerTabs = useMemo(
    () =>
      (Object.keys(PROVIDER_META) as CloudProvider[]).map((key) => {
        const meta = PROVIDER_META[key];
        const selected = provider === key;
        return (
          <Button
            key={key}
            type="button"
            size="sm"
            variant="outline"
            leftIcon={<Cloud size={14} />}
            aria-pressed={selected}
            borderColor={selected ? meta.color : borderColor}
            bg={selected ? `${meta.color}16` : "transparent"}
            color={selected ? meta.color : subTextColor}
            _hover={{ bg: `${meta.color}12`, borderColor: meta.color }}
            onClick={() => {
              setProvider(key);
              setErrorText("");
              setResult(null);
            }}
          >
            {tx(meta.labelKey, meta.labelFallback)}
          </Button>
        );
      }),
    [borderColor, provider, subTextColor, tx],
  );

  const trashReason = (item: CloudLinkItem) =>
    item.banReason ||
    item.deletedType ||
    (item.deletedBy === "user"
      ? tx("deletedByUser", "用户删除")
      : item.deletedBy === "admin"
        ? tx("deletedTag", "违规封禁")
        : tx("deletedUnknown", "已移入回收站"));

  const renderCountdown = (item: CloudLinkItem) => {
    if (item.purgeAt === null || item.purgeAt === undefined) {
      return tx("noExpiryRecorded", "服务端未记录清理时间");
    }
    if (isTrashExpired(item, clock)) return tx("expiringSoon", "即将自动清理");
    const countdown = trashCountdown(item, clock);
    if (!countdown) return tx("noExpiryRecorded", "服务端未记录清理时间");
    if (countdown.unit === "days") return tx("remainingDays", "剩余 {{count}} 天", { count: countdown.count });
    if (countdown.unit === "hours") return tx("remainingHours", "剩余 {{count}} 小时", { count: countdown.count });
    return tx("remainingMinutes", "剩余 {{count}} 分钟", { count: countdown.count });
  };

  if (checking) {
    return (
      <Box pt={8} pb={8} minH="40vh" display="flex" alignItems="center" justifyContent="center">
        <HStack spacing={3} color={subTextColor}>
          <Loader2 size={18} className="spin" />
          <Text fontSize="sm">{tx("loading", "加载中…")}</Text>
        </HStack>
      </Box>
    );
  }

  return (
    <Box pt={{ base: 6, md: 8 }} pb={{ base: 6, md: 8 }}>
      <HStack justify="space-between" align="flex-start" mb={6} wrap="wrap" spacing={4}>
        <HStack align="flex-start" spacing={3} minW={0}>
          <IconButton
            aria-label={t("builtinTools.back", { defaultValue: "返回" }) as string}
            icon={<ArrowLeft size={19} />}
            variant="ghost"
            size="sm"
            mt={0.5}
            onClick={() => navigate("/builtin-tools")}
            color={adaptiveTitle.text}
          />
          <Box
            w="38px"
            h="38px"
            flexShrink={0}
            borderRadius="md"
            display="flex"
            alignItems="center"
            justifyContent="center"
            bg={activeSoftBg}
            color={activeColor}
          >
            <Link2 size={18} />
          </Box>
          <VStack align="start" spacing={0.5} minW={0}>
            <HStack spacing={2} wrap="wrap">
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} letterSpacing="0">
                {tx("title", "云盘直链解析")}
              </Heading>
              {isDemoCloudDrive() && (
                <Badge colorScheme="purple" fontSize="2xs">
                  {tx("demoBadge", "演示数据")}
                </Badge>
              )}
            </HStack>
            <Text
              fontSize="xs"
              color={adaptiveTitle.text}
              opacity={0.82}
              textShadow={adaptiveTitle.shadow}
              maxW="680px"
              lineHeight="1.7"
            >
              {tx("subtitle", "云端解析分享链接，活跃直链与回收站分开管理；回收站记录保留 30 天。")}
            </Text>
          </VStack>
        </HStack>

        {session && (
          <HStack spacing={2} wrap="wrap">
            <Button
              size="sm"
              variant="outline"
              leftIcon={<Archive size={14} />}
              borderColor={borderColor}
              bg={cardBg}
              color={headingColor}
              onClick={() => {
                setClock(Date.now());
                setSelectedTrashIds([]);
                setTrashOpen(true);
              }}
            >
              {tx("recycleBin", "回收站")}
              <Badge ml={2} colorScheme={trashLinks.length > 0 ? "orange" : "gray"} fontSize="2xs">
                {trashLinks.length}
              </Badge>
            </Button>
            <HStack spacing={1.5} px={3} py={1.5} borderRadius="md" bg={softBg} border="1px solid" borderColor={borderColor}>
              <Icon as={UserRound} boxSize={3.5} color={subTextColor} />
              <Text fontSize="xs" color={headingColor} fontWeight="500" maxW="160px" isTruncated>
                {session.username}
              </Text>
            </HStack>
            <Tooltip label={tx("logout", "退出")} hasArrow>
              <IconButton
                aria-label={tx("logout", "退出")}
                size="sm"
                variant="ghost"
                icon={<LogOut size={15} />}
                onClick={doLogout}
                color={subTextColor}
              />
            </Tooltip>
          </HStack>
        )}
      </HStack>

      <Box
        mb={5}
        px={3.5}
        py={3}
        borderRadius="md"
        border="1px solid"
        borderColor={serverStatusError ? "orange.400" : borderColor}
        bg={cardBg}
      >
        <HStack justify="space-between" spacing={3} wrap="wrap">
          <HStack spacing={2.5} minW={0} flex="1 1 260px">
            <Box color={serverStatus ? "green.400" : serverStatusError ? "orange.400" : subTextColor} flexShrink={0}>
              {serverStatus ? <Server size={16} /> : serverStatusError ? <WifiOff size={16} /> : <Loader2 size={16} className="spin" />}
            </Box>
            <VStack align="start" spacing={0.5} minW={0}>
              <HStack spacing={2} wrap="wrap">
                <Text fontSize="xs" fontWeight="600" color={headingColor}>
                  {serverStatus
                    ? tx("serverOnline", "服务端在线")
                    : serverStatusBusy
                      ? tx("serverChecking", "正在读取服务端状态…")
                      : tx("serverUnavailable", "服务端状态不可用")}
                </Text>
                {serverStatus && <Badge colorScheme="green" fontSize="2xs">v{serverStatus.version}</Badge>}
                {serverStatus?.storage.ready && serverStatus.storage.stats && (
                  <Badge colorScheme="blue" variant="subtle" fontSize="2xs">
                    {tx("serverAggregate", "活跃 {{active}} · 回收站 {{trashed}}", {
                      active: serverStatus.storage.stats.active,
                      trashed: serverStatus.storage.stats.trashed,
                    })}
                  </Badge>
                )}
              </HStack>
              <Text fontSize="2xs" color={serverStatusError ? "orange.300" : subTextColor} lineHeight="1.65">
                {serverStatus
                  ? [
                      tx("serverLatency", "延迟 {{ms}} ms", { ms: serverStatus.latencyMs ?? 0 }),
                      tx("serverRetention", "回收站保留 {{days}} 天", { days: serverStatus.retentionDays }),
                      serverStatus.capabilities.permanentDelete
                        ? tx("serverPermanentReady", "支持立即永久删除")
                        : tx("serverPermanentUnavailable", "服务端尚未同步立即永久删除能力"),
                    ].join(" · ")
                  : serverStatusError
                    ? tx("serverUnavailableHint", "当前服务端可能是旧版，删除仍会同步到服务器，但无法读取版本与能力。")
                    : tx("serverStatusHint", "读取服务端版本、回收站能力与聚合计数。")}
              </Text>
            </VStack>
          </HStack>
          <Tooltip label={tx("serverRefresh", "刷新服务端状态")} hasArrow>
            <IconButton
              aria-label={tx("serverRefresh", "刷新服务端状态")}
              size="sm"
              variant="ghost"
              icon={<RefreshCw size={14} className={serverStatusBusy ? "spin" : ""} />}
              onClick={() => void loadServerStatus()}
              color={subTextColor}
              flexShrink={0}
            />
          </Tooltip>
        </HStack>
      </Box>

      {!session ? (
        <Box
          maxW="440px"
          mx="auto"
          mt={10}
          bg={cardBg}
          border="1px solid"
          borderColor={borderColor}
          borderRadius="lg"
          p={6}
          boxShadow="0 18px 48px -34px rgba(15,23,42,0.45)"
        >
          <VStack align="stretch" spacing={4}>
            <VStack align="start" spacing={1}>
              <Heading size="md" color={headingColor} letterSpacing="0">
                {mode === "register" ? tx("registerTitle", "注册账号") : tx("loginTitle", "登录账号")}
              </Heading>
              <Text fontSize="xs" color={subTextColor}>
                {tx("mustRegister", "本功能需要账号才能使用，注册免费。")}
              </Text>
            </VStack>
            <Input
              placeholder={tx("username", "用户名")}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              bg={inputBg}
              size="sm"
              autoComplete="username"
            />
            <Input
              placeholder={tx("password", "密码（至少 8 位）")}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              bg={inputBg}
              size="sm"
              autoComplete={mode === "register" ? "new-password" : "current-password"}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitAuth();
              }}
            />
            {authError && (
              <HStack spacing={1.5} color="red.400" align="start">
                <Icon as={ShieldAlert} boxSize={4} mt={0.5} />
                <Text fontSize="xs" lineHeight="1.7">
                  {authError}
                </Text>
              </HStack>
            )}
            {banned && (
              <HStack spacing={1.5} color="red.400" align="start">
                <Icon as={ShieldAlert} boxSize={4} mt={0.5} />
                <Text fontSize="xs" lineHeight="1.7">
                  {tx("bannedNotice", "当前账号已被封禁，无法使用云盘直链功能。")}
                </Text>
              </HStack>
            )}
            <Button
              size="sm"
              bg={activeColor}
              color={activeTextColor}
              _hover={{ bg: activeHover }}
              onClick={submitAuth}
              isLoading={authBusy}
              loadingText={tx("submitting", "提交中…")}
            >
              {mode === "register" ? tx("registerAction", "注册并登录") : tx("loginAction", "登录")}
            </Button>
            <HStack justify="center" spacing={1}>
              <Text fontSize="xs" color={subTextColor}>
                {mode === "register" ? tx("haveAccount", "已有账号？") : tx("noAccount", "还没有账号？")}
              </Text>
              <Button
                size="xs"
                variant="link"
                color={activeColor}
                onClick={() => {
                  setMode(mode === "register" ? "login" : "register");
                  setAuthError("");
                  setBanned(false);
                }}
              >
                {mode === "register" ? tx("toLogin", "去登录") : tx("toRegister", "去注册")}
              </Button>
            </HStack>
            <Text fontSize="2xs" color={subTextColor} lineHeight="1.7">
              {tx("authNotice", "同一网络 1 分钟内注册超过 3 个账号会被判定为异常并封禁；请勿批量注册。")}
            </Text>
          </VStack>
        </Box>
      ) : (
        <VStack align="stretch" spacing={4}>
          <Box
            display="grid"
            gridTemplateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 1.05fr) minmax(340px, 0.95fr)" }}
            gap={4}
            alignItems="start"
          >
            <VStack
              align="stretch"
              spacing={4}
              bg={cardBg}
              border="1px solid"
              borderColor={borderColor}
              borderRadius="lg"
              p={{ base: 4, md: 5 }}
              boxShadow="0 16px 42px -36px rgba(15,23,42,0.42)"
            >
              <HStack spacing={3} align="start">
                <Box
                  w="34px"
                  h="34px"
                  borderRadius="md"
                  display="flex"
                  alignItems="center"
                  justifyContent="center"
                  bg={activeSoftBg}
                  color={activeColor}
                  flexShrink={0}
                >
                  <Link2 size={16} />
                </Box>
                <VStack align="start" spacing={0.5}>
                  <Text fontSize="sm" fontWeight="600" color={headingColor}>
                    {tx("parseSection", "解析分享链接")}
                  </Text>
                  <Text fontSize="2xs" color={subTextColor} lineHeight="1.7">
                    {tx("parseHint", "选择网盘 → 粘贴链接 → 解析。解析由云端完成，本机不保存任何网盘登录态。")}
                  </Text>
                </VStack>
              </HStack>

              <HStack spacing={2} wrap="wrap" role="group" aria-label={tx("providerSelect", "选择网盘通道")}>
                {providerTabs}
              </HStack>

              <HStack
                justify="space-between"
                align="center"
                spacing={3}
                px={3}
                py={2.5}
                borderRadius="md"
                bg={softBg}
                border="1px solid"
                borderColor={borderColor}
              >
                <HStack spacing={2} minW={0}>
                  <Icon as={ClipboardPaste} boxSize={4} color={subTextColor} />
                  <Text fontSize="xs" color={headingColor} whiteSpace="nowrap">
                    {tx("autoPaste", "自动粘贴")}
                  </Text>
                  <Text fontSize="2xs" color={subTextColor} isTruncated>
                    {tx("autoPasteHint", "开启后自动读取剪贴板里的链接与提取码")}
                  </Text>
                </HStack>
                <input
                  type="checkbox"
                  aria-label={tx("autoPaste", "自动粘贴")}
                  checked={autoPaste}
                  onChange={(e) => toggleAutoPaste(e.target.checked)}
                  style={{ accentColor: activeColor, width: 16, height: 16, cursor: "pointer" }}
                />
              </HStack>

              <VStack align="stretch" spacing={2}>
                <InputGroup size="sm">
                  <Input
                    placeholder={
                      provider === "youxiang"
                        ? tx("placeholderYouxiang", "输入蓝奏云优享分享链接")
                        : tx("placeholderLanzou", "输入蓝奏云分享链接和分享码")
                    }
                    value={shareUrl}
                    onChange={(e) => setShareUrl(e.target.value)}
                    onPaste={handleSharePaste}
                    bg={inputBg}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void doResolve();
                    }}
                  />
                  {shareUrl && (
                    <InputRightElement>
                      <IconButton
                        aria-label={tx("clear", "清空")}
                        size="xs"
                        variant="ghost"
                        icon={<X size={13} />}
                        onClick={() => {
                          setShareUrl("");
                          setPwd("");
                          setErrorText("");
                        }}
                      />
                    </InputRightElement>
                  )}
                </InputGroup>

                <HStack spacing={2} wrap="wrap">
                  <InputGroup size="sm" maxW="220px">
                    <Input
                      placeholder={tx("pwdPlaceholder", "提取码（如有）")}
                      value={pwd}
                      onChange={(e) => setPwd(e.target.value)}
                      bg={inputBg}
                    />
                    <InputRightElement>
                      <Icon as={KeyRound} boxSize={3.5} color={subTextColor} />
                    </InputRightElement>
                  </InputGroup>
                  <Button
                    size="sm"
                    onClick={doResolve}
                    isLoading={resolving}
                    loadingText={tx("resolving", "解析中…")}
                    leftIcon={<Link2 size={15} />}
                    bg={activeColor}
                    color={activeTextColor}
                    _hover={{ bg: activeHover }}
                    flex={{ base: "1 1 auto", sm: "0 0 auto" }}
                  >
                    {tx("resolveAction", "解析并生成直链")}
                  </Button>
                </HStack>
              </VStack>

              {errorText && (
                <HStack spacing={1.5} color="red.400" align="start" role="alert">
                  <Icon as={ShieldAlert} boxSize={4} mt={0.5} />
                  <Text fontSize="xs" lineHeight="1.7" whiteSpace="pre-line">
                    {errorText}
                  </Text>
                </HStack>
              )}

              {result && (
                <Box bg={softBg} border="1px solid" borderColor={activeBorder} borderRadius="md" p={4}>
                  <VStack align="stretch" spacing={2.5}>
                    <HStack justify="space-between" spacing={2}>
                      <HStack spacing={2} minW={0}>
                        <Icon as={FileArchive} boxSize={4} color={activeColor} flexShrink={0} />
                        <Text fontSize="xs" fontWeight="600" color={headingColor} isTruncated>
                          {result.fileName}
                        </Text>
                      </HStack>
                      <Badge colorScheme={result.provider === "youxiang" ? "purple" : "blue"} fontSize="2xs" flexShrink={0}>
                        {tx(
                          PROVIDER_META[result.provider].labelKey,
                          PROVIDER_META[result.provider].labelFallback,
                        )}
                      </Badge>
                    </HStack>
                    <Text fontSize="2xs" color={subTextColor}>
                      {tx("size", "大小")} {formatSize(result.fileSize)}
                    </Text>
                    <Input value={result.directUrl} readOnly size="xs" bg={inputBg} fontFamily="mono" />
                    <HStack spacing={2} wrap="wrap">
                      <Button
                        size="xs"
                        leftIcon={<Copy size={13} />}
                        onClick={() => copyText(result.directUrl)}
                        bg={activeColor}
                        color={activeTextColor}
                        _hover={{ bg: activeHover }}
                      >
                        {tx("copyLink", "复制直链")}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        leftIcon={<ExternalLink size={13} />}
                        onClick={() => window.open(result.directUrl, "_blank", "noopener,noreferrer")}
                        borderColor={borderColor}
                      >
                        {tx("openLink", "打开")}
                      </Button>
                    </HStack>
                  </VStack>
                </Box>
              )}
            </VStack>

            <VStack
              align="stretch"
              spacing={3}
              bg={cardBg}
              border="1px solid"
              borderColor={borderColor}
              borderRadius="lg"
              p={{ base: 4, md: 5 }}
              boxShadow="0 16px 42px -36px rgba(15,23,42,0.42)"
            >
              <HStack justify="space-between" spacing={3}>
                <HStack spacing={2}>
                  <Icon as={FileArchive} boxSize={4} color={activeColor} />
                  <Text fontSize="sm" fontWeight="600" color={headingColor}>
                    {tx("myLinks", "我的直链")}
                  </Text>
                </HStack>
                <HStack spacing={2}>
                  {listBusy && activeLinks.length > 0 && <Loader2 size={13} className="spin" color={subTextColor} />}
                  <Badge colorScheme={quotaUsed >= quotaLimit ? "red" : "gray"} fontSize="2xs">
                    {quotaUsed} / {quotaLimit}
                  </Badge>
                </HStack>
              </HStack>
              <Progress value={quotaRatio} size="xs" borderRadius="full" colorScheme={quotaRatio > 85 ? "red" : "blue"} />
              <Text fontSize="2xs" color={subTextColor} lineHeight="1.7">
                {tx("quotaHint", "每人最多 30 条活跃直链，删除旧链接可腾出名额。")}
              </Text>
              {quotaUsed >= quotaLimit && (
                <HStack spacing={1.5} color="orange.400" align="start">
                  <Icon as={ShieldAlert} boxSize={4} mt={0.5} />
                  <Text fontSize="2xs">{tx("quotaFull", "已达上限，请先删除不再需要的直链。")}</Text>
                </HStack>
              )}
              <Divider borderColor={borderColor} />

              {activeLinks.length > 0 && (
                <VStack align="stretch" spacing={2}>
                  <HStack spacing={2} wrap="wrap">
                    <InputGroup size="xs" flex="1 1 190px" minW="150px">
                      <InputLeftElement pointerEvents="none">
                        <Search size={12} color={subTextColor} />
                      </InputLeftElement>
                      <Input
                        value={linkQuery}
                        onChange={(event) => setLinkQuery(event.target.value)}
                        placeholder={tx("searchLinks", "搜索文件名、ID 或原因...")}
                        aria-label={tx("searchLinks", "搜索文件名、ID 或原因...")}
                        bg={inputBg}
                        pl={8}
                      />
                    </InputGroup>
                    <CustomSelect
                      size="xs"
                      width="112px"
                      value={linkProvider}
                      onChange={(value) => setLinkProvider(value as CloudProvider | "all")}
                      options={providerFilterOptions}
                      aria-label={tx("filterProvider", "筛选网盘")}
                    />
                    <CustomSelect
                      size="xs"
                      width="126px"
                      value={linkSort}
                      onChange={(value) => setLinkSort(value as CloudLinkSort)}
                      options={linkSortOptions}
                      aria-label={tx("sortLabel", "排序方式")}
                    />
                  </HStack>
                  <HStack justify="space-between" spacing={2} wrap="wrap">
                    <Checkbox
                      size="sm"
                      colorScheme="blue"
                      isChecked={
                        visibleActiveLinks.length > 0 &&
                        visibleActiveLinks.every((item) => selectedActiveIds.includes(item.id))
                      }
                      isIndeterminate={
                        selectedActive.length > 0 && selectedActive.length < visibleActiveLinks.length
                      }
                      onChange={() => toggleVisible(visibleActiveLinks, setSelectedActiveIds)}
                    >
                      <Text fontSize="xs" color={subTextColor}>
                        {tx("selectAll", "全选当前结果")}
                      </Text>
                    </Checkbox>
                    <HStack spacing={2}>
                      {selectedActive.length > 0 && (
                        <Text fontSize="2xs" color={subTextColor}>
                          {tx("selectedCount", "已选 {{count}} 条", { count: selectedActive.length })}
                        </Text>
                      )}
                      <Button
                        size="xs"
                        colorScheme="red"
                        variant="outline"
                        leftIcon={<Trash2 size={12} />}
                        isDisabled={selectedActive.length === 0 || batchBusy}
                        isLoading={batchBusy}
                        loadingText={tx("processing", "处理中…")}
                        onClick={() => void batchMoveToTrash()}
                      >
                        {tx("batchMoveToTrash", "批量移入回收站")}
                      </Button>
                    </HStack>
                  </HStack>
                </VStack>
              )}

              {listError ? (
                <VStack py={6} spacing={3}>
                  <Text fontSize="xs" color="red.400" textAlign="center">
                    {listError}
                  </Text>
                  <Button size="xs" leftIcon={<RefreshCw size={13} />} onClick={() => void loadList()} isLoading={listBusy}>
                    {tx("retry", "重试")}
                  </Button>
                </VStack>
              ) : listBusy && items.length === 0 ? (
                <HStack py={8} justify="center" spacing={2} color={subTextColor}>
                  <Loader2 size={15} className="spin" />
                  <Text fontSize="xs">{tx("loading", "加载中…")}</Text>
                </HStack>
              ) : activeLinks.length === 0 ? (
                <VStack py={8} spacing={2} color={subTextColor}>
                  <Box
                    w="38px"
                    h="38px"
                    borderRadius="md"
                    display="flex"
                    alignItems="center"
                    justifyContent="center"
                    bg={softBg}
                  >
                    <Link2 size={17} />
                  </Box>
                  <Text fontSize="xs" color={headingColor}>
                    {tx("emptyLinks", "还没有生成过直链。")}
                  </Text>
                  {trashLinks.length > 0 && (
                    <Text fontSize="2xs">
                      {tx("emptyActiveWithTrash", "回收站中还保留 {{count}} 条已删除记录。", {
                        count: trashLinks.length,
                      })}
                    </Text>
                  )}
                </VStack>
              ) : visibleActiveLinks.length === 0 ? (
                <Text py={7} fontSize="xs" color={subTextColor} textAlign="center">
                  {tx("noMatchingLinks", "没有匹配当前条件的直链。")}
                </Text>
              ) : (
                <VStack align="stretch" spacing={2} maxH="390px" overflowY="auto" pr={1}>
                  {visibleActiveLinks.map((item) => (
                    <HStack
                      key={item.id}
                      justify="space-between"
                      spacing={2}
                      px={3}
                      py={2.5}
                      borderRadius="md"
                      border="1px solid"
                      borderColor={borderColor}
                      bg="transparent"
                      transition="background-color .15s, border-color .15s"
                      _hover={{ bg: softBg, borderColor: activeBorder }}
                    >
                      <Checkbox
                        size="sm"
                        flexShrink={0}
                        isChecked={selectedActiveIds.includes(item.id)}
                        onChange={() => toggleSelected(item.id, visibleActiveLinks, setSelectedActiveIds)}
                        aria-label={`${tx("selectLink", "选择")} ${item.fileName}`}
                      />
                      <VStack align="start" spacing={1} minW={0} flex={1}>
                        <Text fontSize="xs" color={headingColor} fontWeight="600" isTruncated>
                          {item.fileName}
                        </Text>
                        <HStack spacing={2} wrap="wrap">
                          <Tag
                            size="sm"
                            variant="subtle"
                            colorScheme={item.provider === "youxiang" ? "purple" : "blue"}
                            fontSize="2xs"
                          >
                            {tx(
                              PROVIDER_META[item.provider].labelKey,
                              PROVIDER_META[item.provider].labelFallback,
                            )}
                          </Tag>
                          <Text fontSize="2xs" color={subTextColor}>
                            {formatSize(item.fileSize)} · {tx("accessCount", "访问")} {item.accessCount}
                          </Text>
                        </HStack>
                        <Text fontSize="2xs" color={subTextColor}>
                          {formatTimestamp(item.createdAt)}
                        </Text>
                      </VStack>
                      <HStack spacing={1} flexShrink={0}>
                        <Tooltip label={tx("copyLink", "复制直链")} hasArrow>
                          <IconButton
                            aria-label={`${tx("copyLink", "复制直链")} ${item.fileName}`}
                            size="xs"
                            variant="ghost"
                            icon={<Copy size={13} />}
                            onClick={() => copyText(buildDirectLinkUrl(item.id))}
                          />
                        </Tooltip>
                        <Tooltip label={tx("moveToTrash", "移入回收站")} hasArrow>
                          <IconButton
                            aria-label={`${tx("moveToTrash", "移入回收站")} ${item.fileName}`}
                            size="xs"
                            variant="ghost"
                            colorScheme="red"
                            icon={<Trash2 size={13} />}
                            isLoading={deletingId === item.id}
                            onClick={() => void removeItem(item)}
                          />
                        </Tooltip>
                      </HStack>
                    </HStack>
                  ))}
                </VStack>
              )}
            </VStack>
          </Box>

          <Box bg={cardBg} border="1px solid" borderColor={borderColor} borderRadius="md" px={4} py={3}>
            <Text fontSize="2xs" color={subTextColor} lineHeight="1.8">
              {tx(
                "disclaimer",
                "直链由云端解析生成，仅用于本人加速下载；请勿分享违规内容。云端不会向客户端下发任何网盘登录凭据。",
              )}
            </Text>
          </Box>
        </VStack>
      )}

      <Modal
        isOpen={trashOpen}
        onClose={() => {
          if (!purgeBusyId) setTrashOpen(false);
        }}
        size="2xl"
        isCentered
        scrollBehavior="inside"
      >
        <ModalOverlay backdropFilter="blur(6px)" />
        <ModalContent bg={modalBg} borderRadius="lg" boxShadow="xl">
          <ModalHeader color={headingColor} fontSize="lg" letterSpacing="0">
            <HStack spacing={2}>
              <Archive size={18} />
              <Text>{tx("recycleBinTitle", "直链回收站")}</Text>
              <Badge colorScheme={trashLinks.length > 0 ? "orange" : "gray"} fontSize="2xs">
                {trashLinks.length}
              </Badge>
            </HStack>
          </ModalHeader>
          <ModalCloseButton isDisabled={Boolean(purgeBusyId)} />
          <ModalBody pb={6} overflowY="auto">
            <VStack align="stretch" spacing={4}>
              <HStack
                spacing={2.5}
                align="start"
                px={3}
                py={3}
                borderRadius="md"
                bg={softBg}
                border="1px solid"
                borderColor={borderColor}
              >
                <Icon as={Clock3} boxSize={4} color={activeColor} mt={0.5} />
                <Text fontSize="xs" color={subTextColor} lineHeight="1.8">
                  {tx(
                    "trashHint",
                    "移入回收站的直链不再占用活跃名额，服务器保留 30 天后自动永久删除；也可在此确认后立即删除。",
                  )}
                </Text>
              </HStack>

              {serverPurgeBlocked && (
                <HStack
                  spacing={2.5}
                  align="start"
                  px={3}
                  py={2.5}
                  borderRadius="md"
                  bg="rgba(214,158,46,0.10)"
                  border="1px solid"
                  borderColor="rgba(214,158,46,0.35)"
                >
                  <Icon as={ShieldAlert} boxSize={4} color="orange.400" mt={0.5} />
                  <Text fontSize="xs" color="orange.300" lineHeight="1.7">
                    {tx("serverPermanentUnavailableHint", "当前服务端尚未同步“立即永久删除”能力，记录会继续保留在回收站；请先升级服务端后重试。")}
                  </Text>
                </HStack>
              )}

              {trashLinks.length > 0 && (
                <VStack align="stretch" spacing={2}>
                  <HStack spacing={2} wrap="wrap">
                    <InputGroup size="xs" flex="1 1 190px" minW="150px">
                      <InputLeftElement pointerEvents="none">
                        <Search size={12} color={subTextColor} />
                      </InputLeftElement>
                      <Input
                        value={linkQuery}
                        onChange={(event) => setLinkQuery(event.target.value)}
                        placeholder={tx("searchLinks", "搜索文件名、ID 或原因...")}
                        aria-label={tx("searchLinks", "搜索文件名、ID 或原因...")}
                        bg={inputBg}
                        pl={8}
                      />
                    </InputGroup>
                    <CustomSelect
                      size="xs"
                      width="112px"
                      value={linkProvider}
                      onChange={(value) => setLinkProvider(value as CloudProvider | "all")}
                      options={providerFilterOptions}
                      aria-label={tx("filterProvider", "筛选网盘")}
                    />
                    <CustomSelect
                      size="xs"
                      width="126px"
                      value={linkSort}
                      onChange={(value) => setLinkSort(value as CloudLinkSort)}
                      options={linkSortOptions}
                      aria-label={tx("sortLabel", "排序方式")}
                    />
                  </HStack>
                  <HStack justify="space-between" spacing={2} wrap="wrap">
                    <Checkbox
                      size="sm"
                      colorScheme="orange"
                      isChecked={
                        visibleTrashLinks.length > 0 &&
                        visibleTrashLinks.every((item) => selectedTrashIds.includes(item.id))
                      }
                      isIndeterminate={
                        selectedTrash.length > 0 && selectedTrash.length < visibleTrashLinks.length
                      }
                      onChange={() => toggleVisible(visibleTrashLinks, setSelectedTrashIds)}
                    >
                      <Text fontSize="xs" color={subTextColor}>
                        {tx("selectAll", "全选当前结果")}
                      </Text>
                    </Checkbox>
                    <HStack spacing={2}>
                      {selectedTrash.length > 0 && (
                        <Text fontSize="2xs" color={subTextColor}>
                          {tx("selectedCount", "已选 {{count}} 条", { count: selectedTrash.length })}
                        </Text>
                      )}
                      <Button
                        size="xs"
                        colorScheme="red"
                        variant="outline"
                        leftIcon={<Trash2 size={12} />}
                        isDisabled={selectedTrash.length === 0 || Boolean(purgeBusyId) || serverPurgeBlocked}
                        onClick={() => {
                          if (serverPurgeBlocked) return;
                          setPurgeError("");
                          setPendingPurge(selectedTrash);
                        }}
                      >
                        {tx("batchPurgeNow", "批量永久删除")}
                      </Button>
                    </HStack>
                  </HStack>
                </VStack>
              )}

              {trashLinks.length === 0 ? (
                <VStack py={10} spacing={2.5} color={subTextColor}>
                  <Box
                    w="44px"
                    h="44px"
                    borderRadius="md"
                    display="flex"
                    alignItems="center"
                    justifyContent="center"
                    bg={softBg}
                  >
                    <Archive size={20} />
                  </Box>
                  <Text fontSize="sm" color={headingColor} fontWeight="500">
                    {tx("trashEmptyTitle", "回收站是空的")}
                  </Text>
                  <Text fontSize="xs" textAlign="center">
                    {tx("trashEmptyDesc", "在“我的直链”中删除的链接会出现在这里。")}
                  </Text>
                </VStack>
              ) : visibleTrashLinks.length === 0 ? (
                <Text py={8} fontSize="xs" color={subTextColor} textAlign="center">
                  {tx("noMatchingLinks", "没有匹配当前条件的直链。")}
                </Text>
              ) : (
                <VStack align="stretch" spacing={2}>
                  {visibleTrashLinks.map((item) => {
                    const expired = isTrashExpired(item, clock);
                    return (
                      <HStack
                        key={item.id}
                        align="flex-start"
                        justify="space-between"
                        spacing={3}
                        px={3}
                        py={3}
                        borderRadius="md"
                        border="1px solid"
                        borderColor={expired ? "red.300" : borderColor}
                        bg="transparent"
                      >
                        <Checkbox
                          size="sm"
                          mt={0.5}
                          flexShrink={0}
                          isChecked={selectedTrashIds.includes(item.id)}
                          onChange={() => toggleSelected(item.id, visibleTrashLinks, setSelectedTrashIds)}
                          aria-label={`${tx("selectLink", "选择")} ${item.fileName}`}
                        />
                        <VStack align="start" spacing={1} minW={0} flex={1}>
                          <Text fontSize="xs" fontWeight="600" color={headingColor} noOfLines={2}>
                            {item.fileName}
                          </Text>
                          <HStack spacing={2} wrap="wrap">
                            <Tag
                              size="sm"
                              variant="subtle"
                              colorScheme={item.provider === "youxiang" ? "purple" : "blue"}
                              fontSize="2xs"
                            >
                              {tx(
                                PROVIDER_META[item.provider].labelKey,
                                PROVIDER_META[item.provider].labelFallback,
                              )}
                            </Tag>
                            <Tag size="sm" colorScheme={item.deletedBy === "admin" ? "red" : "orange"} fontSize="2xs">
                              {trashReason(item)}
                            </Tag>
                          </HStack>
                          <Text fontSize="2xs" color={subTextColor} lineHeight="1.65">
                            {tx("deletedAt", "移入时间")}: {formatTimestamp(item.deletedAt)}
                          </Text>
                          <Text fontSize="2xs" color={expired ? "red.400" : subTextColor} fontWeight={expired ? "600" : "400"}>
                            {renderCountdown(item)}
                          </Text>
                        </VStack>
                        <Tooltip
                          label={
                            serverPurgeBlocked
                              ? tx("serverPermanentUnavailable", "服务端尚未同步立即永久删除能力")
                              : tx("purgeNow", "立即永久删除")
                          }
                          hasArrow
                        >
                          <IconButton
                            aria-label={`${tx("purgeNow", "立即永久删除")} ${item.fileName}`}
                            size="xs"
                            variant="ghost"
                            colorScheme="red"
                            icon={<Trash2 size={14} />}
                            isDisabled={serverPurgeBlocked}
                            onClick={() => {
                              if (serverPurgeBlocked) return;
                              setPurgeError("");
                              setPendingPurge([item]);
                            }}
                          />
                        </Tooltip>
                      </HStack>
                    );
                  })}
                </VStack>
              )}
            </VStack>
          </ModalBody>
        </ModalContent>
      </Modal>

      <AlertDialog
        isOpen={Boolean(pendingPurge?.length)}
        leastDestructiveRef={cancelPurgeRef}
        onClose={() => {
          if (!purgeBusyId) setPendingPurge(null);
        }}
        isCentered
      >
        <AlertDialogOverlay backdropFilter="blur(5px)" />
        <AlertDialogContent bg={modalBg} borderRadius="lg">
          <AlertDialogHeader fontSize="md" fontWeight="600" color={headingColor}>
            {(pendingPurge?.length || 0) > 1
              ? tx("purgeManyTitle", "永久删除选中的 {{count}} 条直链？", {
                  count: pendingPurge?.length || 0,
                })
              : tx("purgeConfirmTitle", "永久删除这条直链？")}
          </AlertDialogHeader>
          <AlertDialogBody fontSize="sm" color={subTextColor} lineHeight="1.8">
            <VStack align="stretch" spacing={3}>
              <Text>
                {(pendingPurge?.length || 0) > 1
                  ? tx(
                      "purgeManyDesc",
                      "选中的 {{count}} 条直链将立即从服务器永久删除，无法恢复。",
                      { count: pendingPurge?.length || 0 },
                    )
                  : tx(
                      "purgeConfirmDesc",
                      "“{{name}}”将立即从服务器永久删除，无法恢复。",
                      { name: pendingPurge?.[0]?.fileName || "" },
                    )}
              </Text>
              {purgeError && (
                <Text fontSize="xs" color="red.400" role="alert" lineHeight="1.7">
                  {purgeError}
                </Text>
              )}
            </VStack>
          </AlertDialogBody>
          <AlertDialogFooter>
            <Button ref={cancelPurgeRef} size="sm" variant="ghost" onClick={() => setPendingPurge(null)} isDisabled={Boolean(purgeBusyId)}>
              {tx("purgeCancel", "取消")}
            </Button>
            <Button
              size="sm"
              colorScheme="red"
              ml={3}
              onClick={() => void confirmPurge()}
              isLoading={Boolean(purgeBusyId)}
              loadingText={tx("purging", "删除中…")}
            >
              {tx("purgeAction", "永久删除")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Box>
  );
}
