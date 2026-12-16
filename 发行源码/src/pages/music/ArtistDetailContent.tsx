// 自 MusicPageView.tsx 拆出：歌手详情的曲目内容卡片（专辑展开 / 热门歌曲 / 专辑 / MV / 简介 五态内容，原内联 JSX 原样搬移）
import { Box, HStack, IconButton, Spinner, Text, Tooltip, VStack } from "@chakra-ui/react";
import { ArrowLeft, Disc3, Film, Info, Music as MusicIcon } from "lucide-react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { VirtualList } from "@/components/VirtualList";
import type { Album, Artist, ArtistDetail, Mv, Song } from "@/types/music";
import { scrollbarSx } from "./shared";
import { useTranslation } from "react-i18next";

export interface ArtistDetailContentProps {
  expandedAlbum: Album | null;
  setExpandedAlbum: Dispatch<SetStateAction<Album | null>>;
  albumDetailMeta: Album | null;
  loadingAlbumDetail: boolean;
  albumDetailSongs: Song[];
  renderAlbumSongItem: (song: Song, i: number) => ReactNode;
  memoScrollbarSx: ReturnType<typeof scrollbarSx>;
  artistTab: "songs" | "albums" | "mvs" | "info";
  loadingArtistSongs: boolean;
  artistSongs: Song[];
  renderArtistSongItem: (song: Song, i: number) => ReactNode;
  selectedArtist: Artist | null;
  loadingArtistAlbums: boolean;
  artistAlbums: Album[];
  renderAlbumItem: (album: Album) => ReactNode;
  loadingArtistMvs: boolean;
  artistMvs: Mv[];
  renderMvItem: (mv: Mv) => ReactNode;
  loadingArtistDetail: boolean;
  artistDetail: ArtistDetail | null;
  activeColor: string;
  hoverBg: string;
  textColor: string;
  subTextColor: string;
}

export function ArtistDetailContent({
  expandedAlbum,
  setExpandedAlbum,
  albumDetailMeta,
  loadingAlbumDetail,
  albumDetailSongs,
  renderAlbumSongItem,
  memoScrollbarSx,
  artistTab,
  loadingArtistSongs,
  artistSongs,
  renderArtistSongItem,
  selectedArtist,
  loadingArtistAlbums,
  artistAlbums,
  renderAlbumItem,
  loadingArtistMvs,
  artistMvs,
  renderMvItem,
  loadingArtistDetail,
  artistDetail,
  activeColor,
  hoverBg,
  textColor,
  subTextColor,
}: ArtistDetailContentProps) {
  const { t } = useTranslation();
  return (
    <LiquidGlassCard p={4} flex={1} display="flex" flexDirection="column" overflow="hidden">
      {/* 专辑展开的曲目 */}
      {expandedAlbum ? (
        <>
          <HStack spacing={2} mb={3} flexShrink={0}>
            <Tooltip label={t("music.artist.backToAlbums")}>
              <IconButton
                aria-label="Back to albums"
                icon={<ArrowLeft size={16} />}
                size="sm"
                variant="ghost"
                onClick={() => setExpandedAlbum(null)}
                sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              />
            </Tooltip>
            <VStack spacing={0} align="start" minW={0}>
              <Text fontSize="sm" fontWeight="bold" color={textColor} noOfLines={1}>
                {albumDetailMeta?.name || expandedAlbum.name}
              </Text>
              <Text color={subTextColor} fontSize="xs">
                {t("music.count.tracks", { n: albumDetailMeta?.song_count || expandedAlbum.song_count })}
              </Text>
            </VStack>
          </HStack>
          {loadingAlbumDetail ? (
            <VStack py={10}><Spinner size="sm" sx={{ color: activeColor }} /></VStack>
          ) : albumDetailSongs.length > 0 ? (
            <VirtualList
              items={albumDetailSongs}
              itemHeight={60}
              renderItem={renderAlbumSongItem}
              getKey={(song, i) => `${song.provider}-${song.id}-${i}`}
              emptyText={t("music.noSongs")}
              resetKey={expandedAlbum.id}
              scrollbarSx={memoScrollbarSx}
            />
          ) : (
            <VStack py={10} spacing={2}>
              <MusicIcon size={32} color={subTextColor} />
              <Text color={subTextColor} fontSize="sm">{t("music.noSongs")}</Text>
            </VStack>
          )}
        </>
      ) : artistTab === "songs" ? (
        loadingArtistSongs ? (
          <VStack py={12}>
            <Spinner size="lg" sx={{ color: activeColor }} />
            <Text color={subTextColor} fontSize="sm">{t("home.loading")}</Text>
          </VStack>
        ) : artistSongs.length > 0 ? (
          <VirtualList
            items={artistSongs}
            itemHeight={60}
            renderItem={renderArtistSongItem}
            getKey={(song, i) => `${song.provider}-${song.id}-${i}`}
            emptyText={t("music.noSongs")}
            resetKey={selectedArtist?.id}
            scrollbarSx={memoScrollbarSx}
          />
        ) : (
          <VStack py={12} spacing={2}>
            <MusicIcon size={32} color={subTextColor} />
            <Text color={subTextColor} fontSize="sm">{t("music.noSongs")}</Text>
          </VStack>
        )
      ) : artistTab === "albums" ? (
        loadingArtistAlbums && artistAlbums.length === 0 ? (
          <VStack py={12}><Spinner size="sm" sx={{ color: activeColor }} /></VStack>
        ) : artistAlbums.length > 0 ? (
          <Box flex={1} overflowY="auto" sx={memoScrollbarSx}>
            <VStack spacing={1} align="stretch">
              {artistAlbums.map(renderAlbumItem)}
            </VStack>
          </Box>
        ) : (
          <VStack py={12} spacing={2}>
            <Disc3 size={32} color={subTextColor} />
            <Text color={subTextColor} fontSize="sm">{t("music.noAlbums")}</Text>
          </VStack>
        )
      ) : artistTab === "mvs" ? (
        loadingArtistMvs && artistMvs.length === 0 ? (
          <VStack py={12}><Spinner size="sm" sx={{ color: activeColor }} /></VStack>
        ) : artistMvs.length > 0 ? (
          <Box flex={1} overflowY="auto" sx={memoScrollbarSx}>
            <VStack spacing={1} align="stretch">
              {artistMvs.map(renderMvItem)}
            </VStack>
          </Box>
        ) : (
          <VStack py={12} spacing={2}>
            <Film size={32} color={subTextColor} />
            <Text color={subTextColor} fontSize="sm">{t("music.noMvs")}</Text>
          </VStack>
        )
      ) : (
        // 简介
        <Box flex={1} overflowY="auto" sx={memoScrollbarSx}>
          {loadingArtistDetail ? (
            <VStack py={12}><Spinner size="sm" sx={{ color: activeColor }} /></VStack>
          ) : artistDetail?.brief_desc ? (
            <Text color={textColor} fontSize="sm" whiteSpace="pre-wrap" lineHeight="tall">
              {artistDetail.brief_desc}
            </Text>
          ) : (
            <VStack py={12} spacing={2}>
              <Info size={32} color={subTextColor} />
              <Text color={subTextColor} fontSize="sm">{t("music.artist.noBio")}</Text>
            </VStack>
          )}
        </Box>
      )}
    </LiquidGlassCard>
  );
}
