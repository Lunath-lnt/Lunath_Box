// 自 MusicPageView.tsx 拆出：歌单行组件（我的歌单 / 推荐歌单共用，原 MusicPage 的 renderPlaylistRow 原样搬移）
import { Box, HStack, IconButton, Image as ChakraImage, Text, Tooltip, VStack } from "@chakra-ui/react";
import { Heart } from "lucide-react";
import { coverProxyUrl } from "@/stores/music-store";
import type { Playlist } from "@/types/music";
import { useTranslation } from "react-i18next";

export interface PlaylistRowProps {
  /** 歌单数据 */
  pl: Playlist;
  /** 前缀，仅用于根节点 key（我的歌单一处为空，推荐歌单为 "rec-"） */
  prefix?: string;
  /** 是否为当前打开的曲目来源歌单（决定高亮背景） */
  isActive: boolean;
  /** 是否已登录（未登录隐藏收藏按钮） */
  isLoggedIn: boolean;
  /** 是否用户自建歌单（自建不显示收藏按钮） */
  isOwn: boolean;
  proxyPort: number;
  activeColor: string;
  hoverBg: string;
  itemHoverBg: string;
  itemActiveBg: string;
  textColor: string;
  subTextColor: string;
  liquidGlassEnabled: boolean;
  /** 点击整行进入歌单 */
  onPick: (pl: Playlist) => void;
  /** 点击收藏/取消收藏 */
  onToggleSubscribe: (pl: Playlist) => void;
}

export function PlaylistRow({
  pl,
  prefix,
  isActive,
  isLoggedIn,
  isOwn,
  proxyPort,
  activeColor,
  hoverBg,
  itemHoverBg,
  itemActiveBg,
  textColor,
  subTextColor,
  liquidGlassEnabled,
  onPick,
  onToggleSubscribe,
}: PlaylistRowProps) {
  const { t } = useTranslation();
  return (
    <HStack
      key={`${prefix || ""}${pl.id}`}
      spacing={3}
      p={2}
      borderRadius="lg"
      cursor="pointer"
      _hover={{ bg: liquidGlassEnabled ? hoverBg : itemHoverBg }}
      onClick={() => onPick(pl)}
      transition="background 0.15s"
      bg={isActive ? itemActiveBg : "transparent"}
    >
      <ChakraImage
        src={coverProxyUrl(pl.cover, proxyPort)}
        alt=""
        w="2.75rem"
        h="2.75rem"
        borderRadius="md"
        objectFit="cover"
        fallback={<Box w="2.75rem" h="2.75rem" borderRadius="md" bg="gray.700" />}
      />
      <VStack spacing={0} align="start" flex={1} minW={0}>
        <HStack spacing={1.5} maxW="100%">
          <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1}>
            {pl.name}
          </Text>
          {/* 汽水把自建与收藏合并在同一列表里，靠标记区分（网易云用红心按钮表达） */}
          {pl.subscribed && pl.provider === "qishui" && (
            <Box
              flexShrink={0}
              px={1.5}
              py={0.5}
              borderRadius="full"
              fontSize="2xs"
              lineHeight="1.4"
              bg={`${activeColor}26`}
              color={activeColor}
            >
              {t("music.playlist.favorited")}
            </Box>
          )}
        </HStack>
        <Text color={subTextColor} fontSize="xs">
          {[pl.track_count > 0 ? t("music.count.tracks", { n: pl.track_count }) : "", pl.creator ? `· ${pl.creator}` : ""].filter(Boolean).join(" ")}
        </Text>
      </VStack>
      {isLoggedIn && pl.provider === "netease" && !isOwn && (
        <Tooltip label={pl.subscribed ? t("music.playlist.unfavorite") : t("music.playlist.favoritePlaylist")}>
          <IconButton
            aria-label={pl.subscribed ? t("music.playlist.unfavorite") : t("music.playlist.favoritePlaylist")}
            icon={<Heart size={16} fill={pl.subscribed ? "#e53e3e" : "none"} />}
            size="sm"
            variant="ghost"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSubscribe(pl);
            }}
            sx={{
              color: pl.subscribed ? "#e53e3e" : subTextColor,
              _hover: { bg: hoverBg },
              flexShrink: 0,
            }}
          />
        </Tooltip>
      )}
    </HStack>
  );
}