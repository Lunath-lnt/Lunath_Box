import { Box, Text, Flex, HStack, VStack } from "@chakra-ui/react";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import GameLauncher from "@/components/GameLauncher";
import { TodayPopularity, useTodayPopularityEnabled } from "@/components/TodayPopularity";
import { AnnouncementCard, useAnnouncementEnabled } from "@/components/AnnouncementCard";
import { RandomQuote, useRandomQuoteEnabled } from "@/components/RandomQuote";
import { useState, useEffect, useRef } from "react";
import HardwareModelCard from "@/components/HardwareModelCard";
import GameWinKeyCard from "@/components/GameWinKeyCard";
import RandomImageCard, { useRandomImageEnabled } from "@/components/RandomImageCard";
import MoodCard from "@/components/MoodCard";
import { FeedbackCard, DocsCard, QqGroupCard, useFeedbackEnabled, useDocsCardEnabled, useQqGroupCardEnabled } from "@/components/QqFeedbackCards";
import { HomeAdCards } from "@/components/ads/home-ad-card";
import { useAds } from "@/hooks/use-ads";
import { store } from "@/lib/store";
import { getGreeting, rollEasterEgg, EASTER_EGG_TEXT } from "@/lib/greetings";
import { invoke } from "@tauri-apps/api/core";
import { useUiStyle } from "@/contexts/ui-style-context";
import { AuroraHome } from "@/components/home/aurora-home";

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

export default function HomePage() {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const { style: uiStyle } = useUiStyle();
  const adaptiveTextColor = useAdaptiveTextColor();
  const [greetingText, setGreetingText] = useState("");
  const usernameRef = useRef("");
  const [gameLauncherEnabled, setGameLauncherEnabled] = useState(true);
  const [homeHardwareModelEnabled, setHomeHardwareModelEnabled] = useState(true);
  const [gameWinKeyCardEnabled, setGameWinKeyCardEnabled] = useState(true);
  const [moodCardEnabled, setMoodCardEnabled] = useState(true);
  const [homeCardsReady, setHomeCardsReady] = useState(false);

  const computeGreeting = () => {
    if (rollEasterEgg()) return EASTER_EGG_TEXT;
    // 非中文界面：走语言包的时段问候。
    // 中文那 30 多条带颜文字的变体只在中文下用，不硬翻成别的语言 ——
    // 颜文字和"修仙"这类梗翻过去只会更怪。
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

  // 获取用户名：优先使用自定义标题用户名，留空时回退到系统用户名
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

  // 每分钟刷新一次，跨时段自动切换问候
  useEffect(() => {
    const timer = setInterval(() => setGreetingText(computeGreeting()), 60000);
    setGreetingText(computeGreeting());
    return () => clearInterval(timer);
  }, []);

  // 切语言后立刻重算问候，不用等下一次 60 秒轮询
  useEffect(() => {
    const onChange = () => setGreetingText(computeGreeting());
    i18n.on("languageChanged", onChange);
    return () => {
      i18n.off("languageChanged", onChange);
    };
  }, [i18n]);

  const {
    enabled: todayPopularityEnabled,
    ready: todayPopularityReady,
  } = useTodayPopularityEnabled();
  const { enabled: feedbackEnabled, ready: feedbackReady } = useFeedbackEnabled();
  const { enabled: qqGroupCardEnabled, ready: qqGroupCardReady } = useQqGroupCardEnabled();
  const { enabled: docsCardEnabled, ready: docsCardReady } = useDocsCardEnabled();
  const { enabled: announcementEnabled, ready: announcementReady } = useAnnouncementEnabled();
  const { enabled: randomQuoteEnabled, ready: randomQuoteReady } = useRandomQuoteEnabled();
  const { enabled: randomImageEnabled, ready: randomImageReady } = useRandomImageEnabled();
  const { home: homeAds } = useAds();
  useEffect(() => {
    (async () => {
      const saved = await store.get<boolean>("lunathbox_game_launcher_enabled");
      if (saved !== null && saved !== undefined) {
        setGameLauncherEnabled(saved);
      } else {
        // 兼容旧 localStorage
        const ls = localStorage.getItem("lunathbox_game_launcher_enabled");
        if (ls !== null) {
          setGameLauncherEnabled(ls === "true");
        }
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

  if (uiStyle === "aurora") {
    // 主路由会常驻挂载首页以减少回切加载；Aurora 在不可见时直接释放整个子树，
    // 避免 0.5 秒高频刷新和监控采样在其它页面后台空转。
    if (!homeActive) return <Box pt={1} />;
    const hasTopCards =
      (todayPopularityReady && todayPopularityEnabled) ||
      (announcementReady && announcementEnabled) ||
      (randomQuoteReady && randomQuoteEnabled) ||
      (feedbackReady && feedbackEnabled) ||
      (docsCardReady && docsCardEnabled) ||
      (qqGroupCardReady && qqGroupCardEnabled) ||
      homeAds.length > 0;
    const hasBottomCards =
      homeCardsReady &&
      (randomImageEnabled ||
        moodCardEnabled ||
        gameWinKeyCardEnabled ||
        homeHardwareModelEnabled ||
        gameLauncherEnabled);
    const extraContent = homeActive && (hasTopCards || hasBottomCards) ? (
      <Box as="section" className="lunath-aurora-extra" mt={2}>
        <Flex align="flex-end" justify="space-between" gap={3} wrap="wrap" mb={3}>
          <Text fontSize="md" fontWeight="700" color={adaptiveTextColor.text} textShadow={adaptiveTextColor.shadow}>
            {t("auroraHome.moreContent", "快捷内容")}
          </Text>
          <Text fontSize="xs" color={adaptiveTextColor.text} opacity={0.7} textShadow={adaptiveTextColor.shadow}>
            {t("auroraHome.moreContentHint", "公告、互动与本地工具卡片完整保留，可继续使用原有开关控制。")}
          </Text>
        </Flex>
        {hasTopCards && (
          <Flex gap={3} wrap="wrap" align="stretch" mb={hasBottomCards ? 4 : 0}>
            {todayPopularityReady && todayPopularityEnabled && <TodayPopularity />}
            {announcementReady && announcementEnabled && <AnnouncementCard />}
            {randomQuoteReady && randomQuoteEnabled && <RandomQuote />}
            {feedbackReady && feedbackEnabled && <FeedbackCard />}
            {docsCardReady && docsCardEnabled && <DocsCard />}
            {qqGroupCardReady && qqGroupCardEnabled && <QqGroupCard />}
            {homeAds.length > 0 && <HomeAdCards ads={homeAds} />}
          </Flex>
        )}
        {hasBottomCards && (
          <Box
            display="grid"
            gridTemplateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))", xl: "repeat(12, minmax(0, 1fr))" }}
            gap={3}
            alignItems="stretch"
          >
            {randomImageReady && randomImageEnabled && (
              <Box gridColumn={{ base: "span 1", md: "span 1", xl: "span 2" }} minW={0}>
                <RandomImageCard />
              </Box>
            )}
            {moodCardEnabled && (
              <Box gridColumn={{ base: "span 1", md: "span 1", xl: "span 2" }} minW={0}>
                <MoodCard />
              </Box>
            )}
            {gameWinKeyCardEnabled && (
              <Box gridColumn={{ base: "span 1", md: "span 1", xl: "span 4" }} minW={0}>
                <GameWinKeyCard />
              </Box>
            )}
            {gameLauncherEnabled && (
              <Box gridColumn={{ base: "span 1", md: "span 1", xl: "span 4" }} minW={0}>
                <GameLauncher />
              </Box>
            )}
            {homeHardwareModelEnabled && (
              <Box gridColumn={{ base: "span 1", md: "span 2", xl: "span 12" }} minW={0}>
                <HardwareModelCard />
              </Box>
            )}
          </Box>
        )}
      </Box>
    ) : null;
    return (
      <Box pt={1}>
        <AuroraHome greeting={greeting} active={homeActive} extraContent={extraContent} />
      </Box>
    );
  }

  return (
    <Box pt={8} pr={4} pb={4} pl={4} h="calc(100vh - 120px)" position="relative" overflowX="hidden">
      <Flex gap={6} h="100%" align="flex-start">
        <Box flex={1}>
          {/* 3xl(30px) 比其它页面的大标题（Heading size=lg，实测 24px）还号外一档，
              用户反馈"板块过大、不协调"里首页这一行最扎眼；统一到 2xl=24px */}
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
          moodCardEnabled ||
          gameWinKeyCardEnabled ||
          homeHardwareModelEnabled) && (
        <Box position="absolute" bottom={4} left={4} w="min(22.5rem, 100%)">
          <VStack spacing={2} align="stretch">
            {(randomImageReady && randomImageEnabled) || moodCardEnabled ? (
              <HStack spacing={2} align="stretch" w="full" justify="space-between">
                {randomImageReady && randomImageEnabled && <RandomImageCard />}
                {moodCardEnabled && <MoodCard />}
              </HStack>
            ) : null}
            {gameWinKeyCardEnabled && <GameWinKeyCard />}
            {homeHardwareModelEnabled && <HardwareModelCard />}
          </VStack>
        </Box>
      )}

      {homeCardsReady && gameLauncherEnabled && (
        <Box
          position="absolute"
          bottom={4}
          right={4}
        >
          <GameLauncher />
        </Box>
      )}
    </Box>
  );
}
