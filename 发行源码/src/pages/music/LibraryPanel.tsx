// 自 MusicPageView.tsx 拆出：主视图左侧「我的音乐 / 我的歌单 / 歌单曲目」栏（原内联 JSX 原样搬移）
import { Box, Button, HStack, IconButton, Image as ChakraImage, Input, InputGroup, InputLeftElement, InputRightElement, Progress, Spinner, Text, Tooltip, VStack, useColorModeValue } from "@chakra-ui/react";
import { AlertCircle, ArrowLeft, ChevronRight, FileMusic, FolderOpen, FolderPlus, History, ListMusic, LocateFixed, Music as MusicIcon, Search, Trash2, X } from "lucide-react";
import { motion } from "framer-motion";
import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { VirtualList } from "@/components/VirtualList";
import { useDragScroll } from "@/hooks/use-drag-scroll";
import { useMusicStore } from "@/stores/music-store";
import type { MusicProvider, PlayHistoryEntry, Playlist, Song } from "@/types/music";
import { formatCommentTime } from "./CommentPanel";
import { PlayBtn } from "./PlayerIcons";
import { PlaylistRow } from "./PlaylistRow";
import type { QishuiDepsState } from "./RecommendPanel";
import { listContainerVariants, listItemVariants, scrollbarSx } from "./shared";
import { useTranslation } from "react-i18next";

export interface LibraryPanelProps {
  leftPanelView: "playlists" | "tracks" | "local" | "history";
  setLeftPanelView: Dispatch<SetStateAction<"playlists" | "tracks" | "local" | "history">>;
  isLoggedIn: boolean;
  playbackSource: MusicProvider;
  searchingPlaylist: boolean;
  leftPlaylistMeta: Playlist | null;
  leftPlaylistTracks: Song[];
  rightPlaylistMeta: Playlist | null;
  displayedLeftTracks: Song[];
  handleBackToPlaylists: () => void;
  handlePlayAllLeft: () => void;
  playlistKeyword: string;
  handlePlaylistSearchChange: (value: string) => void;
  leftPlaylistLoadingAll: boolean;
  renderFilteredLeftTrackItem: (song: Song, i: number) => ReactNode;
  renderLeftTrackItem: (song: Song, i: number) => ReactNode;
  loadingLeftTracks: boolean;
  loadMoreLeftPlaylistTracks: () => void;
  localSongs: Song[];
  importingLocal: boolean;
  handleImportLocal: () => void;
  handleImportLocalFolder: () => void;
  handleClearLocalSongs: () => void;
  renderLocalTrackItem: (song: Song, i: number) => ReactNode;
  historyQueueSongs: Song[];
  historyViewList: PlayHistoryEntry[];
  handleClearPlayHistory: () => void;
  renderHistoryRow: (entry: PlayHistoryEntry) => ReactNode;
  playAll: (songs: Song[]) => void;
  playHistoryList: PlayHistoryEntry[];
  openHistoryView: () => void;
  loadingPlaylists: boolean;
  userPlaylists: Playlist[];
  userPlaylistsError: string;
  isOwnPlaylist: (pl: Playlist) => boolean;
  handlePlaylistClick: (pl: Playlist) => void;
  handleTogglePlaylistSubscribe: (pl: Playlist) => void;
  qishuiDeps: QishuiDepsState;
  qishuiNoticeBg: string;
  qishuiNoticeBorder: string;
  proxyPort: number;
  activeColor: string;
  contrastText: string;
  hoverBg: string;
  itemHoverBg: string;
  itemActiveBg: string;
  textColor: string;
  subTextColor: string;
  borderColor: string;
  liquidGlassEnabled: boolean;
  getBorderColor: () => string;
  memoScrollbarSx: ReturnType<typeof scrollbarSx>;
  downloadQishuiDeps: () => void;
}

export function LibraryPanel({
  leftPanelView,
  setLeftPanelView,
  isLoggedIn,
  playbackSource,
  searchingPlaylist,
  leftPlaylistMeta,
  leftPlaylistTracks,
  rightPlaylistMeta,
  displayedLeftTracks,
  handleBackToPlaylists,
  handlePlayAllLeft,
  playlistKeyword,
  handlePlaylistSearchChange,
  leftPlaylistLoadingAll,
  renderFilteredLeftTrackItem,
  renderLeftTrackItem,
  loadingLeftTracks,
  loadMoreLeftPlaylistTracks,
  localSongs,
  importingLocal,
  handleImportLocal,
  handleImportLocalFolder,
  handleClearLocalSongs,
  renderLocalTrackItem,
  historyQueueSongs,
  historyViewList,
  handleClearPlayHistory,
  renderHistoryRow,
  playAll,
  playHistoryList,
  openHistoryView,
  loadingPlaylists,
  userPlaylists,
  userPlaylistsError,
  isOwnPlaylist,
  handlePlaylistClick,
  handleTogglePlaylistSubscribe,
  qishuiDeps,
  qishuiNoticeBg,
  qishuiNoticeBorder,
  proxyPort,
  activeColor,
  contrastText,
  hoverBg,
  itemHoverBg,
  itemActiveBg,
  textColor,
  subTextColor,
  borderColor,
  liquidGlassEnabled,
  getBorderColor,
  memoScrollbarSx,
  downloadQishuiDeps,
}: LibraryPanelProps) {
  const { t } = useTranslation();
  const currentSong = useMusicStore((state) => state.currentSong);
  const [locateRequest, setLocateRequest] = useState(0);
  const playlistScrollRef = useDragScroll<HTMLDivElement>();
  const currentTrackIndex = displayedLeftTracks.findIndex(
    (song) => song.id === currentSong?.id && song.provider === currentSong?.provider,
  );
  const bgValue2 = useColorModeValue(`${activeColor}1a`, `${activeColor}26`);
  const bgValue = useColorModeValue(`${activeColor}1a`, `${activeColor}26`);
  return (
    <LiquidGlassCard p={4} flex={1} display="flex" flexDirection="column" overflow="hidden" minW={0}>
      {leftPanelView === "tracks" ? (
        <>
          {/* 歌单曲目视图 */}
          <HStack spacing={2} mb={3} flexShrink={0}>
            <Tooltip label={t("music.library.backToPlaylists")}>
              <IconButton
                aria-label="Back"
                icon={<ArrowLeft size={16} />}
                size="sm"
                variant="ghost"
                onClick={handleBackToPlaylists}
                sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              />
            </Tooltip>
            <Text fontSize="sm" fontWeight="bold" color={textColor} noOfLines={1}>
              {leftPlaylistMeta?.name || t("music.trackListTitle")}
            </Text>
            <Text color={subTextColor} fontSize="xs" flexShrink={0}>
              {t("music.count.tracksParen", { n: displayedLeftTracks.length })}
            </Text>
            <Box flex={1} />
            {currentTrackIndex >= 0 && (
              <Tooltip label={t("music.locateCurrent")}>
                <IconButton
                  aria-label={t("music.locateCurrent")}
                  icon={<LocateFixed size={14} />}
                  size="sm"
                  variant="ghost"
                  onClick={() => setLocateRequest((value) => value + 1)}
                  sx={{ color: activeColor, _hover: { bg: hoverBg } }}
                />
              </Tooltip>
            )}
            <Button
              size="xs"
              leftIcon={<PlayBtn size={12} />}
              variant="solid"
              bg={activeColor}
              color={contrastText}
              isDisabled={displayedLeftTracks.length === 0}
              _hover={{ opacity: 0.9 }}
              _active={{ transform: "scale(0.97)" }}
              onClick={handlePlayAllLeft}
            >
              {t("music.playAll")}
            </Button>
          </HStack>
          {/* 歌单内搜索：固定于列表上方，不随曲目滚动 */}
          <HStack spacing={2} mb={2} flexShrink={0}>
            <InputGroup size="sm">
              <InputLeftElement pointerEvents="none">
                <Search size={14} style={{ color: subTextColor }} />
              </InputLeftElement>
              <Input
                placeholder={t("music.library.searchInPlaylist")}
                value={playlistKeyword}
                onChange={(e) => handlePlaylistSearchChange(e.target.value)}
                borderRadius="md"
                focusBorderColor={activeColor}
                sx={{
                  bg: liquidGlassEnabled ? itemActiveBg : "transparent",
                  borderColor: liquidGlassEnabled ? getBorderColor() : borderColor,
                  fontSize: "sm",
                }}
              />
              {playlistKeyword !== "" && (
                <InputRightElement width="2rem">
                  <IconButton
                    aria-label={t("music.library.clearSearch")}
                    icon={<X size={14} />}
                    size="xs"
                    variant="ghost"
                    onClick={() => handlePlaylistSearchChange("")}
                    sx={{ color: subTextColor, _hover: { bg: hoverBg } }}
                  />
                </InputRightElement>
              )}
            </InputGroup>
            {leftPlaylistLoadingAll && (
              <HStack spacing={1.5} color={subTextColor} flexShrink={0} pr={1}>
                <Spinner size="xs" sx={{ color: activeColor }} />
                <Text fontSize="xs">{t("music.library.loadingAllTracks")}</Text>
              </HStack>
            )}
          </HStack>
          <VirtualList
            items={displayedLeftTracks}
            itemHeight={60}
            renderItem={searchingPlaylist ? renderFilteredLeftTrackItem : renderLeftTrackItem}
            getKey={(song, i) => `${song.provider}-${song.id}-${i}`}
            loading={loadingLeftTracks}
            loadingText={t("music.loadingTracks")}
            emptyText={searchingPlaylist ? t("music.library.noMatch") : t("music.noTracks")}
            resetKey={leftPlaylistMeta?.id ? `${leftPlaylistMeta.id}|${playlistKeyword}` : playlistKeyword}
            scrollToIndex={currentTrackIndex >= 0 ? currentTrackIndex : undefined}
            locateRequest={`${locateRequest}:${currentTrackIndex}`}
            scrollbarSx={memoScrollbarSx}
            onEndReached={searchingPlaylist ? () => {} : () => loadMoreLeftPlaylistTracks()}
            hasMore={searchingPlaylist ? false : (leftPlaylistMeta?.track_count ?? 0) > leftPlaylistTracks.length}
          />
        </>
      ) : leftPanelView === "local" ? (
        <>
          {/* 本地歌曲视图 */}
          <HStack spacing={2} mb={3} flexShrink={0}>
            <Tooltip label={t("music.library.backToPlaylists")}>
              <IconButton
                aria-label="Back"
                icon={<ArrowLeft size={16} />}
                size="sm"
                variant="ghost"
                onClick={handleBackToPlaylists}
                sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              />
            </Tooltip>
            <Text fontSize="sm" fontWeight="bold" color={textColor} noOfLines={1}>
              {t("music.localMusic")}
            </Text>
            <Text color={subTextColor} fontSize="xs" flexShrink={0}>
              {t("music.count.tracksParen", { n: localSongs.length })}
            </Text>
            <Box flex={1} />
            <Button
              size="xs"
              leftIcon={<PlayBtn size={12} />}
              variant="solid"
              bg={activeColor}
              color={contrastText}
              isDisabled={localSongs.length === 0}
              _hover={{ opacity: 0.9 }}
              _active={{ transform: "scale(0.97)" }}
              onClick={() => playAll(localSongs)}
            >
              {t("music.playAll")}
            </Button>
            <Tooltip label={t("music.import.localSongs")}>
              <IconButton
                aria-label={t("music.import.localSongs")}
                icon={importingLocal ? <Spinner size="xs" /> : <FolderOpen size={15} />}
                size="sm"
                variant="ghost"
                isDisabled={importingLocal}
                onClick={handleImportLocal}
                sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              />
            </Tooltip>
            <Tooltip label={t("music.library.importFolder")}>
              <IconButton
                aria-label={t("music.library.importFolder")}
                icon={importingLocal ? <Spinner size="xs" /> : <FolderPlus size={15} />}
                size="sm"
                variant="ghost"
                isDisabled={importingLocal}
                onClick={handleImportLocalFolder}
                sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              />
            </Tooltip>
            {localSongs.length > 0 && (
              <Tooltip label={t("music.library.clearLocal")}>
                <IconButton
                  aria-label={t("music.library.clearLocal")}
                  icon={<Trash2 size={15} />}
                  size="sm"
                  variant="ghost"
                  onClick={handleClearLocalSongs}
                  sx={{ color: subTextColor, _hover: { bg: hoverBg, color: "#e53e3e" } }}
                />
              </Tooltip>
            )}
          </HStack>
          <VirtualList
            items={localSongs}
            itemHeight={60}
            renderItem={renderLocalTrackItem}
            getKey={(song, i) => `local-${song.id}-${i}`}
            loading={false}
            loadingText={t("home.loading")}
            emptyText={t("music.library.noLocalSongs")}
            resetKey="local"
            scrollbarSx={memoScrollbarSx}
          />
        </>
      ) : leftPanelView === "history" ? (
        <>
          {/* 播放历史视图：跨平台完整播放时间线，行内带平台标签；列表内播放不重排，退出再进才刷新 */}
          <HStack spacing={2} mb={3} flexShrink={0}>
            <Tooltip label={t("music.library.backToPlaylists")}>
              <IconButton
                aria-label="Back"
                icon={<ArrowLeft size={16} />}
                size="sm"
                variant="ghost"
                onClick={handleBackToPlaylists}
                sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              />
            </Tooltip>
            <Text fontSize="sm" fontWeight="bold" color={textColor} noOfLines={1}>
              {t("music.historyTitle")}
            </Text>
            <Text color={subTextColor} fontSize="xs" flexShrink={0}>
              {t("music.count.tracksAndItems", { n: historyQueueSongs.length, m: historyViewList.length })}
            </Text>
            <Box flex={1} />
            <Button
              size="xs"
              leftIcon={<PlayBtn size={12} />}
              variant="solid"
              bg={activeColor}
              color={contrastText}
              isDisabled={historyQueueSongs.length === 0}
              _hover={{ opacity: 0.9 }}
              _active={{ transform: "scale(0.97)" }}
              onClick={() => playAll(historyQueueSongs)}
            >
              {t("music.playAll")}
            </Button>
            {historyViewList.length > 0 && (
              <Tooltip label={t("music.library.clearHistory")}>
                <IconButton
                  aria-label={t("music.library.clearHistory")}
                  icon={<Trash2 size={15} />}
                  size="sm"
                  variant="ghost"
                  onClick={handleClearPlayHistory}
                  sx={{ color: subTextColor, _hover: { bg: hoverBg, color: "#e53e3e" } }}
                />
              </Tooltip>
            )}
          </HStack>
          <VirtualList
            items={historyViewList}
            itemHeight={60}
            renderItem={renderHistoryRow}
            getKey={(entry) => `${entry.song.provider}-${entry.song.id}`}
            loading={false}
            emptyText={t("music.library.emptyHistory")}
            resetKey="history"
            scrollbarSx={memoScrollbarSx}
          />
        </>
      ) : (
        <>
          {/* 顶部：我的音乐（本地导入入口 + 导入按钮，始终显示） */}
          <HStack spacing={2} mb={2} flexShrink={0}>
            <ListMusic size={16} color={activeColor} />
            <Text fontSize="sm" fontWeight="bold" color={textColor} flex={1} noOfLines={1}>
              {t("music.library.myMusic")}
            </Text>
            <Text color={subTextColor} fontSize="xs" flexShrink={0}>
              {t("music.count.tracks", { n: localSongs.length })}
            </Text>
            <Button
              size="xs"
              leftIcon={importingLocal ? <Spinner size="xs" /> : <FolderOpen size={14} />}
              variant="solid"
              flexShrink={0}
              bg={activeColor}
              color={contrastText}
              isLoading={importingLocal}
              loadingText={t("music.library.importing")}
              isDisabled={importingLocal}
              _hover={{ opacity: 0.9 }}
              _active={{ transform: "scale(0.97)" }}
              onClick={handleImportLocal}
            >
              {t("music.library.localImport")}
            </Button>
            <Button
              size="xs"
              leftIcon={importingLocal ? <Spinner size="xs" /> : <FolderPlus size={14} />}
              variant="outline"
              flexShrink={0}
              borderColor={activeColor}
              color={activeColor}
              isLoading={importingLocal}
              loadingText={t("music.library.importing")}
              isDisabled={importingLocal}
              _hover={{ opacity: 0.9 }}
              _active={{ transform: "scale(0.97)" }}
              onClick={handleImportLocalFolder}
            >
              {t("music.library.importFolderBtn")}
            </Button>
          </HStack>
          <Box
            p={2}
            borderRadius="lg"
            cursor="pointer"
            mb={3}
            _hover={{ bg: liquidGlassEnabled ? hoverBg : itemHoverBg }}
            onClick={() => setLeftPanelView("local")}
            transition="background 0.15s"
            flexShrink={0}
          >
            <HStack spacing={3}>
              <Box
                w="2.75rem"
                h="2.75rem"
                borderRadius="md"
                flexShrink={0}
                display="flex"
                alignItems="center"
                justifyContent="center"
                bg={bgValue}
              >
                <FileMusic size={22} color={activeColor} />
              </Box>
              <VStack spacing={0} align="start" flex={1} minW={0}>
                <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1}>
                  {t("music.library.localPlaylists")}
                </Text>
                <Text color={subTextColor} fontSize="xs">
                  {localSongs.length > 0 ? t("music.count.songs", { n: localSongs.length }) : t("music.library.importLocalAudio")}
                </Text>
              </VStack>
              <ChevronRight size={16} color={subTextColor} />
            </HStack>
          </Box>

          {/* 播放历史入口：不依赖登录，本地播放也会记 */}
          <Box
            p={2}
            borderRadius="lg"
            cursor="pointer"
            mb={3}
            _hover={{ bg: liquidGlassEnabled ? hoverBg : itemHoverBg }}
            onClick={openHistoryView}
            transition="background 0.15s"
            flexShrink={0}
          >
            <HStack spacing={3}>
              <Box
                w="2.75rem"
                h="2.75rem"
                borderRadius="md"
                flexShrink={0}
                display="flex"
                alignItems="center"
                justifyContent="center"
                bg={bgValue2}
              >
                <History size={22} color={activeColor} />
              </Box>
              <VStack spacing={0} align="start" flex={1} minW={0}>
                <Text color={textColor} fontSize="sm" fontWeight="medium" noOfLines={1}>
                  {t("music.historyTitle")}
                </Text>
                <Text color={subTextColor} fontSize="xs" noOfLines={1}>
                  {playHistoryList.length > 0
                    ? t("music.library.historyMeta", { n: playHistoryList.length, recent: formatCommentTime(playHistoryList[0].playedAt) })
                    : t("music.library.recordNote")}
                </Text>
              </VStack>
              <ChevronRight size={16} color={subTextColor} />
            </HStack>
          </Box>

          {/* 登录后的歌单列表 */}
          {isLoggedIn ? (
            <>
              {/* 汽水签名依赖缺失引导：需下载 Node 包才能播「听歌模式」与 VIP 全曲 */}
              {playbackSource === "qishui" && qishuiDeps.checked && !qishuiDeps.ready && (
                <Box
                  mb={3}
                  p={3}
                  borderRadius="lg"
                  flexShrink={0}
                  bg={liquidGlassEnabled ? undefined : qishuiNoticeBg}
                  border="1px solid"
                  borderColor={qishuiNoticeBorder}
                >
                  <HStack spacing={2} mb={1}>
                    <AlertCircle size={16} color={activeColor} />
                    <Text fontSize="sm" fontWeight="bold" color={textColor}>
                      {t("music.nodeRequired.title")}
                    </Text>
                  </HStack>
                  <Text fontSize="xs" color={subTextColor} mb={2}>
                    {t("music.nodeRequired.desc")}
                  </Text>
                  {qishuiDeps.downloading ? (
                    <Progress
                      value={qishuiDeps.progress}
                      size="xs"
                      borderRadius="4px"
                      sx={{ "& > div": { background: activeColor } }}
                    />
                  ) : (
                    <Button
                      size="xs"
                      bg={activeColor}
                      color={contrastText}
                      _hover={{ opacity: 0.9 }}
                      onClick={() => downloadQishuiDeps()}
                    >
                      {t("music.nodeRequired.download")}
                    </Button>
                  )}
                  {qishuiDeps.error && (
                    <Text fontSize="2xs" color="red.400" mt={1} wordBreak="break-all">
                      {qishuiDeps.error}
                    </Text>
                  )}
                </Box>
              )}
              <Text fontSize="sm" fontWeight="bold" color={textColor} mb={2} flexShrink={0}>
                {t("music.library.myPlaylists")}
              </Text>
              <Box ref={playlistScrollRef} flex={1} overflowY="auto" sx={memoScrollbarSx}>
                {loadingPlaylists ? (
                  <VStack py={6}><Spinner size="sm" sx={{ color: activeColor }} /></VStack>
                ) : userPlaylists.length > 0 ? (
                  <motion.div variants={listContainerVariants} initial="hidden" animate="visible" style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    {userPlaylists.map((pl) => (
                      <motion.div key={pl.id} variants={listItemVariants}>
                        <PlaylistRow
                          pl={pl}
                          isActive={leftPlaylistMeta?.id === pl.id || rightPlaylistMeta?.id === pl.id}
                          isLoggedIn={!!isLoggedIn}
                          isOwn={isOwnPlaylist(pl)}
                          proxyPort={proxyPort}
                          activeColor={activeColor}
                          hoverBg={hoverBg}
                          itemHoverBg={itemHoverBg}
                          itemActiveBg={itemActiveBg}
                          textColor={textColor}
                          subTextColor={subTextColor}
                          liquidGlassEnabled={liquidGlassEnabled}
                          onPick={handlePlaylistClick}
                          onToggleSubscribe={handleTogglePlaylistSubscribe}
                        />
                      </motion.div>
                    ))}
                  </motion.div>
                ) : (
                  <VStack py={4} spacing={2}>
                    <Text color={subTextColor} fontSize="xs" textAlign="center">
                      {userPlaylistsError ? t("music.library.loadPlaylistsFailed") : t("music.library.noPlaylists")}
                    </Text>
                    {userPlaylistsError ? (
                      <>
                        <Text color={subTextColor} fontSize="2xs" textAlign="center" wordBreak="break-all" px={2}>
                          {userPlaylistsError}
                        </Text>
                        <Button
                          size="xs"
                          variant="ghost"
                          color={activeColor}
                          onClick={() => useMusicStore.getState().openLoginWindow(playbackSource)}
                          alignSelf="center"
                        >
                          {t("music.relogin")}
                        </Button>
                      </>
                    ) : null}
                  </VStack>
                )}
              </Box>
            </>
          ) : (
            <VStack flex={1} spacing={3} justify="center">
              <MusicIcon size={32} color={subTextColor} />
              <Text color={subTextColor} fontSize="sm" textAlign="center">{t("music.library.loginForCloud")}</Text>
            </VStack>
          )}
        </>
      )}
    </LiquidGlassCard>
  );
}
