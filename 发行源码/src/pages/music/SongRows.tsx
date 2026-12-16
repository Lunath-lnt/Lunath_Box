// 自 MusicPage.tsx 拆出：平台标签与歌曲行组件（在线/本地/历史）
import { lazy, memo } from "react";
import { asset } from "@/lib/asset-path";
import { Box, HStack, IconButton, Image as ChakraImage, Text, Tooltip, VStack, useColorModeValue } from "@chakra-ui/react";
import { FileMusic, Heart, ListPlus, Trash2, X } from "lucide-react";
import { coverProxyUrl } from "@/stores/music-store";
import type { Artist, PlayHistoryEntry, Song } from "@/types/music";
import { PlayBtn, PauseIcon } from "./PlayerIcons";
import { formatCommentTime } from "./CommentPanel";
import { formatTime } from "./PlayerBar";
import { useTranslation } from "react-i18next";

// ═══════════════════════════════════════════════
// 播放历史：来源平台标签
// ═══════════════════════════════════════════════

/** 平台标签元信息：logo / 中文名 / 品牌色，供播放历史行显示来源平台 */
export const PROVIDER_TAG_META: Record<string, { name: string; logo?: string; color: string }> = {
  netease: { name: "网易云", logo: asset("/music-providers/wyy.webp"), color: "#C20C0C" },
  kugou: { name: "酷狗", logo: asset("/music-providers/kugou.webp"), color: "#00A0E9" },
  qqmusic: { name: "QQ音乐", logo: asset("/music-providers/qqmusic.webp"), color: "#FEC135" },
  migu: { name: "咪咕", logo: asset("/music-providers/migu.webp"), color: "#FF69B4" },
  qishui: { name: "汽水", logo: asset("/music-providers/qishui.webp"), color: "#22C55E" },
  local: { name: "本地", color: "#8B5CF6" },
};

/** 来源平台胶囊标签：小 logo + 平台名，品牌色底色随主题调不透明度 */
export const ProviderTag = memo(function ProviderTag({ provider }: { provider: string }) {
  const { t } = useTranslation();
  const meta = PROVIDER_TAG_META[provider];
  const color = meta?.color ?? "#718096";
  const bg = useColorModeValue(`${color}1a`, `${color}26`);
  return (
    <HStack spacing={1} flexShrink={0} px={1.5} py={0.5} borderRadius="full" bg={bg} lineHeight="1.4">
      {meta?.logo ? (
        <Box
          as="img"
          src={meta.logo}
          alt=""
          w="0.75rem"
          h="0.75rem"
          borderRadius="full"
          objectFit="cover"
          bg="white"
          flexShrink={0}
        />
      ) : (
        <FileMusic size={10} style={{ color }} />
      )}
      <Text fontSize="2xs" fontWeight="semibold" color={color} whiteSpace="nowrap">
        {t("music.provider." + provider, meta?.name ?? provider)}
      </Text>
    </HStack>
  );
});

// ═══════════════════════════════════════════════
// SongRow — memoized，避免不必要重渲染
// ═══════════════════════════════════════════════
export interface SongRowProps {
  song: Song;
  index: number;
  isCurrent: boolean;
  isPlaying: boolean;
  isLiked: boolean;
  isLoggedIn: boolean;
  proxyPort: number;
  activeColor: string;
  hoverBg: string;
  itemHoverBg: string;
  itemActiveBg: string;
  textColor: string;
  subTextColor: string;
  liquidGlassEnabled: boolean;
  onPlay: (song: Song) => void;
  onAddToQueue: (song: Song) => void;
  onTogglePlay: () => void;
  onToggleLike: (songId: string) => void;
  onArtistClick?: (artist: Artist) => void;
}

export const SongRow = memo(function SongRow({
  song,
  index,
  isCurrent,
  isPlaying,
  isLiked,
  isLoggedIn,
  proxyPort,
  activeColor,
  hoverBg,
  itemHoverBg,
  itemActiveBg,
  textColor,
  subTextColor,
  liquidGlassEnabled,
  onPlay,
  onAddToQueue,
  onTogglePlay,
  onToggleLike,
  onArtistClick,
}: SongRowProps) {
  const { t } = useTranslation();
  const bgValue = useColorModeValue("gray.100", "rgba(255,255,255,0.08)");
  return (
    <HStack
      key={`${song.provider}-${song.id}-${index}`}
      spacing={3}
      p={2}
      borderRadius="lg"
      cursor="pointer"
      _hover={{ bg: liquidGlassEnabled ? hoverBg : itemHoverBg }}
      bg={isCurrent ? itemActiveBg : "transparent"}
      onClick={() => onPlay(song)}
      transition="background 0.15s"
    >
      <ChakraImage
        src={coverProxyUrl(song.cover, proxyPort)}
        alt=""
        loading="lazy"
        w="2.5rem"
        h="2.5rem"
        borderRadius="md"
        objectFit="cover"
        fallback={<Box w="2.5rem" h="2.5rem" borderRadius="md" bg="gray.700" />}
      />
      <VStack spacing={0} align="start" flex={1} minW={0}>
        <Text color={textColor} fontSize="sm" noOfLines={1} fontWeight={isCurrent ? "bold" : "normal"}>
          {song.name}
        </Text>
        <HStack spacing={1} minW={0}>
          {song.artists.length > 0 && song.artists[0].id && onArtistClick ? (
            <Text
              color={subTextColor}
              fontSize="xs"
              noOfLines={1}
              cursor="pointer"
              _hover={{ color: activeColor, textDecoration: "underline" }}
              onClick={(e) => {
                e.stopPropagation();
                onArtistClick(song.artists[0]);
              }}
            >
              {song.artist}
            </Text>
          ) : (
            <Text color={subTextColor} fontSize="xs" noOfLines={1}>
              {song.artist}
            </Text>
          )}
          {song.album && (
            <Text color={subTextColor} fontSize="xs" noOfLines={1}>
              {" "}- {song.album}
            </Text>
          )}
        </HStack>
      </VStack>
      <Text color={subTextColor} fontSize="xs" flexShrink={0}>
        {formatTime(song.duration / 1000)}
      </Text>
      {/* 语言标签 */}
      {song.language > 0 && song.language <= 4 && (
        <Box
          as="span"
          fontSize="0.625rem"
          color={subTextColor}
          bg={bgValue}
          px={1.5}
          py={0.5}
          borderRadius="sm"
          flexShrink={0}
          lineHeight="1.2"
        >
          {["", t("music.language.cn"), t("music.language.jp"), t("music.language.kr"), t("music.language.western")][song.language]}
        </Box>
      )}
      {/* 行内按钮用原生 title 而不是 Chakra Tooltip：虚拟列表滚动时行会不断挂载/卸载，
          Tooltip 每次都要建 disclosure 状态 + hover 计时器 + 包裹 span，是滚动掉帧的主因 */}
      <IconButton
        aria-label={t("music.queue.addTo")}
        title={t("music.queue.addTo")}
        icon={<ListPlus size={14} />}
        size="xs"
        variant="ghost"
        sx={{ color: subTextColor, _hover: { bg: hoverBg, color: activeColor } }}
        onClick={(e) => {
          e.stopPropagation();
          onAddToQueue(song);
        }}
      />
      {isLoggedIn && (
        <IconButton
          aria-label={isLiked ? t("music.like.cancel") : t("music.like.mark")}
          title={isLiked ? t("music.like.cancel") : t("music.like.mark")}
          icon={<Heart size={14} fill={isLiked ? "#e53e3e" : "none"} color={isLiked ? "#e53e3e" : "currentColor"} />}
          size="xs"
          variant="ghost"
          sx={{ color: subTextColor, _hover: { bg: hoverBg } }}
          onClick={(e) => {
            e.stopPropagation();
            onToggleLike(song.id);
          }}
        />
      )}
      <IconButton
        aria-label={t("musicPlayer.play")}
        title={t("musicPlayer.play")}
        icon={isCurrent && isPlaying ? <PauseIcon size={14} /> : <PlayBtn size={14} />}
        size="xs"
        variant="ghost"
        sx={{ color: activeColor, _hover: { bg: hoverBg } }}
        onClick={(e) => {
          e.stopPropagation();
          if (isCurrent) {
            onTogglePlay();
          } else {
            onPlay(song);
          }
        }}
      />
    </HStack>
  );
});

// ═══════════════════════════════════════════════
// LocalSongRow — 本地导入歌曲行
// ═══════════════════════════════════════════════
export interface LocalSongRowProps {
  song: Song;
  isCurrent: boolean;
  isPlaying: boolean;
  proxyPort: number;
  activeColor: string;
  hoverBg: string;
  itemHoverBg: string;
  itemActiveBg: string;
  textColor: string;
  subTextColor: string;
  liquidGlassEnabled: boolean;
  onPlay: (song: Song) => void;
  onAddToQueue: (song: Song) => void;
  onTogglePlay: () => void;
  onRemove: (id: string) => void;
}

export const LocalSongRow = memo(function LocalSongRow({
  song,
  isCurrent,
  isPlaying,
  proxyPort,
  activeColor,
  hoverBg,
  itemHoverBg,
  itemActiveBg,
  textColor,
  subTextColor,
  liquidGlassEnabled,
  onPlay,
  onAddToQueue,
  onTogglePlay,
  onRemove,
}: LocalSongRowProps) {
  const { t } = useTranslation();
  return (
    <HStack
      spacing={3}
      p={2}
      borderRadius="lg"
      cursor="pointer"
      _hover={{ bg: liquidGlassEnabled ? hoverBg : itemHoverBg }}
      bg={isCurrent ? itemActiveBg : "transparent"}
      onClick={() => onPlay(song)}
      transition="background 0.15s"
    >
      <Box
        w="2.5rem"
        h="2.5rem"
        borderRadius="md"
        flexShrink={0}
        position="relative"
        overflow="hidden"
        display="flex"
        alignItems="center"
        justifyContent="center"
        bg={useColorModeValue("gray.200", "rgba(255,255,255,0.08)")}
      >
        {song.cover ? (
          <ChakraImage
            src={song.cover.startsWith("data:") ? song.cover : coverProxyUrl(song.cover, proxyPort)}
            alt=""
            w="100%"
            h="100%"
            objectFit="cover"
            fallback={<FileMusic size={20} color={subTextColor} />}
          />
        ) : (
          <FileMusic size={20} color={subTextColor} />
        )}
      </Box>
      <VStack spacing={0} align="start" flex={1} minW={0}>
        <Text color={textColor} fontSize="sm" noOfLines={1} fontWeight={isCurrent ? "bold" : "normal"}>
          {song.name}
        </Text>
        <HStack spacing={1} minW={0}>
          <Text color={subTextColor} fontSize="xs" noOfLines={1}>
            {song.artist !== "本地音乐" ? song.artist : t("music.localMusic")}
          </Text>
          {song.album && (
            <Text color={subTextColor} fontSize="xs" noOfLines={1}>
              {" "}- {song.album}
            </Text>
          )}
        </HStack>
      </VStack>
      <Text color={subTextColor} fontSize="xs" flexShrink={0}>
        {song.duration > 0 ? formatTime(song.duration / 1000) : ""}
      </Text>
      <Tooltip label={t("music.queue.addTo")}>
        <IconButton
          aria-label="Add to queue"
          icon={<ListPlus size={14} />}
          size="xs"
          variant="ghost"
          sx={{ color: subTextColor, _hover: { bg: hoverBg, color: activeColor } }}
          onClick={(e) => {
            e.stopPropagation();
            onAddToQueue(song);
          }}
        />
      </Tooltip>
      <Tooltip label={t("securityCenter.remove")}>
        <IconButton
          aria-label="Remove"
          icon={<Trash2 size={14} />}
          size="xs"
          variant="ghost"
          sx={{ color: subTextColor, _hover: { bg: hoverBg, color: "#e53e3e" } }}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(song.id);
          }}
        />
      </Tooltip>
      <Tooltip label={t("musicPlayer.play")}>
        <IconButton
          aria-label="Play"
          icon={isCurrent && isPlaying ? <PauseIcon size={14} /> : <PlayBtn size={14} />}
          size="xs"
          variant="ghost"
          sx={{ color: activeColor, _hover: { bg: hoverBg } }}
          onClick={(e) => {
            e.stopPropagation();
            if (isCurrent) {
              onTogglePlay();
            } else {
              onPlay(song);
            }
          }}
        />
      </Tooltip>
    </HStack>
  );
});

// ═══════════════════════════════════════════════
// HistorySongRow — 播放历史行（带平台标签与播放时间）
// ═══════════════════════════════════════════════
export interface HistorySongRowProps {
  entry: PlayHistoryEntry;
  isCurrent: boolean;
  isPlaying: boolean;
  proxyPort: number;
  activeColor: string;
  hoverBg: string;
  itemHoverBg: string;
  itemActiveBg: string;
  textColor: string;
  subTextColor: string;
  liquidGlassEnabled: boolean;
  onPlay: (song: Song) => void;
  onAddToQueue: (song: Song) => void;
  onTogglePlay: () => void;
  onRemove: (provider: string, id: string) => void;
}

export const HistorySongRow = memo(function HistorySongRow({
  entry,
  isCurrent,
  isPlaying,
  proxyPort,
  activeColor,
  hoverBg,
  itemHoverBg,
  itemActiveBg,
  textColor,
  subTextColor,
  liquidGlassEnabled,
  onPlay,
  onAddToQueue,
  onTogglePlay,
  onRemove,
}: HistorySongRowProps) {
  const { t } = useTranslation();
  const song = entry.song;
  return (
    <HStack
      spacing={3}
      p={2}
      borderRadius="lg"
      cursor="pointer"
      _hover={{ bg: liquidGlassEnabled ? hoverBg : itemHoverBg }}
      bg={isCurrent ? itemActiveBg : "transparent"}
      onClick={() => onPlay(song)}
      transition="background 0.15s"
    >
      <ChakraImage
        src={coverProxyUrl(song.cover, proxyPort)}
        alt=""
        loading="lazy"
        w="2.5rem"
        h="2.5rem"
        borderRadius="md"
        objectFit="cover"
        fallback={<Box w="2.5rem" h="2.5rem" borderRadius="md" bg="gray.700" />}
      />
      <VStack spacing={0} align="start" flex={1} minW={0}>
        <Text color={textColor} fontSize="sm" noOfLines={1} fontWeight={isCurrent ? "bold" : "normal"}>
          {song.name}
        </Text>
        <Text color={subTextColor} fontSize="xs" noOfLines={1}>
          {song.artist}
          {song.album ? ` - ${song.album}` : ""}
        </Text>
      </VStack>
      <ProviderTag provider={song.provider} />
      {/* 固定宽：相对时间文本长短会变，不锁定宽度会让行内右侧元素左右抖动 */}
      <Text color={subTextColor} fontSize="xs" w="3.875rem" flexShrink={0} textAlign="right" whiteSpace="nowrap">
        {formatCommentTime(entry.playedAt)}
      </Text>
      {/* 行内按钮用原生 title 而不是 Chakra Tooltip：与 SongRow 同一考虑，虚拟列表滚动时 Tooltip 是掉帧主因 */}
      <IconButton
        aria-label={t("music.queue.addTo")}
        title={t("music.queue.addTo")}
        icon={<ListPlus size={14} />}
        size="xs"
        variant="ghost"
        sx={{ color: subTextColor, _hover: { bg: hoverBg, color: activeColor } }}
        onClick={(e) => {
          e.stopPropagation();
          onAddToQueue(song);
        }}
      />
      <IconButton
        aria-label={t("music.history.remove")}
        title={t("music.history.remove")}
        icon={<X size={14} />}
        size="xs"
        variant="ghost"
        sx={{ color: subTextColor, _hover: { bg: hoverBg, color: "#e53e3e" } }}
        onClick={(e) => {
          e.stopPropagation();
          onRemove(song.provider, song.id);
        }}
      />
      <IconButton
        aria-label={t("musicPlayer.play")}
        title={t("musicPlayer.play")}
        icon={isCurrent && isPlaying ? <PauseIcon size={14} /> : <PlayBtn size={14} />}
        size="xs"
        variant="ghost"
        sx={{ color: activeColor, _hover: { bg: hoverBg } }}
        onClick={(e) => {
          e.stopPropagation();
          if (isCurrent) {
            onTogglePlay();
          } else {
            onPlay(song);
          }
        }}
      />
    </HStack>
  );
});
