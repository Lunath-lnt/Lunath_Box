// 自 MusicPageView.tsx 拆出：歌手详情内的专辑行与 MV 行（原 renderAlbumItem / renderMvItem 原样搬移）
import { Box, HStack, Image as ChakraImage, Text, VStack } from "@chakra-ui/react";
import { ChevronRight, Film, Music as MusicIcon } from "lucide-react";
import { coverProxyUrl } from "@/stores/music-store";
import type { Album, Mv } from "@/types/music";
import { PlayBtn } from "./PlayerIcons";
import { formatTime } from "./PlayerBar";
import { useTranslation } from "react-i18next";

interface RowColors {
  itemHoverBg: string;
  textColor: string;
  subTextColor: string;
  proxyPort: number;
}

export interface ArtistAlbumRowProps extends RowColors {
  album: Album;
  /** 点击专辑：展开专辑曲目并加载详情 */
  onOpen: (album: Album) => void;
}

export function ArtistAlbumRow({ album, onOpen, itemHoverBg, textColor, subTextColor, proxyPort }: ArtistAlbumRowProps) {
  const { t } = useTranslation();
  return (
    <HStack
      spacing={3}
      p={3}
      borderRadius="lg"
      cursor="pointer"
      _hover={{ bg: itemHoverBg }}
      onClick={() => onOpen(album)}
      transition="background 0.15s"
    >
      <ChakraImage
        src={coverProxyUrl(album.cover, proxyPort)}
        alt=""
        w="3.25rem"
        h="3.25rem"
        borderRadius="md"
        objectFit="cover"
        fallback={<Box w="3.25rem" h="3.25rem" borderRadius="md" bg="gray.700" display="flex" alignItems="center" justifyContent="center"><MusicIcon size={20} color={subTextColor} /></Box>}
      />
      <VStack spacing={0} align="start" flex={1} minW={0}>
        <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1}>
          {album.name}
        </Text>
        <Text color={subTextColor} fontSize="xs">
          {album.publish_time ? new Date(album.publish_time).getFullYear() : ""} · {t("music.count.tracks", { n: album.song_count })}
        </Text>
      </VStack>
      <ChevronRight size={16} color={subTextColor} />
    </HStack>
  );
}

export interface ArtistMvRowProps extends RowColors {
  mv: Mv;
  /** 点击 MV：起播 */
  onPlay: (mv: Mv) => void;
}

export function ArtistMvRow({ mv, onPlay, itemHoverBg, textColor, subTextColor, proxyPort }: ArtistMvRowProps) {
  const { t } = useTranslation();
  return (
    <HStack
      spacing={3}
      p={3}
      borderRadius="lg"
      cursor="pointer"
      _hover={{ bg: itemHoverBg }}
      onClick={() => onPlay(mv)}
      transition="background 0.15s"
    >
      <Box position="relative" w="5rem" h="3rem" borderRadius="md" overflow="hidden" flexShrink={0}>
        <ChakraImage
          src={coverProxyUrl(mv.cover, proxyPort)}
          alt=""
          w="5rem"
          h="3rem"
          objectFit="cover"
          fallback={<Box w="5rem" h="3rem" bg="gray.700" display="flex" alignItems="center" justifyContent="center"><Film size={18} color={subTextColor} /></Box>}
        />
        <Box position="absolute" inset={0} display="flex" alignItems="center" justifyContent="center" bg="rgba(0,0,0,0.3)">
          <Box color="white"><PlayBtn size={18} /></Box>
        </Box>
      </Box>
      <VStack spacing={0} align="start" flex={1} minW={0}>
        <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1}>
          {mv.name}
        </Text>
        <Text color={subTextColor} fontSize="xs">
          {mv.duration ? formatTime(mv.duration / 1000) : ""}
          {mv.play_count > 0 ? t("music.count.mvPlays", { n: (mv.play_count / 10000).toFixed(1) }) : ""}
        </Text>
      </VStack>
    </HStack>
  );
}