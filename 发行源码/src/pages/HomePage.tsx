import { Box, Text, Flex, HStack, VStack, Button, Heading, Grid } from "@chakra-ui/react";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import GameLauncher from "@/components/GameLauncher";
import { TodayPopularity, useTodayPopularityEnabled } from "@/components/TodayPopularity";
import { AnnouncementCard, useAnnouncementEnabled } from "@/components/AnnouncementCard";
import { RandomQuote, useRandomQuoteEnabled } from "@/components/RandomQuote";
import { useState, useEffect, useRef } from "react";
import HardwareModelCard from "@/components/HardwareModelCard";
import GameWinKeyCard from "@/components/GameWinKeyCard";
import RandomImageCard, { useRandomImageEnabled } from "@/components/RandomImageCard";
import MoodCard from "@/components/MoodCard";
import { IS_DEMO_BUILD } from "@/lib/build-flags";
import { FeedbackCard, DocsCard, QqGroupCard, useFeedbackEnabled, useDocsCardEnabled, useQqGroupCardEnabled } from "@/components/QqFeedbackCards";
import { HomeAdCards } from "@/components/ads/home-ad-card";
import { useAds } from "@/hooks/use-ads";
import { store } from "@/lib/store";
import { getGreeting, rollEasterEgg, EASTER_EGG_TEXT } from "@/lib/greetings";
import { invoke } from "@tauri-apps/api/core";
import { useUiStyle } from "@/contexts/ui-style-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import {
  ArrowUpRight,
  Cpu,
  Gauge,
  Megaphone,
  Package,
  Rocket,
  Stethoscope,
  Trash2,
  Undo2,
  Zap,
} from "lucide-react";

/**
 * 将问候语末尾的颜文字/表情块拆出来，用于整体换行（nowrap），
 * 避免颜文字被折行拆成上下两行。找不到颜文字起始括号时原样返回。
 */
function splitEmojiBlock(text: string): { main: string; emoji: string } {
  const startChars = ["(", "（", "[", "【", "｟", "〘", "「", "『", "［"];
  let pos = -1;
  for (const c of startChars) {
    const idx = text.lastIndexOf(c);
    if (idx > pos) pos = idx;
  }
  if (pos <= 0) return { main: text, emoji: "" };
  return { main: text.slice(0, pos).trimEnd(), emoji: text.slice(pos) };
}

interface HomeNoticeItem {
  title: string;
  content: string;
  important: boolean;
  create_time: string;
}

interface HomeNoticeResponse {
  announce_list?: HomeNoticeItem[];
}

export default function HomePage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { style: uiStyle } = useUiStyle();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();
  const adaptiveTextColor = useAdaptiveTextColor();
  const [greetingText, setGreetingText] = useState("");
  const usernameRef = useRef("");
  const [gameLauncherEnabled, setGameLauncherEnabled] = useState(true);
  const [homeHardwareModelEnabled, setHomeHardwareModelEnabled] = useState(true);
  const [gameWinKeyCardEnabled, setGameWinKeyCardEnabled] = useState(true);
  const [moodCardEnabled, setMoodCardEnabled] = useState(true);
  const moodCardVisible = !IS_DEMO_BUILD && moodCardEnabled;
  const [homeCardsReady, setHomeCardsReady] = useState(false);

  // 公告速览与未读红点：公告正文统一收进独立「公告」页，首页只留轻量横幅入口
  const [latestNoticeTitle, setLatestNoticeTitle] = useState("");
  const [hasUnreadNotice, setHasUnreadNotice] = useState(false);

  const computeGreeting = () => {
    if (rollEasterEgg()) return EASTER_EGG_TEXT;
    if (i18n.language && i18n.language !== "zh") {
      const h = new Date().getHours();
      const key =
        h < 5 ? "lateNight" : h < 9 ? "morning" : h < 12 ? "forenoon"
        : h < 14 ? "noon" : h < 18 ? "afternoon" : h < 22 ? "evening" : "night";
      return t(`home.greeting.${key}`, { name: usernameRef.current });
    }
    return getGreeting(new Date(), usernameRef.current).text;
  };

  // 四个本地主页开关全部加载完成后才渲染卡片区域，避免默认值导致的闪烁
  const homeCardsReadyRef = useRef(0);
  const markHomeCardLoaded = () => {
    homeCardsReadyRef.current += 1;
    if (homeCardsReadyRef.current >= 4) setHomeCardsReady(true);
  };

  useEffect(() => {
    (async () => {
      try {
        const custom = await store.get<string>("lunathbox_home_username");
        if (custom && custom.trim()) {
          usernameRef.current = custom.trim();
        } else {
          const ls = localStorage.getItem("lunathbox_home_username");
          if (ls && ls.trim()) {
            usernameRef.current = ls.trim();
          } else {
            usernameRef.current = await invoke<string>("get_system_username");
          }
        }
      } catch {
        usernameRef.current = "";
      }
      setGreetingText(computeGreeting());
    })();

    const handleUsernameChange = () => {
      (async () => {
        try {
          const custom = await store.get<string>("lunathbox_home_username");
          if (custom && custom.trim()) {
            usernameRef.current = custom.trim();
          } else {
            const ls = localStorage.getItem("lunathbox_home_username");
            usernameRef.current = ls && ls.trim() ? ls.trim() : await invoke<string>("get_system_username");
          }
        } catch {
          usernameRef.current = "";
        }
        setGreetingText(computeGreeting());
      })();
    };

    window.addEventListener("home-username-setting-changed", handleUsernameChange);
    return () => window.removeEventListener("home-username-setting-changed", handleUsernameChange);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setGreetingText(computeGreeting()), 60000);
    setGreetingText(computeGreeting());
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const onChange = () => setGreetingText(computeGreeting());
    i18n.on("languageChanged", onChange);
    return () => {
      i18n.off("languageChanged", onChange);
    };
  }, [i18n]);

  const { enabled: announcementEnabled, ready: announcementReady } = useAnnouncementEnabled();
  const { enabled: todayPopularityEnabled, ready: todayPopularityReady } = useTodayPopularityEnabled();
  const { enabled: feedbackEnabled, ready: feedbackReady } = useFeedbackEnabled();
  const { enabled: qqGroupCardEnabled, ready: qqGroupCardReady } = useQqGroupCardEnabled();
  const { enabled: docsCardEnabled, ready: docsCardReady } = useDocsCardEnabled();
  const { enabled: randomQuoteEnabled, ready: randomQuoteReady } = useRandomQuoteEnabled();
  const { enabled: randomImageEnabled, ready: randomImageReady } = useRandomImageEnabled();
  const { home: homeAds } = useAds();

  useEffect(() => {
    const fetchNoticeSummary = async () => {
      try {
        const response = await invoke<HomeNoticeResponse>("get_announcements", {});
        const list = response.announce_list || [];
        if (list.length > 0) {
          setLatestNoticeTitle(list[0].title || "");
          let lastReadTime = await store.get<string>("lunathbox_announcement_last_read");
          if (!lastReadTime) lastReadTime = localStorage.getItem("lunathbox_announcement_last_read");
          if (lastReadTime) {
            const lastRead = new Date(lastReadTime).getTime();
            setHasUnreadNotice(list.some((a) => new Date(a.create_time).getTime() > lastRead));
          } else {
            setHasUnreadNotice(true);
          }
        } else {
          setLatestNoticeTitle("");
          setHasUnreadNotice(false);
        }
      } catch {
        setLatestNoticeTitle("");
        setHasUnreadNotice(false);
      }
    };
    void fetchNoticeSummary();
    const onReadChanged = () => setHasUnreadNotice(false);
    window.addEventListener("announcement-read-changed", onReadChanged);
    return () => window.removeEventListener("announcement-read-changed", onReadChanged);
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await store.get<boolean>("lunathbox_game_launcher_enabled");
      if (saved !== null && saved !== undefined) {
        setGameLauncherEnabled(saved);
      } else {
        const ls = localStorage.getItem("lunathbox_game_launcher_enabled");
        if (ls !== null) setGameLauncherEnabled(ls === "true");
      }
      markHomeCardLoaded();
    })();

    const handleGameLauncherChange = (e: CustomEvent) => {
      setGameLauncherEnabled(e.detail);
    };

    window.addEventListener("game-launcher-setting-changed", handleGameLauncherChange as EventListener);
    return () => {
      window.removeEventListener("game-launcher-setting-changed", handleGameLauncherChange as EventListener);
    };
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await store.get<boolean>("lunathbox_home_hardware_model_enabled");
      if (saved !== null && saved !== undefined) {
        setHomeHardwareModelEnabled(saved);
      } else {
        const ls = localStorage.getItem("lunathbox_home_hardware_model_enabled");
        if (ls !== null) setHomeHardwareModelEnabled(ls === "true");
      }
      markHomeCardLoaded();
    })();

    const handler = (e: CustomEvent) => {
      setHomeHardwareModelEnabled(e.detail);
    };

    window.addEventListener("home-hardware-model-setting-changed", handler as EventListener);
    return () => window.removeEventListener("home-hardware-model-setting-changed", handler as EventListener);
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await store.get<boolean>("lunathbox_game_win_key_card_enabled");
      if (saved !== null && saved !== undefined) {
        setGameWinKeyCardEnabled(saved);
      } else {
        const ls = localStorage.getItem("lunathbox_game_win_key_card_enabled");
        if (ls !== null) setGameWinKeyCardEnabled(ls === "true");
      }
      markHomeCardLoaded();
    })();

    const handler = (e: CustomEvent) => {
      setGameWinKeyCardEnabled(e.detail);
    };

    window.addEventListener("game-win-key-card-setting-changed", handler as EventListener);
    return () => window.removeEventListener("game-win-key-card-setting-changed", handler as EventListener);
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await store.get<boolean>("lunathbox_mood_card_enabled");
      if (saved !== null && saved !== undefined) {
        setMoodCardEnabled(saved);
      } else {
        const ls = localStorage.getItem("lunathbox_mood_card_enabled");
        if (ls !== null) setMoodCardEnabled(ls === "true");
      }
      markHomeCardLoaded();
    })();

    const handler = (e: CustomEvent) => {
      setMoodCardEnabled(e.detail);
    };

    window.addEventListener("mood-card-setting-changed", handler as EventListener);
    return () => window.removeEventListener("mood-card-setting-changed", handler as EventListener);
  }, []);

  const greeting = greetingText || t("home.title");
  const { main: greetingMain, emoji: greetingEmoji } = splitEmojiBlock(greeting);
  const homeActive = location.pathname === "/";

  // Aurora（新 UI）首页：实用清爽布局，彻底去掉底部「收起/展开快捷内容」折叠区与重复监控仪表盘
  if (uiStyle === "aurora") {
    // 主路由会常驻挂载首页以减少回切加载；不可见时不渲染子树。
    if (!homeActive) return <Box pt={1} />;

    const showWinKey = homeCardsReady && gameWinKeyCardEnabled;
    const showModelCard = homeCardsReady && homeHardwareModelEnabled;
    const showLauncher = homeCardsReady && gameLauncherEnabled;
    const hasSideCards = showWinKey || showModelCard;

    const quickEntries = [
      { key: "hardware", label: t("sidebar.hardware"), route: "/hardware", icon: Cpu, color: "#3b82f6" },
      { key: "builtin", label: t("sidebar.builtinTools"), route: "/builtin-tools", icon: Package, color: "#14b8a6" },
      { key: "optimize", label: t("sidebar.optimization"), route: "/optimization", icon: Zap, color: "#f59e0b" },
      { key: "clean", label: t("storageClean.title"), route: "/optimize/storage-clean", icon: Trash2, color: "#22c55e" },
      { key: "monitor", label: t("sidebar.monitorCenter"), route: "/monitor-center", icon: Gauge, color: "#06b6d4" },
      { key: "checkup", label: t("checkup.title"), route: "/checkup", icon: Stethoscope, color: "#ec4899" },
      { key: "boost", label: t("sidebar.boostCenter"), route: "/boost-center", icon: Rocket, color: "#8b5cf6" },
      { key: "rollback", label: t("sidebar.restoreCenter"), route: "/optimize/rollback", icon: Undo2, color: "#64748b" },
    ];

    return (
      <Box pt={1} pb={4} w="full" minW={0} data-testid="aurora-clean-home">
        <VStack align="stretch" spacing={5} minW={0}>
          {/* 顶部欢迎面板：问候 + 公告入口（带未读红点）+ 内置工具直达 */}
          <Box className="lunath-aurora-panel" p={{ base: 4, md: 6 }} borderRadius="22px" minW={0}>
            <Flex
              justify="space-between"
              align={{ base: "flex-start", md: "center" }}
              direction={{ base: "column", lg: "row" }}
              gap={5}
            >
              <Box minW={0}>
                <HStack spacing={2} mb={2}>
                  <Zap size={14} color={activeColor} />
                  <Text className="lunath-aurora-eyebrow">{t("auroraHome.cleanEyebrow", "LUNATH BOX · 实用首页")}</Text>
                </HStack>
                <Heading
                  size={{ base: "lg", md: "xl" }}
                  className="lunath-aurora-strong"
                  lineHeight="1.25"
                  letterSpacing="-0.01em"
                >
                  {greetingEmoji ? (
                    <>
                      {greetingMain}
                      <span style={{ whiteSpace: "nowrap" }}>{greetingEmoji}</span>
                    </>
                  ) : (
                    greeting
                  )}
                </Heading>
                <Text mt={2} fontSize="sm" className="lunath-aurora-muted" maxW="44rem">
                  {t("auroraHome.cleanSubtitle", "常用功能直接摆开，公告与更新日志收进了左侧「公告」页，想看随时点开。")}
                </Text>
              </Box>

              <HStack spacing={3} flexShrink={0} wrap="wrap">
                <Box
                  as="button"
                  type="button"
                  className="lunath-aurora-action"
                  minH="2.75rem"
                  px={4}
                  py={2}
                  borderRadius="14px"
                  whiteSpace="nowrap"
                  flexShrink={0}
                  onClick={() => navigate("/notice")}
                  aria-label={t("noticeCenter.openNotice", "公告与资讯")}
                  data-testid="home-open-notice-btn"
                >
                  <Box position="relative" display="inline-flex">
                    <Megaphone size={17} color={activeColor} />
                    {hasUnreadNotice && (
                      <Box
                        position="absolute"
                        top="-3px"
                        right="-5px"
                        w="8px"
                        h="8px"
                        bg="red.500"
                        borderRadius="full"
                        data-testid="home-notice-unread-dot"
                      />
                    )}
                  </Box>
                  <Text fontSize="sm" fontWeight="700" whiteSpace="nowrap">
                    {t("noticeCenter.openNotice", "公告与资讯")}
                  </Text>
                  <ArrowUpRight size={14} className="lunath-aurora-action-arrow" />
                </Box>

                <Box
                  as="button"
                  type="button"
                  className="lunath-aurora-action"
                  minH="2.75rem"
                  px={4}
                  py={2}
                  borderRadius="14px"
                  whiteSpace="nowrap"
                  flexShrink={0}
                  onClick={() => navigate("/builtin-tools")}
                >
                  <Package size={17} color={activeColor} />
                  <Text fontSize="sm" fontWeight="700" whiteSpace="nowrap">
                    {t("sidebar.builtinTools")}
                  </Text>
                </Box>
              </HStack>
            </Flex>

            {/* 最新公告速览横幅：单行不折叠，受「公告显示」开关控制 */}
            {announcementReady && announcementEnabled && (
              <Box
                as="button"
                type="button"
                className="lunath-aurora-action"
                mt={4}
                w="full"
                minH="3rem"
                px={3.5}
                py={2}
                borderRadius="14px"
                textAlign="left"
                onClick={() => navigate("/notice")}
              >
                <Box
                  w="28px"
                  h="28px"
                  borderRadius="9px"
                  display="flex"
                  alignItems="center"
                  justifyContent="center"
                  color={activeColor}
                  bg="rgba(59, 130, 246, 0.12)"
                  flexShrink={0}
                >
                  <Megaphone size={15} />
                </Box>
                <Text fontSize="xs" fontWeight="700" color={activeColor} flexShrink={0} whiteSpace="nowrap">
                  {t("noticeCenter.latestLabel", "最新公告")}
                </Text>
                <Text fontSize="sm" className="lunath-aurora-strong" noOfLines={1} flex={1} minW={0}>
                  {latestNoticeTitle || t("noticeCenter.viewAll", "点击查看官方公告与更新日志")}
                </Text>
                <ArrowUpRight size={15} className="lunath-aurora-action-arrow" />
              </Box>
            )}
          </Box>

          {/* 实用功能直接平铺：游戏快捷启动（保留用户自定义宽高）+ Win键卡 / 配置速览卡 */}
          {(showLauncher || hasSideCards) && (
            <Flex wrap="wrap" align="flex-start" gap={4} minW={0}>
              {showLauncher && (
                <Box minW={0} maxW="full" flexShrink={0} data-testid="home-game-launcher-slot">
                  <GameLauncher />
                </Box>
              )}
              {hasSideCards && (
                <VStack
                  spacing={3}
                  align="stretch"
                  flex={1}
                  minW={{ base: "100%", sm: "17rem" }}
                  w="auto"
                >
                  {showWinKey && (
                    <Box w="full" minW={0}>
                      <GameWinKeyCard />
                    </Box>
                  )}
                  {showModelCard && (
                    <Box w="full" minW={0} sx={{ "& > div": { maxW: "100%" } }}>
                      <HardwareModelCard />
                    </Box>
                  )}
                </VStack>
              )}
            </Flex>
          )}

          {/* 常用功能直达：8 个高频入口一键直达 */}
          <Box minW={0}>
            <Flex justify="space-between" align="baseline" mb={3} px={1} wrap="wrap" gap={2}>
              <Text fontSize="md" fontWeight="700" className="lunath-aurora-strong">
                {t("auroraHome.quickActions")}
              </Text>
              <Text fontSize="xs" className="lunath-aurora-muted">
                {t("auroraHome.quickActionsHint")}
              </Text>
            </Flex>
            <Grid
              templateColumns={{
                base: "repeat(2, minmax(0, 1fr))",
                md: "repeat(4, minmax(0, 1fr))",
              }}
              gap={3}
              minW={0}
            >
              {quickEntries.map((entry) => (
                <Box
                  key={entry.key}
                  as="button"
                  type="button"
                  className="lunath-aurora-action"
                  onClick={() => navigate(entry.route)}
                  minW={0}
                >
                  <Box className="lunath-aurora-action-icon" style={{ color: entry.color }}>
                    <entry.icon size={17} />
                  </Box>
                  <Text
                    fontSize="sm"
                    fontWeight="600"
                    className="lunath-aurora-strong"
                    noOfLines={1}
                    minW={0}
                    textAlign="left"
                  >
                    {entry.label}
                  </Text>
                  <ArrowUpRight size={14} className="lunath-aurora-action-arrow" />
                </Box>
              ))}
            </Grid>
          </Box>
        </VStack>
      </Box>
    );
  }

  // 经典（非 Aurora）首页保持原有排版不变
  return (
    <Box pt={8} pr={4} pb={4} pl={4} h="calc(100vh - 120px)" position="relative" overflowX="hidden">
      <Flex gap={6} h="100%" align="flex-start">
        <Box flex={1}>
          <Text fontSize="2xl" fontWeight="bold" color={adaptiveTextColor.text} textShadow={adaptiveTextColor.shadow} lineHeight="1.4">
            {greetingEmoji ? (
              <>
                {greetingMain}
                <span style={{ whiteSpace: "nowrap" }}>{greetingEmoji}</span>
              </>
            ) : (
              greeting
            )}
          </Text>
          {(todayPopularityReady && todayPopularityEnabled) ||
          (announcementReady && announcementEnabled) ||
          (randomQuoteReady && randomQuoteEnabled) ? (
            <HStack mt={3} spacing={3}>
              {todayPopularityReady && todayPopularityEnabled && <TodayPopularity />}
              {announcementReady && announcementEnabled && <AnnouncementCard />}
              {randomQuoteReady && randomQuoteEnabled && <RandomQuote />}
            </HStack>
          ) : null}
        </Box>
        {(feedbackReady && feedbackEnabled) || (docsCardReady && docsCardEnabled) || (qqGroupCardReady && qqGroupCardEnabled) || homeAds.length > 0 ? (
          <Box pt={6}>
            <VStack spacing={2} align="stretch">
              {feedbackReady && feedbackEnabled && <FeedbackCard />}
              {docsCardReady && docsCardEnabled && <DocsCard />}
              {qqGroupCardReady && qqGroupCardEnabled && <QqGroupCard />}
              {homeAds.length > 0 && <HomeAdCards ads={homeAds} />}
            </VStack>
          </Box>
        ) : null}
      </Flex>

      {homeCardsReady &&
        (randomImageEnabled ||
          moodCardVisible ||
          gameWinKeyCardEnabled ||
          homeHardwareModelEnabled) && (
        <Box position="absolute" bottom={4} left={4} w="min(22.5rem, 100%)">
          <VStack spacing={2} align="stretch">
            {(randomImageReady && randomImageEnabled) || moodCardVisible ? (
              <HStack spacing={2} align="stretch" w="full" justify="space-between">
                {randomImageReady && randomImageEnabled && <RandomImageCard />}
                {moodCardVisible && <MoodCard />}
              </HStack>
            ) : null}
            {gameWinKeyCardEnabled && <GameWinKeyCard />}
            {homeHardwareModelEnabled && <HardwareModelCard />}
          </VStack>
        </Box>
      )}

      {homeCardsReady && gameLauncherEnabled && (
        <Box position="absolute" bottom={4} right={4}>
          <GameLauncher />
        </Box>
      )}
    </Box>
  );
}
