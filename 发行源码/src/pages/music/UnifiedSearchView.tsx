// 自 MusicPageView.tsx 拆出：统一搜索结果视图（原 viewMode === "unifiedSearch" 分支整体搬移，三标签 单曲/歌单/歌手）
import { Box, Button, HStack, IconButton, Image as ChakraImage, Spinner, Text, Tooltip, VStack, useColorModeValue } from "@chakra-ui/react";
import { ArrowLeft, Heart, ListMusic, Music as MusicIcon, Search, User } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { useCallback, type ReactNode } from "react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
// 搜索结果/歌单曲目可能上千条：统一走虚拟列表，只挂载可视区的行
import { VirtualList } from "@/components/VirtualList";
import { coverProxyUrl } from "@/stores/music-store";
import type { Artist, MusicProvider, Playlist, Song } from "@/types/music";
import { PlayBtn } from "./PlayerIcons";
import { PlayerBar } from "./PlayerBar";
import { PlayQueueDrawer } from "./PlayQueueDrawer";
import { ExpandedPlayer } from "./ExpandedPlayer";
import { SearchBox, SearchProviderSwitcher } from "./SearchPanel";
import { listContainerVariants, listItemVariants, tabContentVariants, scrollbarSx } from "./shared";
import { useTranslation } from "react-i18next";

export interface UnifiedSearchViewProps {
  searchInput: string;
  searchResults: Song[];
  playlistSearchResults: Playlist[];
  artistSearchResults: Artist[];
  searching: boolean;
  searchingArtists: boolean;
  searchingPlaylists: boolean;
  searchTab: "songs" | "playlists" | "artists";
  searchExpandedPlaylist: Playlist | null;
  searchExpandedTracks: Song[];
  searchLoadingExpanded: boolean;
  /** 当前平台是否已登录（决定歌单收藏按钮是否显示） */
  loginInfoLoggedIn: boolean;
  liquidGlassEnabled: boolean;
  proxyPort: number;
  activeColor: string;
  contrastText: string;
  hoverBg: string;
  itemHoverBg: string;
  itemActiveBg: string;
  textColor: string;
  subTextColor: string;
  dropdownBg: string;
  borderColor: string;
  memoScrollbarSx: ReturnType<typeof scrollbarSx>;
  expandedPlayer: boolean;
  renderSongRow: (song: Song, index: number, queue?: Song[]) => ReactNode;
  playAll: (songs: Song[]) => void;
  onSetSearchTab: (tab: "songs" | "playlists" | "artists") => void;
  /** 收起搜索结果中展开的歌单（回到搜索列表） */
  onCollapseExpandedPlaylist: () => void;
  onBackToMain: () => void;
  onShowAllArtists: () => void;
  onUnifiedSearch: (input: string) => void;
  onArtistClick: (artist: Artist) => void;
  onSearchProviderChange: (provider: MusicProvider) => void;
  onSearchPlaylistClick: (pl: Playlist) => void;
  onTogglePlaylistSubscribe: (pl: Playlist) => void;
  onExpandPlayer: () => void;
  onCloseExpandedPlayer: () => void;
}

export function UnifiedSearchView({
  searchInput,
  searchResults,
  playlistSearchResults,
  artistSearchResults,
  searching,
  searchingArtists,
  searchingPlaylists,
  searchTab,
  searchExpandedPlaylist,
  searchExpandedTracks,
  searchLoadingExpanded,
  loginInfoLoggedIn,
  liquidGlassEnabled,
  proxyPort,
  activeColor,
  contrastText,
  hoverBg,
  itemHoverBg,
  itemActiveBg,
  textColor,
  subTextColor,
  dropdownBg,
  borderColor,
  memoScrollbarSx,
  expandedPlayer,
  renderSongRow,
  playAll,
  onSetSearchTab,
  onCollapseExpandedPlaylist,
  onBackToMain,
  onShowAllArtists,
  onUnifiedSearch,
  onArtistClick,
  onSearchProviderChange,
  onSearchPlaylistClick,
  onTogglePlaylistSubscribe,
  onExpandPlayer,
  onCloseExpandedPlayer,
}: UnifiedSearchViewProps) {
  const { t } = useTranslation();
  const isLoading = searching || searchingArtists || searchingPlaylists;
  const hasAnyResults = searchResults.length > 0 || playlistSearchResults.length > 0 || artistSearchResults.length > 0;

  const tabBarBg = useColorModeValue("gray.100", "rgba(255,255,255,0.04)");
  const tabActiveBg = useColorModeValue("white", "rgba(255,255,255,0.1)");

  const tabs: { key: "songs" | "playlists" | "artists"; label: string; icon: ReactNode; count: number }[] = [
    { key: "songs", label: t("music.search.tabSongs"), icon: <MusicIcon size={14} />, count: searchResults.length },
    { key: "playlists", label: t("music.search.tabPlaylists"), icon: <ListMusic size={14} />, count: playlistSearchResults.length },
    { key: "artists", label: t("music.search.tabArtists"), icon: <User size={14} />, count: artistSearchResults.length },
  ];

  // 长列表行渲染回调：useCallback 稳定引用，VirtualList 的 memo 才不会被每次渲染打破。
  // 必须放在下方 searchExpandedPlaylist 提前 return 之前——hooks 不能有条件地跳过。
  const renderExpandedTrackItem = useCallback(
    (song: Song, i: number) => renderSongRow(song, i, searchExpandedTracks),
    [renderSongRow, searchExpandedTracks]
  );
  const renderSearchSongItem = useCallback(
    (song: Song, i: number) => renderSongRow(song, i),
    [renderSongRow]
  );

  // 展开的歌单曲目视图
  if (searchExpandedPlaylist) {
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
          <Tooltip label={t("music.search.backToResults")}>
            <IconButton
              aria-label="Back to search"
              icon={<ArrowLeft size={18} />}
              size="sm"
              variant="ghost"
              onClick={() => { onCollapseExpandedPlaylist(); }}
              sx={{ color: activeColor, _hover: { bg: hoverBg } }}
            />
          </Tooltip>
          <ChakraImage
            src={coverProxyUrl(searchExpandedPlaylist.cover, proxyPort)}
            alt=""
            w="2.5rem"
            h="2.5rem"
            borderRadius="md"
            objectFit="cover"
            fallback={<Box w="2.5rem" h="2.5rem" borderRadius="md" bg="gray.700" />}
          />
          <VStack spacing={0} align="start">
            <Text fontSize="md" fontWeight="bold" color={textColor} noOfLines={1}>
              {searchExpandedPlaylist.name}
            </Text>
            <Text color={subTextColor} fontSize="xs">
              {[searchExpandedPlaylist.track_count > 0 ? t("music.count.tracks", { n: searchExpandedPlaylist.track_count }) : "", searchExpandedPlaylist.creator ? `· ${searchExpandedPlaylist.creator}` : ""].filter(Boolean).join(" ")}
            </Text>
          </VStack>
          <Box flex={1} />
          <Button
            size="xs"
            leftIcon={<PlayBtn size={12} />}
            variant="solid"
            bg={activeColor}
            color={contrastText}
            isDisabled={searchExpandedTracks.length === 0}
            _hover={{ opacity: 0.9 }}
            _active={{ transform: "scale(0.97)" }}
            onClick={() => playAll(searchExpandedTracks)}
          >
            {t("music.playAll")}
          </Button>
        </HStack>

        <SearchBox
          onUnifiedSearch={onUnifiedSearch}
          onArtistClick={onArtistClick}
        />

        <LiquidGlassCard p={4} flex={1} display="flex" flexDirection="column" overflow="hidden">
          {searchLoadingExpanded ? (
            <VStack py={12}>
              <Spinner size="lg" sx={{ color: activeColor }} />
              <Text color={subTextColor} fontSize="sm">{t("music.loadingTracks")}</Text>
            </VStack>
          ) : searchExpandedTracks.length > 0 ? (
            // 歌单曲目动辄上千首：全量 map 会一次性建出上万个 DOM 节点导致首屏卡死，
            // 改用 VirtualList 只挂载可视区行；itemHeight 60 就是 SongRow 的实际行高
            <VirtualList
              items={searchExpandedTracks}
              itemHeight={60}
              renderItem={renderExpandedTrackItem}
              getKey={(song, i) => `${song.provider}-${song.id}-${i}`}
              emptyText={t("music.noTracks")}
              resetKey={searchExpandedPlaylist.id}
              scrollbarSx={memoScrollbarSx}
            />
          ) : (
            <VStack py={12} spacing={2}>
              <MusicIcon size={32} color={subTextColor} />
              <Text color={subTextColor} fontSize="sm">{t("music.noTracks")}</Text>
            </VStack>
          )}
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
        {expandedPlayer && <ExpandedPlayer onClose={onCloseExpandedPlayer} />}
      </VStack>
    );
  }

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
            onClick={onBackToMain}
            sx={{ color: activeColor, _hover: { bg: hoverBg } }}
          />
        </Tooltip>
        <Text fontSize="lg" fontWeight="bold" color={textColor}>
          {t("music.search.searchQuery", { q: searchInput })}
        </Text>
      </HStack>

      <SearchBox
        onUnifiedSearch={onUnifiedSearch}
        onArtistClick={onArtistClick}
      />

      {/* 搜索平台切换：显示各平台登录状态，切换后重新搜索当前关键词 */}
      <SearchProviderSwitcher onSwitch={onSearchProviderChange} />

      {/* 三标签导航栏 */}
      <HStack
        spacing={1}
        flexShrink={0}
        bg={liquidGlassEnabled ? "rgba(255,255,255,0.08)" : tabBarBg}
        p={1}
        borderRadius="xl"
        sx={
          liquidGlassEnabled
            ? {
                backdropFilter: "blur(12px)",
                WebkitBackdropFilter: "blur(12px)",
                border: "1px solid rgba(255,255,255,0.1)",
              }
            : {}
        }
      >
        {tabs.map((tab) => (
          <Button
            key={tab.key}
            size="sm"
            variant="ghost"
            onClick={() => onSetSearchTab(tab.key)}
            borderRadius="lg"
            flex={1}
            sx={{
              bg: searchTab === tab.key
                ? (liquidGlassEnabled ? "rgba(255,255,255,0.2)" : tabActiveBg)
                : "transparent",
              color: searchTab === tab.key ? activeColor : subTextColor,
              fontWeight: searchTab === tab.key ? "bold" : "normal",
              boxShadow: searchTab === tab.key ? "sm" : "none",
              _hover: { bg: searchTab === tab.key ? undefined : hoverBg },
            }}
          >
            <HStack spacing={1.5}>
              {tab.icon}
              <Text fontSize="sm">{tab.label}</Text>
              {tab.count > 0 && (
                <Text fontSize="xs" color={searchTab === tab.key ? activeColor : subTextColor}> ({tab.count})</Text>
              )}
            </HStack>
          </Button>
        ))}
      </HStack>

      <LiquidGlassCard p={4} flex={1} display="flex" flexDirection="column" overflow="hidden">
        {isLoading ? (
          <VStack py={12}>
            <Spinner size="lg" sx={{ color: activeColor }} />
            <Text color={subTextColor} fontSize="sm">{t("music.search.searching")}</Text>
          </VStack>
        ) : !hasAnyResults ? (
          <VStack py={12} spacing={2}>
            <Search size={32} color={subTextColor} />
            <Text color={subTextColor} fontSize="sm">{t("music.search.noResults")}</Text>
          </VStack>
        ) : searchTab === "songs" ? (
          /* ── 单曲标签 ──
             搜索结果可能上千条，原来每条外面还套一层 motion.div（stagger 动画），首屏要一次性
             建出几千个节点 → 卡顿。改走 VirtualList：固定行高 60（SongRow 实际高度），只挂载
             可视区 + overscan 的行；整列 stagger 换成本标签整体淡入，视觉差异可忽略 */
          <motion.div
            key="songs"
            variants={tabContentVariants}
            initial="hidden"
            animate="visible"
            style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}
          >
            {searchResults.length > 0 ? (
              <VirtualList
                items={searchResults}
                itemHeight={60}
                renderItem={renderSearchSongItem}
                getKey={(song, i) => `${song.provider}-${song.id}-${i}`}
                emptyText={t("music.search.noSongs")}
                resetKey={`songs-${searchInput}`}
                scrollbarSx={memoScrollbarSx}
              />
            ) : (
              <VStack py={12} spacing={2}>
                <MusicIcon size={32} color={subTextColor} />
                <Text color={subTextColor} fontSize="sm">{t("music.search.noSongs")}</Text>
              </VStack>
            )}
          </motion.div>
        ) : (
          <AnimatePresence mode="wait">
            <motion.div key={searchTab} variants={tabContentVariants} initial="hidden" animate="visible" exit="exit" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
              <Box flex={1} minH={0} overflowY="auto" overflowX="hidden" sx={memoScrollbarSx}>
            {/* ── 歌单标签 ── */}
            {searchTab === "playlists" && (
              playlistSearchResults.length > 0 ? (
                <motion.div variants={listContainerVariants} initial="hidden" animate="visible" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  {playlistSearchResults.map((pl) => (
                    <motion.div key={`search-pl-${pl.id}`} variants={listItemVariants}>
                      <HStack
                        spacing={3}
                        p={2}
                        borderRadius="lg"
                        cursor="pointer"
                        _hover={{ bg: liquidGlassEnabled ? hoverBg : itemHoverBg }}
                        onClick={() => onSearchPlaylistClick(pl)}
                        transition="background 0.15s"
                      >
                        <ChakraImage
                          src={coverProxyUrl(pl.cover, proxyPort)}
                          alt=""
                          w="3rem"
                          h="3rem"
                          borderRadius="md"
                          objectFit="cover"
                          fallback={<Box w="3rem" h="3rem" borderRadius="md" bg="gray.700" />}
                        />
                        <VStack spacing={0} align="start" flex={1} minW={0}>
                          <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1}>
                            {pl.name}
                          </Text>
                          <Text color={subTextColor} fontSize="xs">
                            {[pl.track_count > 0 ? t("music.count.tracks", { n: pl.track_count }) : "", pl.creator ? `· ${pl.creator}` : ""].filter(Boolean).join(" ")}
                          </Text>
                        </VStack>
                        {loginInfoLoggedIn && pl.provider === "netease" && (
                          <Tooltip label={pl.subscribed ? t("music.playlist.unfavorite") : t("music.playlist.favoritePlaylist")}>
                            <IconButton
                              aria-label={pl.subscribed ? t("music.playlist.unfavorite") : t("music.playlist.favoritePlaylist")}
                              icon={<Heart size={14} fill={pl.subscribed ? "#e53e3e" : "none"} />}
                              size="xs"
                              variant="ghost"
                              onClick={(e) => {
                                e.stopPropagation();
                                onTogglePlaylistSubscribe(pl);
                              }}
                              sx={{
                                color: pl.subscribed ? "#e53e3e" : subTextColor,
                                _hover: { bg: hoverBg },
                                flexShrink: 0,
                              }}
                            />
                          </Tooltip>
                        )}
                        <Tooltip label={t("music.search.viewTracks")}>
                          <IconButton
                            aria-label="Play"
                            icon={<PlayBtn size={14} />}
                            size="xs"
                            variant="ghost"
                            sx={{ color: activeColor, _hover: { bg: hoverBg } }}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSearchPlaylistClick(pl);
                            }}
                          />
                        </Tooltip>
                      </HStack>
                    </motion.div>
                  ))}
                </motion.div>
              ) : (
                <VStack py={12} spacing={2}>
                  <ListMusic size={32} color={subTextColor} />
                  <Text color={subTextColor} fontSize="sm">{t("music.search.noPlaylists")}</Text>
                </VStack>
              )
            )}

            {/* ── 歌手标签 ── */}
            {searchTab === "artists" && (
              artistSearchResults.length > 0 ? (
                <motion.div variants={listContainerVariants} initial="hidden" animate="visible" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  <HStack spacing={3} flexWrap="wrap">
                    {artistSearchResults.map((artist) => (
                      <motion.div key={artist.id || artist.name} variants={listItemVariants} style={{ flex: "1 1 calc(50% - 6px)", minWidth: "140px", maxWidth: "calc(50% - 6px)" }}>
                        <Box
                          as="button"
                          p={3}
                          w="100%"
                          borderRadius="lg"
                          cursor="pointer"
                          onClick={() => onArtistClick(artist)}
                          _hover={{ transform: "scale(1.02)" }}
                          transition="transform 0.15s"
                          bg={liquidGlassEnabled ? "rgba(255,255,255,0.08)" : itemHoverBg}
                          border="1px solid"
                          borderColor="transparent"
                          sx={
                            liquidGlassEnabled
                              ? { backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }
                              : {}
                          }
                        >
                          <VStack spacing={2} align="center">
                            <Box w="3.75rem" h="3.75rem" borderRadius="full" overflow="hidden" flexShrink={0}>
                              <ChakraImage
                                src={coverProxyUrl(artist.pic_url || "", proxyPort)}
                                alt=""
                                w="3.75rem"
                                h="3.75rem"
                                objectFit="cover"
                                fallback={
                                  <Box w="3.75rem" h="3.75rem" bg="gray.700" display="flex" alignItems="center" justifyContent="center">
                                    <User size={28} color={subTextColor} />
                                  </Box>
                                }
                              />
                            </Box>
                            <VStack spacing={0} w="100%">
                              <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1} textAlign="center">
                                {artist.name}
                              </Text>
                              <Text color={subTextColor} fontSize="xs">
                                {artist.music_size != null ? t("music.count.tracks", { n: artist.music_size }) : ""}
                              </Text>
                            </VStack>
                          </VStack>
                        </Box>
                      </motion.div>
                    ))}
                  </HStack>
                  {artistSearchResults.length > 4 && (
                    <HStack justify="center" pt={2}>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={onShowAllArtists}
                        sx={{ color: activeColor, _hover: { bg: hoverBg } }}
                      >
                        {t("music.search.viewAllCountArrow", { n: artistSearchResults.length })}
                      </Button>
                    </HStack>
                  )}
                </motion.div>
              ) : (
                <VStack py={12} spacing={2}>
                  <User size={32} color={subTextColor} />
                  <Text color={subTextColor} fontSize="sm">{t("music.search.noArtists")}</Text>
                </VStack>
              )
            )}
              </Box>
            </motion.div>
          </AnimatePresence>
        )}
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
