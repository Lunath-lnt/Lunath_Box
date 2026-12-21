import { Box, Text, VStack, useColorModeValue, Modal, ModalOverlay, ModalContent, ModalHeader, ModalBody, ModalCloseButton, useDisclosure, Badge, Divider, HStack, Spinner, IconButton } from "@chakra-ui/react";
import { RefreshCw } from "lucide-react";
import { linkifyText } from "@/lib/linkify";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { announcementSourceLine } from "@/lib/site";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useBackground } from "@/contexts/background-context";
import { store } from "@/lib/store";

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

export function useAnnouncementEnabled() {
  const [state, setState] = useState({ enabled: false, ready: false });

  useEffect(() => {
    (async () => {
      let enabled = true;
      const saved = await store.get<boolean>("lunathbox_announcement_enabled");
      if (saved !== null && saved !== undefined) {
        enabled = saved;
      } else {
        const ls = localStorage.getItem("lunathbox_announcement_enabled");
        if (ls !== null) enabled = ls === "true";
      }
      setState((s) => ({ ...s, enabled, ready: true }));
    })();
  }, []);

  useEffect(() => {
    const handler = (e: CustomEvent) => setState((s) => ({ ...s, enabled: e.detail }));
    window.addEventListener("announcement-setting-changed", handler as EventListener);
    return () => window.removeEventListener("announcement-setting-changed", handler as EventListener);
  }, []);

  return state;
}

export function AnnouncementCard() {
  const { t } = useTranslation();
  const { liquidGlassEnabled } = useBackground();
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasUnread, setHasUnread] = useState(false);
  const [srcText, setSrcText] = useState("");

  const labelColor = useColorModeValue("gray.500", "#ffffff");
  const cardBg = useColorModeValue("white", "#1a1a1a");
  const borderColor = useColorModeValue("gray.200", "#333333");
  const contentColor = useColorModeValue("gray.700", "#cccccc");
  const dateColor = useColorModeValue("gray.400", "#666666");
  const countColor = useColorModeValue("purple.500", "#b794f4");
  const modalBg = useColorModeValue("white", "#1a1a1a");
  const actionHoverBg = useColorModeValue("blackAlpha.100", "whiteAlpha.100");

  useEffect(() => {
    const fetchAnnouncements = async () => {
      try {
        const response = await invoke<AnnouncementResponse>("get_announcements");
        setAnnouncements(response.announce_list);
        setSrcText(announcementSourceLine(response));

        // 优先从 store 读取，兼容旧 localStorage
        let lastReadTime = await store.get<string>("lunathbox_announcement_last_read");
        if (!lastReadTime) {
          lastReadTime = localStorage.getItem("lunathbox_announcement_last_read");
        }

        if (response.announce_list.length > 0 && lastReadTime) {
          const lastRead = new Date(lastReadTime);
          const hasNew = response.announce_list.some(a => new Date(a.create_time) > lastRead);
          setHasUnread(hasNew);
        } else if (response.announce_list.length > 0) {
          setHasUnread(true);
        }
      } catch (e) {
        // 原始错误（error sending request for url … / dns error / os error 11001）只进控制台，
        // 界面上只留一句短中文：那条红字串贴在公告弹窗里对用户没有任何意义。
        console.debug("[announcement] fetch failed:", e);
        setSrcText(t("home.serverOffline"));
      }
    };
    fetchAnnouncements();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** v13.2.1：点开公告时强制回源，不再吃 Rust 侧 30s 内存缓存（否则看到的还是旧内容） */
  const reload = async () => {
    setLoading(true);
    try {
      const response = await invoke<AnnouncementResponse>("get_announcements", { forceRefresh: true });
      setAnnouncements(response.announce_list);
      setSrcText(announcementSourceLine(response));
      return true;
    } catch (e) {
      console.debug("[announcement] force refresh failed:", e);
      setSrcText(t("home.serverOffline"));
      return false;
    } finally {
      setLoading(false);
    }
  };

  const handleOpenModal = async () => {
    setLoading(true);
    onOpen();
    try {
      const response = await invoke<AnnouncementResponse>("get_announcements", { forceRefresh: true });
      setAnnouncements(response.announce_list);
      setSrcText(announcementSourceLine(response));
      const now = new Date().toISOString();
      localStorage.setItem("lunathbox_announcement_last_read", now);
      await store.set("lunathbox_announcement_last_read", now);
      await store.save();
      setHasUnread(false);
    } catch (e) {
      console.debug("[announcement] fetch failed:", e);
      setSrcText(t("home.serverOffline"));
    } finally {
      setLoading(false);
    }
  };

  const cardContent = (
    <VStack spacing={0} align="center">
      <Text fontSize="2xs" color={labelColor}>
        {t("home.announcement")}
      </Text>
      <Box
        cursor="pointer"
        userSelect="none"
        position="relative"
      >
        <Text
          fontSize="2xl"
          fontWeight="bold"
          color={hasUnread ? countColor : labelColor}
          transition="color 0.3s"
        >
          {announcements.length}
        </Text>
        {hasUnread && (
          <Box
            position="absolute"
            top="-0.125rem"
            right="-0.5rem"
            w="0.5rem"
            h="0.5rem"
            bg="red.500"
            borderRadius="full"
          />
        )}
      </Box>
    </VStack>
  );

  const modalContent = (
    <Modal isOpen={isOpen} onClose={onClose} size="lg" isCentered scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent
        maxH="80vh"
        mx="auto"
        maxW={{ base: "calc(100vw - 1.5rem)", md: "32rem" }}
        bg={modalBg}
        borderRadius="xl"
        overflow="hidden"
      >
        <ModalHeader px={{ base: 4, sm: 6 }} py={3}>
          <HStack w="100%" justify="space-between" align="center" spacing={2}>
            <Text flex={1} minW={0} noOfLines={1} fontSize={{ base: "md", sm: "lg" }}>
              {t("home.announcementList")}
            </Text>
            {/* v13.2.1：手动刷新，强制回源，不吃 30s 内存缓存 */}
            <HStack spacing={1} align="center" flexShrink={0}>
              <IconButton
                aria-label={t("home.refreshAnnouncement")}
                title={t("home.refreshAnnouncement")}
                icon={<RefreshCw size={14} />}
                size="sm"
                boxSize="8"
                minW="8"
                borderRadius="full"
                variant="ghost"
                color={labelColor}
                _hover={{ bg: actionHoverBg }}
                transition="background-color 0.18s ease, color 0.18s ease"
                isLoading={loading}
                isDisabled={loading}
                onClick={() => void reload()}
              />
              <ModalCloseButton
                position="relative"
                top="auto"
                insetEnd="auto"
                size="sm"
                boxSize="8"
                minW="8"
                borderRadius="full"
                color={labelColor}
                _hover={{ bg: actionHoverBg }}
                aria-label={t("common.close")}
                title={t("common.close")}
              />
            </HStack>
          </HStack>
        </ModalHeader>
        {srcText && (
          <Text px={{ base: 4, sm: 6 }} mt={1} fontSize="xs" color={labelColor} opacity={0.75}>
            {srcText}
          </Text>
        )}
        <ModalBody pb={6} overflowY="auto" sx={{
          "&::-webkit-scrollbar": {
            width: "0.375rem",
          },
          "&::-webkit-scrollbar-track": {
            background: "transparent",
          },
          "&::-webkit-scrollbar-thumb": {
            background: useColorModeValue("gray.300", "gray.600"),
            borderRadius: "0.1875rem",
          },
        }}>
          {loading ? (
            <VStack py={8}>
              <Spinner size="lg" color={countColor} />
              <Text color={labelColor} fontSize="sm">{t("home.loading")}</Text>
            </VStack>
          ) : announcements.length === 0 ? (
            <VStack py={8}>
              <VStack spacing={1}>
                <Text color={labelColor}>{t("home.noAnnouncement")}</Text>
                {srcText && <Text fontSize="xs" color={labelColor} opacity={0.75}>{srcText}</Text>}
              </VStack>
            </VStack>
          ) : (
            <VStack spacing={4} align="stretch">
              {announcements.map((announcement, index) => (
                <Box key={index}>
                  <VStack align="stretch" spacing={2}>
                    <HStack justify="space-between">
                      <HStack>
                        <Text fontWeight="bold" fontSize="md" color={contentColor}>
                          {announcement.title}
                        </Text>
                        {announcement.important && (
                          <Badge colorScheme="red" fontSize="xs">
                            {t("home.important")}
                          </Badge>
                        )}
                      </HStack>
                      <Text fontSize="xs" color={dateColor}>
                        {announcement.create_time}
                      </Text>
                    </HStack>
                    <Text fontSize="sm" color={contentColor} whiteSpace="pre-wrap">
                      {/* v13.2.1：正文里的网址自动变成可点链接，点了走系统默认浏览器 */}
                      {linkifyText(announcement.content, countColor)}
                    </Text>
                  </VStack>
                  {index < announcements.length - 1 && <Divider mt={2} />}
                </Box>
              ))}
            </VStack>
          )}
        </ModalBody>
      </ModalContent>
    </Modal>
  );

  return (
    <>
      {liquidGlassEnabled ? (
        <LiquidGlassCard py={2} px={3} w="5.625rem" onClick={handleOpenModal}>
          {cardContent}
        </LiquidGlassCard>
      ) : (
        <Box
          bg={cardBg}
          borderRadius="xl"
          border="1px solid"
          borderColor={borderColor}
          py={2}
          px={3}
          w="5.625rem"
          onClick={handleOpenModal}
          cursor="pointer"
          _hover={{ borderColor: countColor, boxShadow: "sm" }}
          transition="border-color 0.2s ease, box-shadow 0.2s ease"
        >
          {cardContent}
        </Box>
      )}
      {modalContent}
    </>
  );
}
