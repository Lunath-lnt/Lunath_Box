// 自 MusicPageView.tsx 拆出：主视图左侧「我的音乐 / 我的歌单 / 歌单曲目」栏（原内联 JSX 原样搬移）
import { Box, Button, HStack, IconButton, Image as ChakraImage, Input, InputGroup, InputLeftElement, InputRightElement, Progress, Spinner, Text, Tooltip, VStack, useColorModeValue } from "@chakra-ui/react";
import { AlertCircle, ArrowLeft, ChevronRight, FileMusic, FolderOpen, FolderPlus, History, ListMusic, Music as MusicIcon, Search, Trash2, X } from "lucide-react";
import { motion } from "framer-motion";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { VirtualList } from "@/components/VirtualList";
import { useMusicStore } from "@/stores/music-store";
import type { MusicProvider, PlayHistoryEntry, Playlist, Song } from "@/types/music";
import { formatCommentTime } from "./CommentPanel";
import { PlayBtn } from "./PlayerIcons";
import { PlaylistRow } from "./PlaylistRow";
import type { QishuiDepsState } from "./RecommendPanel";
import { listContainerVariants, listItemVariants, scrollbarSx } from "./shared";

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
  const bgValue2 = useColorModeValue(`${activeColor}1a`, `${activeColor}26`);
  const bgValue = useColorModeValue(`${activeColor}1a`, `${activeColor}26`);
  return (
    <LiquidGlassCard p={4} flex={1} display="flex" flexDirection="column" overflow="hidden" minW={0}>
      {leftPanelView === "tracks" ? (
        <>
          {/* 歌单曲目视图 */}
          <HStack spacing={2} mb={3} flexShrink={0}>
            <Tooltip label="返回歌单列表">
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
              {leftPlaylistMeta?.name || "曲目列表"}
            </Text>
            <Text color={subTextColor} fontSize="xs" flexShrink={0}>
              ({displayedLeftTracks.length} 首)
            </Text>
            <Box flex={1} />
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
              播放全部
            </Button>
          </HStack>
          {/* 歌单内搜索：固定于列表上方，不随曲目滚动 */}
          <HStack spacing={2} mb={2} flexShrink={0}>
            <InputGroup size="sm">
              <InputLeftElement pointerEvents="none">
                <Search size={14} style={{ color: subTextColor }} />
              </InputLeftElement>
              <Input
                placeholder="搜索歌单内歌曲"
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
                    aria-label="清除歌单内搜索"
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
                <Text fontSize="xs">加载全部曲目中...</Text>
              </HStack>
            )}
          </HStack>
          <VirtualList
            items={displayedLeftTracks}
            itemHeight={60}
            renderItem={searchingPlaylist ? renderFilteredLeftTrackItem : renderLeftTrackItem}
            getKey={(song, i) => `${song.provider}-${song.id}-${i}`}
            loading={loadingLeftTracks}
            loadingText="加载曲目中..."
            emptyText={searchingPlaylist ? "未找到匹配的歌曲" : "暂无曲目"}
            resetKey={leftPlaylistMeta?.id ? `${leftPlaylistMeta.id}|${playlistKeyword}` : playlistKeyword}
            scrollbarSx={memoScrollbarSx}
            onEndReached={searchingPlaylist ? () => {} : () => loadMoreLeftPlaylistTracks()}
            hasMore={searchingPlaylist ? false : (leftPlaylistMeta?.track_count ?? 0) > leftPlaylistTracks.length}
          />
        </>
      ) : leftPanelView === "local" ? (
        <>
          {/* 本地歌曲视图 */}
          <HStack spacing={2} mb={3} flexShrink={0}>
            <Tooltip label="返回歌单列表">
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
              本地音乐
            </Text>
            <Text color={subTextColor} fontSize="xs" flexShrink={0}>
              ({localSongs.length} 首)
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
              播放全部
            </Button>
            <Tooltip label="导入本地歌曲">
              <IconButton
                aria-label="导入本地歌曲"
                icon={importingLocal ? <Spinner size="xs" /> : <FolderOpen size={15} />}
                size="sm"
                variant="ghost"
                isDisabled={importingLocal}
                onClick={handleImportLocal}
                sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              />
            </Tooltip>
            <Tooltip label="导入歌曲文件夹">
              <IconButton
                aria-label="导入歌曲文件夹"
                icon={importingLocal ? <Spinner size="xs" /> : <FolderPlus size={15} />}
                size="sm"
                variant="ghost"
                isDisabled={importingLocal}
                onClick={handleImportLocalFolder}
                sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              />
            </Tooltip>
            {localSongs.length > 0 && (
              <Tooltip label="清空本地音乐">
                <IconButton
                  aria-label="清空本地音乐"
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
            loadingText="加载中..."
            emptyText="暂无本地歌曲，点击右上角导入"
            resetKey="local"
            scrollbarSx={memoScrollbarSx}
          />
        </>
      ) : leftPanelView === "history" ? (
        <>
          {/* 播放历史视图：跨平台完整播放时间线，行内带平台标签；列表内播放不重排，退出再进才刷新 */}
          <HStack spacing={2} mb={3} flexShrink={0}>
            <Tooltip label="返回歌单列表">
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
              播放历史
            </Text>
            <Text color={subTextColor} fontSize="xs" flexShrink={0}>
              ({historyQueueSongs.length} 首 / {historyViewList.length} 条)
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
              播放全部
            </Button>
            {historyViewList.length > 0 && (
              <Tooltip label="清空播放历史">
                <IconButton
                  aria-label="清空播放历史"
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
            emptyText="暂无播放历史，播放歌曲后自动记录"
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
              我的音乐
            </Text>
            <Text color={subTextColor} fontSize="xs" flexShrink={0}>
              {localSongs.length} 首
            </Text>
            <Button
              size="xs"
              leftIcon={importingLocal ? <Spinner size="xs" /> : <FolderOpen size={14} />}
              variant="solid"
              flexShrink={0}
              bg={activeColor}
              color={contrastText}
              isLoading={importingLocal}
              loadingText="导入中..."
              isDisabled={importingLocal}
              _hover={{ opacity: 0.9 }}
              _active={{ transform: "scale(0.97)" }}
              onClick={handleImportLocal}
            >
              本地导入
            </Button>
            <Button
              size="xs"
              leftIcon={importingLocal ? <Spinner size="xs" /> : <FolderPlus size={14} />}
              variant="outline"
              flexShrink={0}
              borderColor={activeColor}
              color={activeColor}
              isLoading={importingLocal}
              loadingText="导入中..."
              isDisabled={importingLocal}
              _hover={{ opacity: 0.9 }}
              _active={{ transform: "scale(0.97)" }}
              onClick={handleImportLocalFolder}
            >
              导入文件夹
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
                  本地导入的歌单
                </Text>
                <Text color={subTextColor} fontSize="xs">
                  {localSongs.length > 0 ? `${localSongs.length} 首歌曲` : "导入本地音频文件"}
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
                  播放历史
                </Text>
                <Text color={subTextColor} fontSize="xs" noOfLines={1}>
                  {playHistoryList.length > 0
                    ? `${playHistoryList.length} 条 · 最近 ${formatCommentTime(playHistoryList[0].playedAt)}`
                    : "播放歌曲后自动记录"}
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
                      当前无法播放
                    </Text>
                  </HStack>
                  <Text fontSize="xs" color={subTextColor} mb={2}>
                    需下载 Node 包（node.exe + bdms.node + metasecml.dll）后才能播放「听歌模式」推荐流与 VIP 全曲；免费歌曲与歌单不受影响。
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
                      下载 Node 包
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
                我的歌单
              </Text>
              <Box flex={1} overflowY="auto" sx={memoScrollbarSx}>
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
                      {userPlaylistsError ? "歌单获取失败" : "暂无歌单"}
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
                          重新登录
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
              <Text color={subTextColor} fontSize="sm" textAlign="center">登录后查看云端歌单</Text>
            </VStack>
          )}
        </>
      )}
    </LiquidGlassCard>
  );
}
