/**
 * 云盘直链解析（内置工具）。
 *
 * 设计要点：
 * - 解析在云端完成，本页只调 API、拿直链；本页不接触也不展示任何网盘登录态。
 * - 必须注册才能用：未登录时整页只显示登录/注册卡。
 * - 「自动粘贴」开启后按 1.2 秒轮询剪贴板，识别链接与提取码并自动填入；
 *   关闭时不读剪贴板（默认开启，用户可关）。
 * - 单人活跃直链上限 30 条；超限引导用户删旧链接。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Badge,
  Box,
  Button,
  Divider,
  HStack,
  Heading,
  Icon,
  IconButton,
  Input,
  InputGroup,
  InputRightElement,
  Progress,
  SimpleGrid,
  Switch,
  Tag,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import {
  ArrowLeft,
  ClipboardPaste,
  Cloud,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  Loader2,
  LogOut,
  ShieldAlert,
  Trash2,
  UserRound,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  CloudlinkError,
  type CloudLinkItem,
  type CloudProvider,
  type CloudSession,
  type QuotaInfo,
  deleteLink,
  formatSize,
  isDemoCloudDrive,
  listLinks,
  login,
  logout,
  me,
  parseShareText,
  register,
  resolveLink,
  type ResolvedLink,
} from "@/lib/cloudlink";
import { useDynamicIsland } from "@/components/ui/dynamic-island";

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
    labelKey: "cloudDrive.providerLanzou",
    labelFallback: "蓝奏云",
    color: "#3B82F6",
  },
  youxiang: {
    labelKey: "cloudDrive.providerYouxiang",
    labelFallback: "蓝奏云优享",
    color: "#8B5CF6",
  },
};

export default function CloudDrivePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const island = useDynamicIsland();

  const headingColor = useColorModeValue("black", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "gray.400");
  const cardBg = useColorModeValue("white", "whiteAlpha.50");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const inputBg = useColorModeValue("white", "whiteAlpha.100");
  const softBg = useColorModeValue("gray.50", "whiteAlpha.100");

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
    (key: string, fallback: string) => t(`cloudDrive.${key}`, { defaultValue: fallback }) as string,
    [t],
  );

  const quotaUsed = quota.used || 0;
  const quotaLimit = quota.limit || 30;
  const quotaRatio = Math.min(100, Math.round((quotaUsed / Math.max(1, quotaLimit)) * 100));

  const loadList = useCallback(async () => {
    setListBusy(true);
    try {
      const data = await listLinks();
      setItems(data.items || []);
      setQuota(data.quota || { used: 0, limit: 30 });
    } catch (err) {
      if (err instanceof CloudlinkError && err.code === "UNAUTHENTICATED") {
        setSession(null);
      }
    } finally {
      setListBusy(false);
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
    if (session) void loadList();
  }, [session, loadList]);

  // 自动粘贴：只在页面可见、已登录、开关打开时读剪贴板
  useEffect(() => {
    if (!autoPaste || !session) return;
    let stop = false;
    const tick = async () => {
      if (stop || document.visibilityState !== "visible") return;
      const text = await readClipboardText();
      if (!text || text === lastClipRef.current) return;
      if (!/https?:\/\//i.test(text)) return;
      const parsed = parseShareText(text);
      if (!parsed.url) return;
      lastClipRef.current = text;
      setShareUrl(parsed.url);
      setPwd(parsed.pwd);
      const detected = /ilanzou\.com\/s\//i.test(parsed.url) ? "youxiang" : "lanzou";
      if (detected !== provider) {
        // 文案与服务端 links.js 的 MISMATCH_MESSAGE 一致：句子里点明链接真实归属，并让用户切到该网盘。
        setErrorText(
          detected === "youxiang"
            ? tx("modeMismatchPastedYouxiang", "当前链接为蓝奏云优享链接，请切换为蓝奏云优享。")
            : tx("modeMismatchPastedLanzou", "当前链接为蓝奏云链接，请切换为蓝奏云。"),
        );
      } else {
        setErrorText("");
      }
    };
    const timer = window.setInterval(tick, 1200);
    void tick();
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [autoPaste, session, provider, tx]);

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
      // 真机是跨站请求（http://tauri.localhost → https://dl.box.lunath.cn）：
      // 立刻回读一次 me()，确认会话 cookie 真的被 WebView 记住，避免"假登录后所有请求 401"。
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
        // 封禁只影响本功能：灵动岛弹一条错误提示，同时在表单内保留常驻说明；不做全局跳转/拦截。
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
      /* 忽略 */
    }
    setSession(null);
    setItems([]);
    setResult(null);
  };

  const doResolve = async () => {
    setErrorText("");
    setResult(null);
    if (!session) return;
    const parsed = parseShareText(shareUrl);
    if (!parsed.url) {
      setErrorText(tx("needLink", "请先粘贴蓝奏云分享链接"));
      return;
    }
    setResolving(true);
    try {
      const data = await resolveLink({ provider, shareUrl: parsed.url, pwd: pwd || parsed.pwd || undefined });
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

  const copyText = async (text: string) => {
    const ok = await writeClipboardText(text);
    island({
      title: ok ? tx("copied", "已复制") : tx("copyFailed", "复制失败，请手动选择复制"),
      status: ok ? "success" : "warning",
      duration: 1800,
      isClosable: true,
    });
  };

  const removeItem = async (id: string) => {
    try {
      await deleteLink(id);
      // 软删除：不物理移除，保留记录并标出关闭类型（与服务端一致）
      setItems((prev) =>
        prev.map((x) => (x.id === id ? { ...x, status: "deleted" as const, deletedType: t("cloudDrive.deletedByUser") } : x)),
      );
      setQuota((q) => ({ ...q, used: Math.max(0, (q.used || 1) - 1) }));
      if (result?.id === id) setResult(null);
    } catch (err) {
      island({
        title: err instanceof CloudlinkError ? err.message : tx("deleteFailed", "删除失败"),
        status: "error",
        duration: 2200,
        isClosable: true,
      });
    }
  };

  const providerTabs = useMemo(
    () =>
      (Object.keys(PROVIDER_META) as CloudProvider[]).map((key) => {
        const meta = PROVIDER_META[key];
        const active = provider === key;
        return (
          <Box
            key={key}
            px={4}
            py={2.5}
            borderRadius="lg"
            border="1px solid"
            borderColor={active ? meta.color : borderColor}
            bg={active ? `${meta.color}1a` : "transparent"}
            cursor="pointer"
            onClick={() => {
              setProvider(key);
              setErrorText("");
              setResult(null);
            }}
            transition="all .15s"
          >
            <HStack spacing={2}>
              <Icon as={Cloud} boxSize={4} color={active ? meta.color : subTextColor} />
              <Text fontSize="sm" fontWeight={active ? "600" : "500"} color={active ? meta.color : headingColor}>
                {tx(meta.labelKey.replace("cloudDrive.", ""), meta.labelFallback)}
              </Text>
            </HStack>
          </Box>
        );
      }),
    [provider, borderColor, subTextColor, headingColor, tx],
  );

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
    <Box pt={8} pb={8}>
      <HStack justify="space-between" mb={6} wrap="wrap" spacing={3}>
        <HStack>
          <IconButton
            aria-label={t("builtinTools.back", { defaultValue: "返回" }) as string}
            icon={<ArrowLeft size={20} />}
            variant="ghost"
            onClick={() => navigate("/builtin-tools")}
            color={headingColor}
          />
          <Heading size="lg" color={headingColor}>
            {tx("title", "云盘直链解析")}
          </Heading>
          {isDemoCloudDrive() && (
            <Badge colorScheme="purple" fontSize="2xs">
              {tx("demoBadge", "演示数据")}
            </Badge>
          )}
        </HStack>
        {session && (
          <HStack spacing={3}>
            <HStack spacing={1.5} px={3} py={1.5} borderRadius="full" bg={softBg}>
              <Icon as={UserRound} boxSize={3.5} color={subTextColor} />
              <Text fontSize="xs" color={headingColor} fontWeight="500">
                {session.username}
              </Text>
            </HStack>
            <Button size="xs" variant="ghost" leftIcon={<LogOut size={14} />} onClick={doLogout} color={subTextColor}>
              {tx("logout", "退出")}
            </Button>
          </HStack>
        )}
      </HStack>

      {!session ? (
        <Box maxW="420px" mx="auto" mt={10} bg={cardBg} border="1px solid" borderColor={borderColor} borderRadius="xl" p={6}>
          <VStack align="stretch" spacing={4}>
            <VStack align="start" spacing={1}>
              <Heading size="md" color={headingColor}>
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
              <HStack spacing={1.5} color="red.400">
                <Icon as={ShieldAlert} boxSize={4} />
                <Text fontSize="xs">{authError}</Text>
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
            <Button size="sm" colorScheme="blue" onClick={submitAuth} isLoading={authBusy} loadingText={tx("submitting", "提交中…")}>
              {mode === "register" ? tx("registerAction", "注册并登录") : tx("loginAction", "登录")}
            </Button>
            <HStack justify="center" spacing={1}>
              <Text fontSize="xs" color={subTextColor}>
                {mode === "register" ? tx("haveAccount", "已有账号？") : tx("noAccount", "还没有账号？")}
              </Text>
              <Button
                size="xs"
                variant="link"
                colorScheme="blue"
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
        <VStack align="stretch" spacing={5}>
          <SimpleGrid columns={{ base: 1, lg: 2 }} spacing={5}>
            <VStack align="stretch" spacing={4} bg={cardBg} border="1px solid" borderColor={borderColor} borderRadius="xl" p={5}>
              <VStack align="start" spacing={1}>
                <HStack spacing={2}>
                  <Icon as={Link2} boxSize={4} color="#3B82F6" />
                  <Text fontSize="sm" fontWeight="600" color={headingColor}>
                    {tx("parseSection", "解析分享链接")}
                  </Text>
                </HStack>
                <Text fontSize="2xs" color={subTextColor}>
                  {tx("parseHint", "选择网盘 → 粘贴链接 → 解析。解析由云端完成，本机不保存任何网盘登录态。")}
                </Text>
              </VStack>

              <HStack spacing={3} wrap="wrap">
                {providerTabs}
              </HStack>

              <HStack justify="space-between" align="center" spacing={3}>
                <HStack spacing={2} minW={0}>
                  <Icon as={ClipboardPaste} boxSize={4} color={subTextColor} />
                  <Text fontSize="xs" color={headingColor}>
                    {tx("autoPaste", "自动粘贴")}
                  </Text>
                  <Text fontSize="2xs" color={subTextColor} isTruncated>
                    {tx("autoPasteHint", "开启后自动读取剪贴板里的链接与提取码")}
                  </Text>
                </HStack>
                <Switch size="sm" colorScheme="blue" isChecked={autoPaste} onChange={(e) => toggleAutoPaste(e.target.checked)} />
              </HStack>

              <InputGroup size="sm">
                <Input
                  placeholder={
                    provider === "youxiang"
                      ? tx("placeholderYouxiang", "输入蓝奏云优享分享链接")
                      : tx("placeholderLanzou", "输入蓝奏云分享链接和分享码")
                  }
                  value={shareUrl}
                  onChange={(e) => setShareUrl(e.target.value)}
                  bg={inputBg}
                />
                {shareUrl && (
                  <InputRightElement>
                    <IconButton
                      aria-label={tx("clear", "清空")}
                      size="xs"
                      variant="ghost"
                      icon={<Text as="span" fontSize="xs">×</Text>}
                      onClick={() => {
                        setShareUrl("");
                        setPwd("");
                        setErrorText("");
                      }}
                    />
                  </InputRightElement>
                )}
              </InputGroup>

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

              {errorText && (
                <HStack spacing={1.5} color="red.400" align="start">
                  <Icon as={ShieldAlert} boxSize={4} mt={0.5} />
                  <Text fontSize="xs" lineHeight="1.7" whiteSpace="pre-line">
                    {errorText}
                  </Text>
                </HStack>
              )}

              <Button
                size="sm"
                colorScheme="blue"
                onClick={doResolve}
                isLoading={resolving}
                loadingText={tx("resolving", "解析中…")}
                leftIcon={<Link2 size={15} />}
              >
                {tx("resolveAction", "解析并生成直链")}
              </Button>

              {result && (
                <Box bg={softBg} borderRadius="lg" p={4}>
                  <VStack align="stretch" spacing={2}>
                    <HStack justify="space-between" spacing={2}>
                      <Text fontSize="xs" fontWeight="600" color={headingColor} isTruncated>
                        {result.fileName}
                      </Text>
                      <Badge colorScheme={result.provider === "youxiang" ? "purple" : "blue"} fontSize="2xs">
                        {tx(PROVIDER_META[result.provider].labelKey.replace("cloudDrive.", ""), PROVIDER_META[result.provider].labelFallback)}
                      </Badge>
                    </HStack>
                    <Text fontSize="2xs" color={subTextColor}>
                      {tx("size", "大小")} {formatSize(result.fileSize)}
                    </Text>
                    <Input value={result.directUrl} readOnly size="xs" bg={inputBg} fontFamily="mono" />
                    <HStack spacing={2} wrap="wrap">
                      <Button size="xs" leftIcon={<Copy size={13} />} onClick={() => copyText(result.directUrl)}>
                        {tx("copyLink", "复制直链")}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        leftIcon={<ExternalLink size={13} />}
                        onClick={() => window.open(result.directUrl, "_blank", "noopener,noreferrer")}
                      >
                        {tx("openLink", "打开")}
                      </Button>
                    </HStack>
                  </VStack>
                </Box>
              )}
            </VStack>

            <VStack align="stretch" spacing={3} bg={cardBg} border="1px solid" borderColor={borderColor} borderRadius="xl" p={5}>
              <HStack justify="space-between">
                <Text fontSize="sm" fontWeight="600" color={headingColor}>
                  {tx("myLinks", "我的直链")}
                </Text>
                <Badge colorScheme={quotaUsed >= quotaLimit ? "red" : "gray"} fontSize="2xs">
                  {quotaUsed} / {quotaLimit}
                </Badge>
              </HStack>
              <Progress value={quotaRatio} size="xs" borderRadius="full" colorScheme={quotaRatio > 85 ? "red" : "blue"} />
              <Text fontSize="2xs" color={subTextColor}>
                {tx("quotaHint", "每人最多 30 条活跃直链，删除旧链接可腾出名额。")}
              </Text>
              <Divider borderColor={borderColor} />
              {quotaUsed >= quotaLimit && (
                <HStack spacing={1.5} color="orange.400">
                  <Icon as={ShieldAlert} boxSize={4} />
                  <Text fontSize="2xs">{tx("quotaFull", "已达上限，请先删除不再需要的直链。")}</Text>
                </HStack>
              )}
              {listBusy && items.length === 0 ? (
                <Text fontSize="xs" color={subTextColor}>
                  {tx("loading", "加载中…")}
                </Text>
              ) : items.length === 0 ? (
                <Text fontSize="xs" color={subTextColor}>
                  {tx("emptyLinks", "还没有生成过直链。")}
                </Text>
              ) : (
                <VStack align="stretch" spacing={2} maxH="320px" overflowY="auto">
                  {items.map((item) => {
                    const closed = (item.status || "active") === "deleted";
                    return (
                      <HStack
                        key={item.id}
                        justify="space-between"
                        spacing={2}
                        px={3}
                        py={2}
                        borderRadius="md"
                        border="1px solid"
                        borderColor={borderColor}
                        opacity={closed ? 0.72 : 1}
                        bg={closed ? softBg : "transparent"}
                      >
                        <VStack align="start" spacing={0} minW={0} flex={1}>
                          <Text
                            fontSize="xs"
                            color={headingColor}
                            fontWeight="500"
                            isTruncated
                            textDecoration={closed ? "line-through" : "none"}
                          >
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
                                PROVIDER_META[item.provider].labelKey.replace("cloudDrive.", ""),
                                PROVIDER_META[item.provider].labelFallback,
                              )}
                            </Tag>
                            {closed && (
                              <Tag size="sm" variant="solid" colorScheme="red" fontSize="2xs">
                                {item.deletedType || tx("deletedTag", "违规封禁")}
                              </Tag>
                            )}
                            <Text fontSize="2xs" color={subTextColor}>
                              {formatSize(item.fileSize)} · {tx("accessCount", "访问")} {item.accessCount}
                            </Text>
                          </HStack>
                        </VStack>
                        <HStack spacing={1}>
                          {closed ? (
                            <Text fontSize="2xs" color="red.400" whiteSpace="nowrap">
                              {tx("closedHint", "已关闭")}
                            </Text>
                          ) : (
                            <>
                              <IconButton
                                aria-label={tx("copyLink", "复制直链")}
                                size="xs"
                                variant="ghost"
                                icon={<Copy size={13} />}
                                onClick={() => copyText(`https://dl.box.lunath.cn/d/${item.id}`)}
                              />
                              <IconButton
                                aria-label={tx("delete", "删除")}
                                size="xs"
                                variant="ghost"
                                colorScheme="red"
                                icon={<Trash2 size={13} />}
                                onClick={() => removeItem(item.id)}
                              />
                            </>
                          )}
                        </HStack>
                      </HStack>
                    );
                  })}
                </VStack>
              )}
            </VStack>
          </SimpleGrid>

          <Box bg={softBg} borderRadius="lg" px={4} py={3}>
            <Text fontSize="2xs" color={subTextColor} lineHeight="1.8">
              {tx(
                "disclaimer",
                "直链由云端解析生成，仅用于本人加速下载；请勿分享违规内容。云端不会向客户端下发任何网盘登录凭据。",
              )}
            </Text>
          </Box>
        </VStack>
      )}
    </Box>
  );
}
