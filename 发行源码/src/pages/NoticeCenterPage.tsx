import { Box, VStack, HStack, Flex, Text, Heading, Button, Badge, Divider, Spinner, useColorModeValue, Grid } from "@chakra-ui/react";
import { Megaphone, RefreshCw, Sparkles, Users } from "lucide-react";
import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { announcementSourceLine } from "@/lib/site";
import { linkifyText } from "@/lib/linkify";
import { store } from "@/lib/store";
import { useUiStyle } from "@/contexts/ui-style-context";
import { ChangelogGroups } from "@/components/changelog-groups";
import bundledChangelog from "@/lib/changelog-14.4.0";
import { fetchChangelog, normalizeChangelogVersion, type ChangelogEntry } from "@/lib/changelog";
import { IS_DEMO_BUILD } from "@/lib/build-flags";
import { TodayPopularity, useTodayPopularityEnabled } from "@/components/TodayPopularity";
import { RandomQuote, useRandomQuoteEnabled } from "@/components/RandomQuote";
import RandomImageCard, { useRandomImageEnabled } from "@/components/RandomImageCard";
import MoodCard from "@/components/MoodCard";
import {
  FeedbackCard,
  DocsCard,
  QqGroupCard,
  useFeedbackEnabled,
  useDocsCardEnabled,
  useQqGroupCardEnabled,
} from "@/components/QqFeedbackCards";
import { HomeAdCards } from "@/components/ads/home-ad-card";
import { useAds } from "@/hooks/use-ads";

interface Announcement {
  title: string;
  content: string;
  important: boolean;
  create_time: string;
}

interface AnnouncementResponse {
  version: number;
  announce_list: Announcement[];
  source: string;
  stale: boolean;
  host: string;
  fetched_at_ms: number;
  error: string;
}

/**
 * 读取「心境卡片」本地开关（原首页开关 key 保持不变），
 * 让用户在设置页关闭后这里同步隐藏。
 */
function useMoodCardSwitch() {
  const [enabled, setEnabled] = useState(true);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const saved = await store.get<boolean>("lunathbox_mood_card_enabled");
        if (saved !== null && saved !== undefined) {
          setEnabled(saved);
        } else {
          const ls = localStorage.getItem("lunathbox_mood_card_enabled");
          if (ls !== null) setEnabled(ls === "true");
        }
      } catch {
        /* store 不可用时保留默认值 */
      }
      setReady(true);
    })();
    const handler = (e: CustomEvent) => setEnabled(Boolean(e.detail));
    window.addEventListener("mood-card-setting-changed", handler as EventListener);
    return () => window.removeEventListener("mood-card-setting-changed", handler as EventListener);
  }, []);

  return { enabled, ready };
}

export default function NoticeCenterPage() {
  const { t } = useTranslation();
  const { style: uiStyle } = useUiStyle();
  const titleColor = useColorModeValue("#0f172a", "#f8fafc");
  const mutedColor = useColorModeValue("rgba(15,23,42,0.62)", "rgba(255,255,255,0.62)");
  const contentColor = useColorModeValue("gray.700", "gray.200");
  const dateColor = useColorModeValue("gray.500", "gray.400");
  const countColor = useColorModeValue("purple.500", "#b794f4");

  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [srcText, setSrcText] = useState("");
  const [liveChangelog, setLiveChangelog] = useState<ChangelogEntry[]>(bundledChangelog);

  const { enabled: todayPopularityEnabled, ready: todayPopularityReady } = useTodayPopularityEnabled();
  const { enabled: randomQuoteEnabled, ready: randomQuoteReady } = useRandomQuoteEnabled();
  const { enabled: randomImageEnabled, ready: randomImageReady } = useRandomImageEnabled();
  const { enabled: moodCardEnabled, ready: moodCardReady } = useMoodCardSwitch();
  const { enabled: feedbackEnabled, ready: feedbackReady } = useFeedbackEnabled();
  const { enabled: qqGroupCardEnabled, ready: qqGroupCardReady } = useQqGroupCardEnabled();
  const { enabled: docsCardEnabled, ready: docsCardReady } = useDocsCardEnabled();
  const { home: homeAds } = useAds();

  const markAllRead = useCallback(async () => {
    try {
      const now = new Date().toISOString();
      localStorage.setItem("lunathbox_announcement_last_read", now);
      await store.set("lunathbox_announcement_last_read", now);
      await store.save();
      window.dispatchEvent(new Event("announcement-read-changed"));
    } catch {
      /* 本地标记失败不阻塞公告阅读 */
    }
  }, []);

  const loadAnnouncements = useCallback(
    async (forceRefresh: boolean) => {
      if (forceRefresh) setLoading(true);
      try {
        const response = await invoke<AnnouncementResponse>(
          "get_announcements",
          forceRefresh ? { forceRefresh: true } : {},
        );
        setAnnouncements(response.announce_list || []);
        setSrcText(announcementSourceLine(response));
        void fetchChangelog(forceRefresh)
          .then((list) => {
            if (Array.isArray(list) && list.length > 0) setLiveChangelog(list);
          })
          .catch(() => {});
        if ((response.announce_list || []).length > 0) {
          await markAllRead();
        }
      } catch (e) {
        console.debug("[notice-center] fetch failed:", e);
        setSrcText(t("home.serverOffline"));
      } finally {
        setLoading(false);
        setInitialLoading(false);
      }
    },
    [markAllRead, t],
  );

  useEffect(() => {
    void loadAnnouncements(false);
  }, [loadAnnouncements]);

  const latestEntry = liveChangelog[0] || bundledChangelog[0];
  const moodCardVisible = !IS_DEMO_BUILD && moodCardReady && moodCardEnabled;
  const isAurora = uiStyle === "aurora";

  const showNewsSection =
    (todayPopularityReady && todayPopularityEnabled) ||
    (randomQuoteReady && randomQuoteEnabled);
  const showPersonalSection =
    moodCardVisible ||
    (randomImageReady && randomImageEnabled);
  const showCommunitySection =
    (feedbackReady && feedbackEnabled) ||
    (docsCardReady && docsCardEnabled) ||
    (qqGroupCardReady && qqGroupCardEnabled) ||
    homeAds.length > 0;

  return (
    <Box
      pt={isAurora ? 1 : 6}
      px={isAurora ? 0 : { base: 3, md: 6 }}
      pb={8}
      w="full"
      minW={0}
      data-testid="notice-center-page"
    >
      <VStack spacing={5} align="stretch" minW={0}>
        {/* 顶部标题与手动强制回源刷新 */}
        <Flex
          justify="space-between"
          align={{ base: "flex-start", md: "center" }}
          direction={{ base: "column", md: "row" }}
          gap={4}
        >
          <HStack spacing={3} align="center" minW={0}>
            <Box
              w="44px"
              h="44px"
              borderRadius="14px"
              display="flex"
              alignItems="center"
              justifyContent="center"
              flexShrink={0}
              color="#b45309"
              bg="rgba(245, 158, 11, 0.14)"
            >
              <Megaphone size={22} />
            </Box>
            <Box minW={0}>
              <Heading size="lg" color={titleColor} lineHeight="1.3">
                {t("noticeCenter.title", "公告与资讯")}
              </Heading>
              <Text mt={1} fontSize="sm" color={mutedColor}>
                {t("noticeCenter.subtitle", "官方公告、版本更新日志与日常资讯集中在这里，点开就能直接看。")}
              </Text>
            </Box>
          </HStack>
          <Button
            leftIcon={<RefreshCw size={15} />}
            size="sm"
            variant="outline"
            flexShrink={0}
            whiteSpace="nowrap"
            isLoading={loading}
            isDisabled={loading}
            onClick={() => void loadAnnouncements(true)}
            className="lunath-aurora-action"
            minH="2.5rem"
            h="auto"
            px={4}
            borderRadius="12px"
          >
            {t("home.refreshAnnouncement")}
          </Button>
        </Flex>

        {/* 官方公告：内嵌完整正文，无需再点小卡片二次弹窗 */}
        <Box className="lunath-aurora-panel" p={{ base: 4, md: 6 }} borderRadius="20px" minW={0}>
          <HStack justify="space-between" wrap="wrap" gap={2} mb={4}>
            <HStack spacing={2}>
              <Text fontSize="md" fontWeight="700" className="lunath-aurora-strong">
                {t("home.announcementList")}
              </Text>
              {announcements.length > 0 && (
                <Badge colorScheme="purple" borderRadius="full" px={2}>
                  {announcements.length}
                </Badge>
              )}
            </HStack>
            {srcText && (
              <Text fontSize="xs" color={mutedColor}>
                {srcText}
              </Text>
            )}
          </HStack>

          {initialLoading ? (
            <VStack py={6} spacing={3}>
              <Spinner size="md" color={countColor} />
              <Text fontSize="sm" color={mutedColor}>
                {t("home.loading")}
              </Text>
            </VStack>
          ) : announcements.length === 0 ? (
            <Box py={6} textAlign="center">
              <Text fontSize="sm" color={mutedColor}>
                {t("home.noAnnouncement")}
              </Text>
              {srcText && (
                <Text mt={1} fontSize="xs" color={mutedColor} opacity={0.85}>
                  {srcText}
                </Text>
              )}
            </Box>
          ) : (
            <VStack spacing={4} align="stretch" divider={<Divider opacity={0.4} />}>
              {announcements.map((item, index) => (
                <Box key={`${item.title}-${index}`} minW={0}>
                  <HStack justify="space-between" align="center" wrap="wrap" gap={2} mb={2}>
                    <HStack spacing={2} minW={0} wrap="wrap">
                      <Text fontWeight="700" fontSize="md" color={contentColor} wordBreak="break-word">
                        {item.title}
                      </Text>
                      {item.important && (
                        <Badge colorScheme="red" fontSize="xs" flexShrink={0}>
                          {t("home.important")}
                        </Badge>
                      )}
                    </HStack>
                    <Text fontSize="xs" color={dateColor} flexShrink={0}>
                      {item.create_time}
                    </Text>
                  </HStack>
                  <Text
                    fontSize="sm"
                    color={contentColor}
                    whiteSpace="pre-wrap"
                    wordBreak="break-word"
                    lineHeight="1.8"
                  >
                    {linkifyText(item.content, countColor)}
                  </Text>
                </Box>
              ))}
            </VStack>
          )}
        </Box>

        {/* 版本更新日志：默认全部分组平铺，不做收起/展开 */}
        {latestEntry && (
          <Box className="lunath-aurora-panel" p={{ base: 4, md: 6 }} borderRadius="20px" minW={0}>
            <HStack justify="space-between" wrap="wrap" gap={2} mb={4}>
              <HStack spacing={2}>
                <Sparkles size={16} className="lunath-aurora-eyebrow" />
                <Text fontSize="md" fontWeight="700" className="lunath-aurora-strong">
                  {t("noticeCenter.changelogTitle", "版本更新日志")}
                </Text>
                <Badge colorScheme="green" borderRadius="full" px={2}>
                  v{normalizeChangelogVersion(latestEntry.version)}
                </Badge>
              </HStack>
              <Text fontSize="xs" color={mutedColor}>
                {latestEntry.date}
              </Text>
            </HStack>
            <ChangelogGroups
              groups={latestEntry.groups || []}
              body={latestEntry.body}
              emptyText={t("noticeCenter.noChangelog", "暂无更新日志")}
            />
          </Box>
        )}

        {/* 今日热门与每日一言：保留各自原有开关，自然横向排布 */}
        {showNewsSection && (
          <Box className="lunath-aurora-panel" p={{ base: 4, md: 5 }} borderRadius="20px" minW={0}>
            <Text fontSize="sm" fontWeight="700" className="lunath-aurora-strong" mb={3}>
              {t("noticeCenter.newsSection", "今日热门与每日一言")}
            </Text>
            <Flex wrap="wrap" gap={3} align="stretch" minW={0}>
              {todayPopularityReady && todayPopularityEnabled && <TodayPopularity />}
              {randomQuoteReady && randomQuoteEnabled && <RandomQuote />}
            </Flex>
          </Box>
        )}

        {/* 个性化小组件：随机图与心境卡，开关仍由设置页控制 */}
        {showPersonalSection && (
          <Box className="lunath-aurora-panel" p={{ base: 4, md: 5 }} borderRadius="20px" minW={0}>
            <Flex justify="space-between" align="baseline" wrap="wrap" gap={2} mb={3}>
              <Text fontSize="sm" fontWeight="700" className="lunath-aurora-strong">
                {t("noticeCenter.personalSection", "个性化小组件")}
              </Text>
              <Text fontSize="xs" color={mutedColor}>
                {t("noticeCenter.switchHint", "以上小卡片的显示与隐藏仍由「设置」里的对应开关控制")}
              </Text>
            </Flex>
            <Grid
              templateColumns={{ base: "1fr", md: "repeat(2, minmax(0, 1fr))" }}
              gap={3}
              minW={0}
            >
              {randomImageReady && randomImageEnabled && (
                <Box minW={0} w="full">
                  <RandomImageCard />
                </Box>
              )}
              {moodCardVisible && (
                <Box minW={0} w="full">
                  <MoodCard />
                </Box>
              )}
            </Grid>
          </Box>
        )}

        {/* 社区与支持：反馈 / 文档 / QQ群 / 线上广告统一收纳到底部 */}
        {showCommunitySection && (
          <Box className="lunath-aurora-panel" p={{ base: 4, md: 5 }} borderRadius="20px" minW={0}>
            <HStack spacing={2} mb={3}>
              <Users size={15} className="lunath-aurora-eyebrow" />
              <Text fontSize="sm" fontWeight="700" className="lunath-aurora-strong">
                {t("noticeCenter.communitySection", "社区与支持")}
              </Text>
            </HStack>
            <Flex wrap="wrap" gap={3} align="stretch" minW={0}>
              {feedbackReady && feedbackEnabled && <FeedbackCard />}
              {docsCardReady && docsCardEnabled && <DocsCard />}
              {qqGroupCardReady && qqGroupCardEnabled && <QqGroupCard />}
            </Flex>
            {homeAds.length > 0 && (
              <Box mt={3} minW={0}>
                <HomeAdCards ads={homeAds} />
              </Box>
            )}
          </Box>
        )}
      </VStack>
    </Box>
  );
}
