import { useEffect, useState } from "react";
import { asset } from "@/lib/asset-path";
import {
  HStack,
  VStack,
  Button,
  Text,
  IconButton,
  Tooltip,
  Avatar,
  Box,
  Badge,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Spinner,
  useColorModeValue,
} from "@chakra-ui/react";
import { QRCodeSVG } from "qrcode.react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import {
  ExternalLink,
  LogOut,
  Crown,
  Plus,
  ChevronDown,
  Check,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import { useMusicStore, coverProxyUrl } from "@/stores/music-store";
import { useThemeColor } from "@/contexts/theme-color-context";
import type { MusicProvider } from "@/types/music";

interface ProviderOption {
  id: MusicProvider;
  name: string;
  desc: string;
  color: string;
  logo: string;
}

const PROVIDERS: ProviderOption[] = [
  {
    id: "netease",
    name: "网易云音乐",
    desc: "海量曲库 · 歌单 · 云村社区",
    color: "#C20C0C",
    logo: asset("/music-providers/wyy.webp"),
  },
  {
    id: "kugou",
    name: "酷狗音乐",
    desc: "千万曲库 · 高品质音效",
    color: "#00A0E9",
    logo: asset("/music-providers/kugou.webp"),
  },
  {
    id: "qqmusic",
    name: "QQ 音乐",
    desc: "海量曲库 · Hi-Res · 精准推荐",
    color: "#FEC135",
    logo: asset("/music-providers/qqmusic.webp"),
  },
  {
    id: "migu",
    name: "咪咕音乐",
    desc: "华语曲库 · 臻品音质",
    color: "#FF69B4",
    logo: asset("/music-providers/migu.webp"),
  },
  {
    id: "qishui",
    name: "汽水音乐",
    desc: "字节曲库 · 视频热门 BGM",
    color: "#22C55E",
    logo: asset("/music-providers/qishui.webp"),
  },
];

/** 平台 Logo 圆角图片容器（用于选择 Modal 与下拉菜单） */
function ProviderLogo({ src, size = 40, rounded = "lg" }: { src: string; size?: number; rounded?: string }) {
  return (
    <Box
      w={`${size}px`}
      h={`${size}px`}
      borderRadius={rounded}
      overflow="hidden"
      flexShrink={0}
      bg="white"
      display="flex"
      alignItems="center"
      justifyContent="center"
    >
      <img loading="lazy" src={src}
        alt=""
        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        draggable={false}
       />
    </Box>
  );
}

/** 会员徽章（各平台统一样式）：VIP 与 SVIP 同款金底，只有文字不同；非会员显示「普通用户」 */
export function VipBadge({
  isVip,
  isSvip,
  fallbackColor,
}: {
  isVip?: boolean;
  isSvip?: boolean;
  fallbackColor: string;
}) {
  if (!isSvip && !isVip) {
    return (
      <Text color={fallbackColor} fontSize="xs">
        普通用户
      </Text>
    );
  }
  return (
    <Box
      as="span"
      display="inline-flex"
      alignItems="center"
      gap={1}
      px={1.5}
      py={0.5}
      borderRadius="sm"
      fontSize="0.625rem"
      fontWeight="bold"
      bg="linear-gradient(135deg, #f6d365 0%, #fda085 50%, #f6d365 100%)"
      color="#5a3000"
    >
      <Crown size={10} strokeWidth={2.5} />
      {isSvip ? "SVIP" : "VIP"}
    </Box>
  );
}

export function MusicLoginSection() {
  const hoverBgValue = useColorModeValue("gray.100", "#252525");
  const {
    loginInfo,
    loginInfos,
    playbackSource,
    proxyPort,
    logout,
    openLoginWindow,
    switchPlaybackSource,
    qishuiQrOpen,
    qishuiQrUrl,
    qishuiQrLoading,
    qishuiQrStatus,
    openQishuiQr,
    closeQishuiQr,
  } = useMusicStore(
    useShallow((s) => ({
      loginInfo: s.loginInfo,
      loginInfos: s.loginInfos,
      playbackSource: s.playbackSource,
      proxyPort: s.proxyPort,
      logout: s.logout,
      openLoginWindow: s.openLoginWindow,
      switchPlaybackSource: s.switchPlaybackSource,
      qishuiQrOpen: s.qishuiQrOpen,
      qishuiQrUrl: s.qishuiQrUrl,
      qishuiQrLoading: s.qishuiQrLoading,
      qishuiQrStatus: s.qishuiQrStatus,
      openQishuiQr: s.openQishuiQr,
      closeQishuiQr: s.closeQishuiQr,
    }))
  );
  const { getActiveColor, getContrastTextColor } = useThemeColor();
  const { t } = useTranslation();
  const toast = useDynamicIsland("music");
  const [isSelecting, setIsSelecting] = useState(false);

  // 登录窗口打开失败时 store 会派发 lunathbox:music-login-error，
  // 这里转成 toast。原先失败只写 console，用户点了「登录」后没有任何反馈。
  useEffect(() => {
    const onLoginError = (ev: Event) => {
      const detail = (ev as CustomEvent<{ provider?: string; message?: string }>).detail;
      toast({
        title: t("music.loginWindowFailed"),
        description:
          (detail?.message || "") +
          (detail?.provider ? ` (${detail.provider})` : ""),
        status: "error",
        duration: 5000,
        isClosable: true,
      });
    };
    window.addEventListener("lunathbox:music-login-error", onLoginError);
    return () => window.removeEventListener("lunathbox:music-login-error", onLoginError);
  }, [toast, t]);

  const activeColor = getActiveColor();
  const contrastText = getContrastTextColor();

  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#ffffff");
  const modalBg = useColorModeValue("white", "#1a1a1a");
  const modalBorder = useColorModeValue("gray.200", "#333333");
  const menuBg = useColorModeValue("white", "#1a1a1a");
  const menuBorder = useColorModeValue("gray.200", "#333333");
  const menuHoverBg = useColorModeValue("gray.50", "#252525");

  // 已登录的平台数量
  const loggedInProviders = PROVIDERS.filter((p) => loginInfos[p.id]?.logged_in);
  const hasMultipleLoggedIn = loggedInProviders.length > 1;

  const handleProviderClick = (p: ProviderOption) => {
    setIsSelecting(false);
    if (loginInfos[p.id]?.logged_in) {
      switchPlaybackSource(p.id);
    } else {
      openLoginWindow(p.id);
    }
  };

  // 平台选择 Modal (已登录/未登录共用)
  const platformModal = (
    <Modal isOpen={isSelecting} onClose={() => setIsSelecting(false)} isCentered>
      <ModalOverlay />
      <ModalContent bg={modalBg} border="1px solid" borderColor={modalBorder} maxW="min(25rem, 100%)" mx={4}>
        <ModalHeader fontSize="md" pb={2}>
          选择登录平台
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody pb={5}>
          <VStack spacing={3} align="stretch">
            {PROVIDERS.map((p) => {
              const loggedIn = loginInfos[p.id]?.logged_in;
              return (
                <Button
                  key={p.id}
                  variant="outline"
                  h="auto"
                  justifyContent="flex-start"
                  px={4}
                  py={3}
                  borderColor={modalBorder}
                  onClick={() => handleProviderClick(p)}
                >
                  <HStack spacing={3} w="100%">
                    <ProviderLogo src={p.logo} size={40} />
                    <VStack spacing={0} align="start" flex={1}>
                      <HStack spacing={1.5}>
                        <Text fontSize="sm" fontWeight="semibold" color={textColor}>
                          {p.name}
                        </Text>
                      </HStack>
                      <Text fontSize="xs" color={subTextColor}>
                        {p.desc}
                      </Text>
                    </VStack>
                    <Badge variant="subtle" colorScheme={loggedIn ? "green" : "gray"} fontSize="0.625rem">
                      {loggedIn ? "已登录" : "未登录"}
                    </Badge>
                  </HStack>
                </Button>
              );
            })}
          </VStack>
        </ModalBody>
      </ModalContent>
    </Modal>
  );

  // 汽水音乐扫码弹窗（官方 Passport Web 扫码，需汽水音乐 / 抖音 App 扫码确认）
  const qishuiQrModal = (
    <Modal isOpen={qishuiQrOpen} onClose={() => closeQishuiQr()} isCentered>
      <ModalOverlay />
      <ModalContent bg={modalBg} border="1px solid" borderColor={modalBorder} maxW="min(22.5rem, 100%)" mx={4}>
        <ModalHeader fontSize="md" pb={2}>
          汽水音乐扫码登录
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody pb={5}>
          <VStack spacing={3}>
            <Text fontSize="xs" color={subTextColor}>
              请用 <b>汽水音乐 App</b> 扫码并确认登录
            </Text>
            <Box
              p={3}
              borderRadius="lg"
              bg="white"
              border="1px solid"
              borderColor={modalBorder}
              w="100%"
              display="flex"
              alignItems="center"
              justifyContent="center"
            >
              {qishuiQrLoading ? (
                <Spinner color={activeColor} />
              ) : qishuiQrUrl ? (
                <QRCodeSVG value={qishuiQrUrl} size={220} />
              ) : (
                <Text color={subTextColor} fontSize="sm">二维码加载中...</Text>
              )}
            </Box>
            <Text fontSize="sm" color={qishuiQrStatus.includes("成功") ? "green.400" : subTextColor}>
              {qishuiQrStatus || "正在获取二维码..."}
            </Text>
            {qishuiQrOpen && !qishuiQrLoading && (
              <Button size="sm" variant="ghost" color={activeColor} onClick={() => openQishuiQr()}>
                重新获取二维码
              </Button>
            )}
          </VStack>
        </ModalBody>
      </ModalContent>
    </Modal>
  );

  // 未登录状态：点击登录后弹出平台选择
  if (!loginInfo?.logged_in) {
    return (
      <>
        <Button
          size="sm"
          leftIcon={<ExternalLink size={14} />}
          onClick={() => setIsSelecting(true)}
          sx={{
            bg: activeColor,
            color: contrastText,
            _hover: { bg: activeColor, filter: "brightness(0.9)" },
            _active: { bg: activeColor, filter: "brightness(0.8)" },
          }}
        >
          登录
        </Button>
        {platformModal}
        {qishuiQrModal}
      </>
    );
  }

  // 已登录状态
  return (
    <>
      <HStack spacing={2} justify="space-between">
        <HStack spacing={2}>
          {/* 平台切换 Menu */}
          {hasMultipleLoggedIn ? (
            <Menu placement="bottom-start">
              <MenuButton
                as={Box}
                cursor="pointer"
                borderRadius="md"
                _hover={{ bg: hoverBgValue }}
                p={1}
              >
                <HStack spacing={2}>
                  <Avatar size="sm" src={coverProxyUrl(loginInfo.avatar, proxyPort)} />
                  <VStack spacing={0} align="start" maxW="min(7.5rem, 100%)">
                    <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1}>
                      {loginInfo.nickname}
                    </Text>
                    <HStack spacing={1}>
                      <VipBadge
                        isVip={loginInfo.is_vip}
                        isSvip={loginInfo.is_svip}
                        fallbackColor={subTextColor}
                      />
                    </HStack>
                  </VStack>
                  <ChevronDown size={14} color={subTextColor} />
                </HStack>
              </MenuButton>
              <MenuList bg={menuBg} border="1px solid" borderColor={menuBorder} minW="min(12.5rem, 100%)">
                {loggedInProviders.map((p) => {
                  const info = loginInfos[p.id]!;
                  return (
                    <MenuItem
                      key={p.id}
                      bg={menuBg}
                      _hover={{ bg: menuHoverBg }}
                      onClick={() => switchPlaybackSource(p.id)}
                    >
                      <HStack spacing={3} w="100%">
                        <Avatar size="xs" src={coverProxyUrl(info.avatar, proxyPort)} />
                        <VStack spacing={0} align="start" flex={1}>
                          <Text fontSize="sm" color={textColor} noOfLines={1}>
                            {info.nickname}
                          </Text>
                          <Text fontSize="xs" color={p.color}>
                            {p.name}
                          </Text>
                        </VStack>
                        {playbackSource === p.id && (
                          <Check size={16} color={p.color} />
                        )}
                      </HStack>
                    </MenuItem>
                  );
                })}
                {/* 分隔线 + 添加平台 */}
                {PROVIDERS.filter((p) => !loginInfos[p.id]?.logged_in).length > 0 && (
                  <Box my={1} borderTop="1px solid" borderColor={menuBorder} />
                )}
                {PROVIDERS.filter((p) => !loginInfos[p.id]?.logged_in).map((p) => (
                  <MenuItem
                    key={p.id}
                    bg={menuBg}
                    _hover={{ bg: menuHoverBg }}
                    onClick={() => handleProviderClick(p)}
                  >
                    <HStack spacing={3} w="100%">
                      <ProviderLogo src={p.logo} size={28} rounded="full" />
                      <Text fontSize="sm" color={textColor} flex={1}>
                        {`添加${p.name}`}
                      </Text>
                      <Plus size={14} color={subTextColor} />
                    </HStack>
                  </MenuItem>
                ))}
              </MenuList>
            </Menu>
          ) : (
            <HStack spacing={2}>
              <Avatar size="sm" src={coverProxyUrl(loginInfo.avatar, proxyPort)} />
              <VStack spacing={0} align="start" maxW="min(7.5rem, 100%)">
                <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1}>
                  {loginInfo.nickname}
                </Text>
                <VipBadge
                  isVip={loginInfo.is_vip}
                  isSvip={loginInfo.is_svip}
                  fallbackColor={subTextColor}
                />
              </VStack>
            </HStack>
          )}

          {/* 添加平台按钮（存在未登录平台时显示） */}
          {!hasMultipleLoggedIn &&
            PROVIDERS.some((p) => !loginInfos[p.id]?.logged_in) && (
              <Tooltip label="添加其他平台账号">
                <IconButton
                  aria-label="Add platform"
                  icon={<Plus size={16} />}
                  size="sm"
                  variant="ghost"
                  onClick={() => setIsSelecting(true)}
                />
              </Tooltip>
            )}
        </HStack>

        <Tooltip label="退出登录">
          <IconButton
            aria-label="Logout"
            icon={<LogOut size={16} />}
            size="sm"
            variant="ghost"
            onClick={() => logout()}
          />
        </Tooltip>
      </HStack>
      {platformModal}
      {qishuiQrModal}
    </>
  );
}
