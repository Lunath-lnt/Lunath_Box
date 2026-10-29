// 自 SettingsPage.tsx 拆出：关于设置分组（含站点图标兜底组件 FaviconIcon）
import { Box, Flex, HStack, Text, VStack, useColorModeValue, useDisclosure, Tooltip } from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { LuInfo, LuCheck, LuDownload, LuRefreshCw, LuBug } from "react-icons/lu";
import { RiBilibiliFill, RiTiktokFill } from "react-icons/ri";
import { useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useThemeColor } from "@/contexts/theme-color-context";
import { IS_STORE_BUILD } from "@/lib/build-flags";
import { APP_VERSION } from "@/lib/app-version";
import { fetchChangelogForVersion, resolveGroups, fallbackBody, type ChangelogEntry } from "@/lib/changelog";
import { ChangelogGroups } from "@/components/changelog-groups";
import { fetchSponsorQr, type SponsorQr } from "@/lib/sponsors";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { LiquidGlassButton } from "@/components/special/liquid-glass-button";
import { useQQGroups } from "@/hooks/use-qq-groups";
import { QqGroupIcon } from "@/components/ui/qq-group-icon";
import { QqGroupModal } from "@/components/ui/qq-group-modal";
import { invoke } from "@tauri-apps/api/core";
import { useUpdate } from "@/contexts/update-context";

function FaviconIcon({ src, name, size = 22 }: { src: string; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Text fontSize="sm" fontWeight="bold">{name.charAt(0)}</Text>;
  return <img src={src} alt={name} style={{ width: size, height: size, objectFit: "contain" }} onError={() => setFailed(true)} />;
}

function AboutSettings() {
  const { t } = useTranslation();
  const toast = useDynamicIsland("settings");
  const { getActiveColor } = useThemeColor();
  const titleColor = useColorModeValue("gray.800", "#ffffff");
  const labelColor = useColorModeValue("gray.700", "#ffffff");
  const subLabelColor = useColorModeValue("gray.500", "#ffffff");
  const graphicLogoSrc = useColorModeValue("/logo/LunathBoxB.png", "/logo/LunathBoxW.png");
  const changelogScrollColor = getActiveColor();
  // 卡片图标底色（浅色/深色适配）
  const iconBg = useColorModeValue("#f1f2f4", "#262626");
  const hairlineColor = useColorModeValue("gray.100", "#262626");
  const qrBorderColor = useColorModeValue("gray.200", "#333333");

  const currentVersion = APP_VERSION;
  const [currentRelease, setCurrentRelease] = useState<ChangelogEntry | null>(null);
  const [isLoadingChangelog, setIsLoadingChangelog] = useState(true);
  // 收款码：与赞助页/更新弹窗同一份 sponsors.json，服务器缺配时回退内置 public/sponsor
  const [sponsors, setSponsors] = useState<SponsorQr | null>(null);
  // 结构化分组优先；条目只有正文时按网页那套三段式拆开，避免整篇糊在卡片里
  const changelogGroups = resolveGroups(currentRelease);

  // QQ 群弹窗：卡片点击弹出完整群列表（与主页一致）
  const { isOpen: isQqModalOpen, onOpen: onQqModalOpen, onClose: onQqModalClose } = useDisclosure();
  // 官方 QQ 群（卡片副标题展示第一个群，弹窗内部自行拉取全量）
  const { groups: qqGroups } = useQQGroups();

  // LOGO 连续点击 5 次跳转原神官网的彩蛋
  // 用 useRef 同步计数，避免 React 异步 setState 在快速连点 5 次内计数不生效的问题
  const logoClickCountRef = useRef(0);
  const logoClickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleLogoClicks = () => {
    logoClickCountRef.current += 1;
    const remaining = 5 - logoClickCountRef.current;
    console.log("[AboutSettings] logo click count:", logoClickCountRef.current);
    toast({
      title: `彩蛋触发中 ${logoClickCountRef.current}/5`,
      description: `还差 ${remaining} 次`,
      status: "info",
      duration: 800,
      isClosable: false,
    });
    if (logoClickTimer.current) {
      clearTimeout(logoClickTimer.current);
    }
    logoClickTimer.current = setTimeout(() => {
      logoClickCountRef.current = 0;
    }, 2000);
    if (logoClickCountRef.current >= 5) {
      logoClickCountRef.current = 0;
      if (logoClickTimer.current) {
        clearTimeout(logoClickTimer.current);
      }
      console.log("[AboutSettings] logo clicked 5 times, opening browser...");
      handleOpenLink("https://ys.mihoyo.com/main/?from_fab=1");
    }
  };

  const {
    hasUpdate,
    isChecking,
    isDownloading,
    downloadProgress,
    isDownloadComplete,
    handleCheckUpdate,
    openModal,
  } = useUpdate();

  useEffect(() => {
    let cancelled = false;
    const fetchCurrentRelease = async () => {
      try {
        setIsLoadingChangelog(true);
        // 与官网更新日志页同源：/config/changelog.json 的 groups 结构
        const entry = await fetchChangelogForVersion(currentVersion);
        if (!cancelled) setCurrentRelease(entry);
      } catch (error) {
        console.error("Failed to fetch current release:", error);
      } finally {
        if (!cancelled) setIsLoadingChangelog(false);
      }
    };

    fetchCurrentRelease();
    fetchSponsorQr().then((qr) => {
      if (!cancelled) setSponsors(qr);
    });
    return () => {
      cancelled = true;
    };
  }, [currentVersion]);

  const handleOpenLink = async (url: string) => {
    console.log("[AboutSettings] handleOpenLink:", url);
    // 第一层：Rust 端 ShellExecuteW 系统浏览器打开（最可靠）
    try {
      await invoke("open_system_browser", { url });
      console.log("[AboutSettings] open_system_browser ok");
      return;
    } catch (error) {
      console.error("[AboutSettings] open_system_browser failed:", error);
    }
    // 第二层：plugin-opener 打开
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(url);
      console.log("[AboutSettings] openUrl ok");
      return;
    } catch (error) {
      console.error("[AboutSettings] openUrl failed:", error);
    }
    // 第三层：window.open 兜底
    try {
      window.open(url, "_blank");
    } catch (fallbackError) {
      console.error("[AboutSettings] window.open failed:", fallbackError);
    }
  };

  // 版本卡片点击：有更新时打开更新弹窗，无更新时重新检查；下载中/待安装交给卡片底部按钮
  const handleVersionClick = () => {
    if (isDownloading || isDownloadComplete) return;
    if (hasUpdate) openModal();
    else handleCheckUpdate();
  };

  return (
    <Box>
      <Text fontSize="lg" fontWeight="bold" mb={6} color={titleColor}>
        {t("settings.aboutSettings.title")}
      </Text>

      {/* Logo（点击 5 次触发彩蛋） */}
      <LiquidGlassCard p={5} boxShadow="sm" mb={4}>
        <VStack spacing={2}>
          <HStack
            spacing={4}
            justify="center"
            align="center"
            cursor="pointer"
            userSelect="none"
            onClick={handleLogoClicks}
            _hover={{ opacity: 0.8 }}
          >
            <img
              src={graphicLogoSrc}
              alt="Lunath Box"
              style={{ height: "72px", width: "auto", objectFit: "contain", pointerEvents: "none" }}
            />
            <Text
              fontSize="3xl"
              fontWeight="extrabold"
              color={titleColor}
              letterSpacing="-0.02em"
              pointerEvents="none"
            >
              Lunath Box
            </Text>
          </HStack>
          <Text fontSize="xs" color={subLabelColor} pointerEvents="none">
            基于木流老师的 NexBox 二次开发 · 原项目 GPL-3.0 ·{" "}
            <Box
              as="span"
              color={getActiveColor()}
              cursor="pointer"
              onClick={() => handleOpenLink("https://github.com/MuLiuSaMa/NexBox")}
            >
              github.com/MuLiuSaMa/NexBox
            </Box>
          </Text>
        </VStack>
      </LiquidGlassCard>

      {/* 第一行：开源仓库 + 版本号（含更新状态） + 问题反馈 */}
      <HStack spacing={4} align="stretch" flexWrap="wrap" mb={4}>
        {/* 开源仓库：仅 GitCode */}
        <LiquidGlassCard className="no-bounce" role="group" p={5} flex="1" minW="200px">
          <HStack spacing={4}>
            <Box
              w="42px"
              h="42px"
              borderRadius="lg"
              bg={iconBg}
              display="flex"
              alignItems="center"
              justifyContent="center"
              flexShrink={0}
            >
              <FaviconIcon src="/logo/gitcode.ico" name="GitCode" />
            </Box>
            <VStack spacing={1} align="start" flex={1}>
              <Text fontSize="md" fontWeight="bold" color={labelColor} noOfLines={1}>
                {t("settings.aboutSettings.repo")}
              </Text>
              <Text fontSize="sm" color={subLabelColor} noOfLines={1}>
                {t("settings.aboutSettings.repoSubtitle")}
              </Text>
            </VStack>
            <Flex align="center" gap={2}>
              <Tooltip label="GitCode">
                <Box
                  w="30px"
                  h="30px"
                  borderRadius="md"
                  display="flex"
                  alignItems="center"
                  justifyContent="center"
                  cursor="pointer"
                  transition="all 0.2s"
                  _hover={{ bg: "rgba(128, 128, 128, 0.18)", transform: "scale(1.1)" }}
                  onClick={() => handleOpenLink("https://gitcode.com/Lunath/Lunath_Box")}
                >
                  <FaviconIcon src="/logo/gitcode.ico" name="GitCode" />
                </Box>
              </Tooltip>
            </Flex>
          </HStack>
        </LiquidGlassCard>

        {/* 版本号：主标题为版本号，副标题展示更新状态（商店版由微软商店推送更新，不提供检查更新/下载安装） */}
        <LiquidGlassCard
          className="no-bounce"
          role="group"
          p={5}
          flex="1"
          minW="200px"
          cursor={IS_STORE_BUILD || isDownloading || isDownloadComplete ? "default" : "pointer"}
          onClick={IS_STORE_BUILD ? undefined : handleVersionClick}
          tabIndex={0}
          transition="border-color 0.2s"
          _hover={IS_STORE_BUILD ? undefined : { borderColor: getActiveColor() }}
          _focusVisible={{
            boxShadow: `0 0 0 2px ${getActiveColor()}`,
            outline: "none",
          }}
        >
          <HStack spacing={4}>
            <Box
              w="42px"
              h="42px"
              borderRadius="lg"
              bg={iconBg}
              display="flex"
              alignItems="center"
              justifyContent="center"
              flexShrink={0}
            >
              {IS_STORE_BUILD ? (
                <LuInfo size={22} color={useColorModeValue("#1a202c", "#ffffff")} />
              ) : isChecking ? (
                <LuRefreshCw className="animate-spin" size={22} color={useColorModeValue("#1a202c", "#ffffff")} />
              ) : hasUpdate ? (
                <LuDownload size={22} color={useColorModeValue("#1a202c", "#ffffff")} />
              ) : (
                <LuCheck size={22} color={useColorModeValue("#1a202c", "#ffffff")} />
              )}
            </Box>
            <VStack spacing={1} align="start" flex={1}>
              <Text fontSize="md" fontWeight="bold" color={labelColor} noOfLines={1}>
                v{currentVersion}
              </Text>
              <Text fontSize="sm" color={subLabelColor} noOfLines={1}>
                {IS_STORE_BUILD
                  ? t("settings.aboutSettings.storeVersion")
                  : isChecking
                    ? `${t("settings.aboutSettings.check")}...`
                    : hasUpdate
                      ? t("settings.aboutSettings.newVersion")
                      : t("settings.aboutSettings.noUpdate")}
              </Text>
            </VStack>
            {!IS_STORE_BUILD && (
              <Box color={useColorModeValue("gray.400", "#6b7280")} _groupHover={{ color: getActiveColor() }}>
                <Text fontSize="xl" lineHeight="1">›</Text>
              </Box>
            )}
          </HStack>
          {!IS_STORE_BUILD &&
          ((isDownloading && !isDownloadComplete) || isDownloadComplete) ? (
            <Box mt={3}>
              {isDownloading && !isDownloadComplete ? (
                <LiquidGlassButton
                  size="xs"
                  variant="solid"
                  borderRadius="lg"
                  colorScheme="teal"
                  fontVariantNumeric="tabular-nums"
                  w="full"
                  onClick={(e) => {
                    e.stopPropagation();
                    openModal();
                  }}
                  leftIcon={<LuDownload size={12} />}
                >
                  {t("settings.aboutSettings.downloadingWithProgress", {
                    progress: Math.round(downloadProgress),
                  })}
                </LiquidGlassButton>
              ) : (
                <LiquidGlassButton
                  size="xs"
                  variant="solid"
                  borderRadius="lg"
                  colorScheme="green"
                  w="full"
                  onClick={(e) => {
                    e.stopPropagation();
                    openModal();
                  }}
                  leftIcon={<LuRefreshCw size={12} />}
                >
                  {t("settings.aboutSettings.pendingInstall")}
                </LiquidGlassButton>
              )}
            </Box>
          ) : null}
        </LiquidGlassCard>

        {/* 问题反馈 */}
        <LiquidGlassCard
          className="no-bounce"
          role="group"
          p={5}
          flex="1"
          minW="200px"
          cursor="pointer"
          onClick={onQqModalOpen}
          tabIndex={0}
          transition="border-color 0.2s"
          _hover={{ borderColor: getActiveColor() }}
          _focusVisible={{
            boxShadow: `0 0 0 2px ${getActiveColor()}`,
            outline: "none",
          }}
        >
          <HStack spacing={4}>
            <Box
              w="42px"
              h="42px"
              borderRadius="lg"
              bg={iconBg}
              display="flex"
              alignItems="center"
              justifyContent="center"
              flexShrink={0}
            >
              <LuBug size={20} color={useColorModeValue("#1a202c", "#ffffff")} />
            </Box>
            <VStack spacing={1} align="start" flex={1}>
              <Text fontSize="md" fontWeight="bold" color={labelColor} noOfLines={1}>
                {t("settings.aboutSettings.feedbackTitle")}
              </Text>
              <Text fontSize="sm" color={subLabelColor} noOfLines={1}>
                点击打开 QQ 群反馈
              </Text>
            </VStack>
            <Box color={useColorModeValue("gray.400", "#6b7280")} _groupHover={{ color: getActiveColor() }}>
              <Text fontSize="xl" lineHeight="1">›</Text>
            </Box>
          </HStack>
        </LiquidGlassCard>
      </HStack>

      {/* 第二行：作者（Lunath）+ 官方QQ群 */}
      <HStack spacing={4} align="stretch" flexWrap="wrap" mb={4}>
        {/* 作者 Lunath */}
        <LiquidGlassCard className="no-bounce" role="group" p={5} flex="1" minW="200px">
          <HStack spacing={4}>
            <Box
              w="42px"
              h="42px"
              borderRadius="lg"
              overflow="hidden"
              display="flex"
              alignItems="center"
              justifyContent="center"
              flexShrink={0}
            >
              <img
                src="/logo/author.jpg"
                alt="Lunath"
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            </Box>
            <VStack spacing={1} align="start" flex={1}>
              <Text fontSize="md" fontWeight="bold" color={labelColor}>
                Lunath
              </Text>
              <Text fontSize="sm" color={subLabelColor}>
                {t("settings.aboutSettings.author")}
              </Text>
            </VStack>
            <Flex align="center" gap={2}>
              <Tooltip label="木流老师 · 小黑盒">
                <Box
                  w="30px"
                  h="30px"
                  borderRadius="md"
                  display="flex"
                  alignItems="center"
                  justifyContent="center"
                  cursor="pointer"
                  transition="all 0.2s"
                  _hover={{ bg: "rgba(128, 128, 128, 0.18)", transform: "scale(1.1)" }}
                  onClick={() => handleOpenLink("https://xiaoheihe.cn/app/user/profile/56380800")}
                >
                  <img
                    src="/icons/xiaoheihe.webp"
                    alt="小黑盒"
                    style={{ width: "22px", height: "22px", objectFit: "contain" }}
                  />
                </Box>
              </Tooltip>
              <Tooltip label="木流老师 · Bilibili">
                <Box
                  w="30px"
                  h="30px"
                  borderRadius="md"
                  display="flex"
                  alignItems="center"
                  justifyContent="center"
                  color="#00A1D6"
                  cursor="pointer"
                  transition="all 0.2s"
                  _hover={{ bg: "rgba(0, 161, 214, 0.1)", transform: "scale(1.1)" }}
                  onClick={() => handleOpenLink("https://space.bilibili.com/1614951812")}
                >
                  <RiBilibiliFill size={20} />
                </Box>
              </Tooltip>
              <Tooltip label="木流老师 · 抖音">
                <Box
                  w="30px"
                  h="30px"
                  borderRadius="md"
                  display="flex"
                  alignItems="center"
                  justifyContent="center"
                  color="#000000"
                  cursor="pointer"
                  transition="all 0.2s"
                  _hover={{ bg: "rgba(0, 0, 0, 0.1)", transform: "scale(1.1)" }}
                  onClick={() => handleOpenLink("https://www.douyin.com/user/MS4wLjABAAAAytD1zP6zVeXgPQuG-PWHq4AhsZz9zNXPcJap2JVaoG88Ani9tmBj0FtH7DLrQWsH")}
                >
                  <RiTiktokFill size={18} />
                </Box>
              </Tooltip>
            </Flex>
          </HStack>
        </LiquidGlassCard>

        {/* 官方QQ群：点击打开完整群列表弹窗（与主页一致） */}
        <LiquidGlassCard
          className="no-bounce"
          role="group"
          p={5}
          flex="1"
          minW="200px"
          cursor="pointer"
          onClick={onQqModalOpen}
          tabIndex={0}
          transition="border-color 0.2s"
          _hover={{ borderColor: getActiveColor() }}
          _focusVisible={{
            boxShadow: `0 0 0 2px ${getActiveColor()}`,
            outline: "none",
          }}
        >
          <HStack spacing={4}>
            <Box
              w="42px"
              h="42px"
              borderRadius="lg"
              bg={iconBg}
              display="flex"
              alignItems="center"
              justifyContent="center"
              flexShrink={0}
              overflow="hidden"
            >
              <QqGroupIcon url={qqGroups[0]?.icon} size={42} />
            </Box>
            <VStack spacing={1} align="start" flex={1}>
              <Text fontSize="md" fontWeight="bold" color={labelColor} noOfLines={1}>
                {t("settings.aboutSettings.qqGroup")}
              </Text>
              <Text fontSize="sm" color={subLabelColor} noOfLines={1}>
                {t("settings.aboutSettings.qqGroupSubtitle")}
              </Text>
            </VStack>
            <Box color={useColorModeValue("gray.400", "#6b7280")} _groupHover={{ color: getActiveColor() }}>
              <Text fontSize="xl" lineHeight="1">›</Text>
            </Box>
          </HStack>
        </LiquidGlassCard>
      </HStack>

      <QqGroupModal isOpen={isQqModalOpen} onClose={onQqModalClose} />

      <LiquidGlassCard p={6} boxShadow="sm" mb={6}>
        <Text fontSize="lg" fontWeight="bold" mb={4} color={titleColor}>
          {t("settings.aboutSettings.changelogTitle")}
        </Text>
        {isLoadingChangelog ? (
          <Box p={4} textAlign="center">
            <Text color={subLabelColor}>{t("settings.aboutSettings.loadingChangelog")}</Text>
          </Box>
        ) : changelogGroups.length || fallbackBody(currentRelease) ? (
          <ChangelogGroups
            groups={changelogGroups}
            body={fallbackBody(currentRelease)}
            maxH="360px"
            accentColor={changelogScrollColor}
          />
        ) : (
          <Box p={4} textAlign="center">
            <Text color={subLabelColor}>{t("settings.aboutSettings.noChangelog")}</Text>
          </Box>
        )}

        {/* 收款码：与赞助页、更新弹窗读同一份 sponsors.json，服务器缺配时用内置裁剪图兜底 */}
        {sponsors && (
          <Box mt={6} pt={5} borderTop="1px solid" borderColor={hairlineColor}>
            <Text fontSize="sm" color={subLabelColor} mb={3}>
              {t("settings.aboutSettings.sponsorHint")}
            </Text>
            <HStack spacing={4} align="start">
              <VStack spacing={2}>
                <Box
                  w="132px"
                  h="132px"
                  borderRadius="lg"
                  overflow="hidden"
                  border="1px solid"
                  borderColor={qrBorderColor}
                  bg="white"
                >
                  <img
                    src={sponsors.wechat}
                    alt={t("settings.sponsorSettings.wechat")}
                    style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
                  />
                </Box>
                <Text fontSize="xs" color={labelColor}>
                  {t("settings.sponsorSettings.wechat")}
                </Text>
              </VStack>
              <VStack spacing={2}>
                <Box
                  w="132px"
                  h="132px"
                  borderRadius="lg"
                  overflow="hidden"
                  border="1px solid"
                  borderColor={qrBorderColor}
                  bg="white"
                >
                  <img
                    src={sponsors.alipay}
                    alt={t("settings.sponsorSettings.alipay")}
                    style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
                  />
                </Box>
                <Text fontSize="xs" color={labelColor}>
                  {t("settings.sponsorSettings.alipay")}
                </Text>
              </VStack>
              <Box flex={1} />
            </HStack>
          </Box>
        )}
      </LiquidGlassCard>

    </Box>
  );
}

export default AboutSettings;
