// 自 MusicPageView.tsx 拆出：全部歌手列表视图（原 viewMode === "fullArtistList" 分支整体搬移）
import { Box, HStack, IconButton, Image as ChakraImage, Text, Tooltip, VStack } from "@chakra-ui/react";
import { useCallback } from "react";
import { ArrowLeft, MicVocal, User } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
// 「全部歌手」可能上千条：虚拟列表只挂载可视区行，避免全量渲染卡住首屏
import { VirtualList } from "@/components/VirtualList";
import { coverProxyUrl } from "@/stores/music-store";
import type { Artist } from "@/types/music";
import { PlayerBar } from "./PlayerBar";
import { PlayQueueDrawer } from "./PlayQueueDrawer";
import { ExpandedPlayer } from "./ExpandedPlayer";
import { SearchBox } from "./SearchPanel";
import { scrollbarSx } from "./shared";
import { useTranslation } from "react-i18next";

export interface FullArtistListProps {
  artistSearchResults: Artist[];
  searchInput: string;
  proxyPort: number;
  activeColor: string;
  hoverBg: string;
  itemHoverBg: string;
  itemActiveBg: string;
  textColor: string;
  subTextColor: string;
  dropdownBg: string;
  borderColor: string;
  scrollbarSx: ReturnType<typeof scrollbarSx>;
  expandedPlayer: boolean;
  onBackToUnifiedSearch: () => void;
  onUnifiedSearch: (input: string) => void;
  onArtistClick: (artist: Artist) => void;
  onExpandPlayer: () => void;
  onCloseExpandedPlayer: () => void;
}

export function FullArtistList({
  artistSearchResults,
  searchInput,
  proxyPort,
  activeColor,
  hoverBg,
  itemHoverBg,
  itemActiveBg,
  textColor,
  subTextColor,
  dropdownBg,
  borderColor,
  scrollbarSx: memoScrollbarSx,
  expandedPlayer,
  onBackToUnifiedSearch,
  onUnifiedSearch,
  onArtistClick,
  onExpandPlayer,
  onCloseExpandedPlayer,
}: FullArtistListProps) {
  const { t } = useTranslation();
  // 单行渲染：useCallback 稳定引用，否则每次渲染都是新函数，VirtualList 的 memo 会失效
  const renderArtistRow = useCallback(
    (artist: Artist) => (
      <HStack
        spacing={3}
        p={3}
        h="100%"
        borderRadius="lg"
        cursor="pointer"
        _hover={{ bg: itemHoverBg }}
        onClick={() => onArtistClick(artist)}
        transition="background 0.15s"
      >
        <Box w="3rem" h="3rem" borderRadius="md" overflow="hidden" flexShrink={0}>
          <ChakraImage
            src={coverProxyUrl(artist.pic_url || "", proxyPort)}
            alt=""
            w="3rem"
            h="3rem"
            objectFit="cover"
            fallback={
              <Box
                w="3rem"
                h="3rem"
                bg="gray.700"
                display="flex"
                alignItems="center"
                justifyContent="center"
              >
                <User size={20} color={subTextColor} />
              </Box>
            }
          />
        </Box>
        <VStack spacing={0} align="start" flex={1} minW={0}>
          <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1}>
            {artist.name}
          </Text>
          <Text color={subTextColor} fontSize="xs">
            {artist.music_size != null ? t("music.count.songs", { n: artist.music_size }) : t("music.artist.clickTopSongs")}
          </Text>
        </VStack>
        <MicVocal size={16} color={subTextColor} />
      </HStack>
    ),
    [itemHoverBg, onArtistClick, proxyPort, subTextColor, textColor]
  );

  return (
    <VStack
      spacing={4}
      align="stretch"
      w="100%"
      h="calc(100vh - 120px)"
      overflow="hidden"
      sx={{ maxWidth: "100%", overflowX: "hidden", position: "relative" }}
    >
      <HStack spacing={3} flexShrink={0}>
        <Tooltip label={t("common.back")}>
          <IconButton
            aria-label="Back"
            icon={<ArrowLeft size={18} />}
            size="sm"
            variant="ghost"
            onClick={onBackToUnifiedSearch}
            sx={{ color: activeColor, _hover: { bg: hoverBg } }}
          />
        </Tooltip>
        <Text fontSize="lg" fontWeight="bold" color={textColor}>
          {t("music.search.allArtistsOf", { q: searchInput })}
        </Text>
        <Text color={subTextColor} fontSize="sm">
          ({artistSearchResults.length})
        </Text>
      </HStack>

      <SearchBox
        onUnifiedSearch={onUnifiedSearch}
        onArtistClick={onArtistClick}
      />

      <LiquidGlassCard p={4} flex={1} display="flex" flexDirection="column" overflow="hidden">
        <VirtualList
          items={artistSearchResults}
          itemHeight={72}
          renderItem={renderArtistRow}
          getKey={(artist) => artist.id || artist.name}
          emptyText={t("music.search.noArtists")}
          resetKey={searchInput}
          scrollbarSx={memoScrollbarSx}
        />
      </LiquidGlassCard>

      <PlayerBar onExpand={onExpandPlayer} hidden={expandedPlayer} />
      <PlayQueueDrawer
        activeColor={activeColor}
        hoverBg={hoverBg}
        itemActiveBg={itemActiveBg}
        textColor={textColor}
        subTextColor={subTextColor}
        dropdownBg={dropdownBg}
        borderColor={borderColor}
        scrollbarSx={memoScrollbarSx}
      />

      {/* 展开的播放器 */}
      {expandedPlayer && <ExpandedPlayer onClose={onCloseExpandedPlayer} />}
    </VStack>
  );
}