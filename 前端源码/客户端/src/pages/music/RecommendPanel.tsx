// 自 MusicPageView.tsx 拆出：主视图右侧「搜索 + 推荐」栏（原内联 JSX 原样搬移：推荐歌单/每日推荐/官方榜单/汽水听歌模式）
import { Box, Button, HStack, IconButton, Image as ChakraImage, Progress, SimpleGrid, Text, Tooltip, VStack } from "@chakra-ui/react";
import { asset } from "@/lib/asset-path";
import { ArrowLeft, Music as MusicIcon, Sparkles, TrendingUp } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import type { ReactNode } from "react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { VirtualList } from "@/components/VirtualList";
import { coverProxyUrl } from "@/stores/music-store";
import type { MusicProvider, Playlist, Song } from "@/types/music";
import { PlayBtn } from "./PlayerIcons";
import { PlaylistRow } from "./PlaylistRow";
import { QISHUI_FEED_ICONS, SearchBox, type QishuiFeedMode } from "./SearchPanel";
import { listContainerVariants, listItemVariants, scrollbarSx } from "./shared";

/** 汽水签名依赖状态（与 store 中 qishuiDeps 形状一致） */
export interface QishuiDepsState {
  checked: boolean;
  ready: boolean;
  nodeReady: boolean;
  bdmsReady: boolean;
  nodeSource: string;
  bdmsSource: string;
  downloading: boolean;
  progress: number;
  error: string;
}

export interface RecommendPanelProps {
  /** 当前平台是否已登录 */
  isLoggedIn: boolean;
  handleUnifiedSearch: (input: string) => void;
  handleArtistClick: (artist: import("@/types/music").Artist) => void;
  rightPanelView: "recommendations" | "tracks" | "daily";
  recommendSongs: Song[];
  renderDailyTrackItem: (song: Song, i: number) => ReactNode;
  rightPlaylistMeta: Playlist | null;
  rightPlaylistTracks: Song[];
  loadingRightTracks: boolean;
  renderRightTrackItem: (song: Song, i: number) => ReactNode;
  playbackSource: MusicProvider;
  loadQishuiFeedModes: () => void;
  qishuiFeedModes: QishuiFeedMode[] | null;
  qishuiDeps: QishuiDepsState;
  chartIsGrid: boolean;
  officialCharts: Playlist[];
  dailyRecommendPlaylists: Playlist[];
  leftPlaylistMeta: Playlist | null;
  isOwnPlaylist: (pl: Playlist) => boolean;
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
  memoScrollbarSx: ReturnType<typeof scrollbarSx>;
  playAll: (songs: Song[]) => void;
  handleBackToRecommendations: () => void;
  handleChartClick: (pl: Playlist) => void;
  handleRecPlaylistClick: (pl: Playlist) => void;
  handleDailyRecommendClick: () => void;
  handleTogglePlaylistSubscribe: (pl: Playlist) => void;
  loadMoreRightPlaylistTracks: () => void;
  loadRecommendations: () => void;
  downloadQishuiDeps: () => void;
  playQishuiFeed: (sceneModeId?: number, subQueueType?: string) => void;
}

export function RecommendPanel({
  isLoggedIn,
  handleUnifiedSearch,
  handleArtistClick,
  rightPanelView,
  recommendSongs,
  renderDailyTrackItem,
  rightPlaylistMeta,
  rightPlaylistTracks,
  loadingRightTracks,
  renderRightTrackItem,
  playbackSource,
  loadQishuiFeedModes,
  qishuiFeedModes,
  qishuiDeps,
  chartIsGrid,
  officialCharts,
  dailyRecommendPlaylists,
  leftPlaylistMeta,
  isOwnPlaylist,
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
  memoScrollbarSx,
  playAll,
  handleBackToRecommendations,
  handleChartClick,
  handleRecPlaylistClick,
  handleDailyRecommendClick,
  handleTogglePlaylistSubscribe,
  loadMoreRightPlaylistTracks,
  loadRecommendations,
  downloadQishuiDeps,
  playQishuiFeed,
}: RecommendPanelProps) {
  return (
    <VStack spacing={4} align="stretch" flex={1} minW={0} overflow="hidden">
      {/* 搜索框 — 独立 memo 组件，播放时不会因重渲染而失焦 */}
      <SearchBox
        onUnifiedSearch={handleUnifiedSearch}
        onArtistClick={handleArtistClick}
      />

      {/* 推荐歌单 / 推荐歌单曲目 */}
      <LiquidGlassCard p={4} flex={1} display="flex" flexDirection="column" overflow="hidden">
        {rightPanelView === "daily" ? (
          <>
            {/* 每日推荐曲目视图 */}
            <HStack spacing={2} mb={3} flexShrink={0}>
              <Tooltip label="返回推荐歌单">
                <IconButton
                  aria-label="Back"
                  icon={<ArrowLeft size={16} />}
                  size="sm"
                  variant="ghost"
                  onClick={handleBackToRecommendations}
                  sx={{ color: activeColor, _hover: { bg: hoverBg } }}
                />
              </Tooltip>
              <Text fontSize="sm" fontWeight="bold" color={textColor} noOfLines={1}>
                每日推荐
              </Text>
              <Text color={subTextColor} fontSize="xs" flexShrink={0}>
                ({recommendSongs.length} 首)
              </Text>
              <Box flex={1} />
              <Button
                size="xs"
                leftIcon={<PlayBtn size={12} />}
                variant="solid"
                bg={activeColor}
                color={contrastText}
                isDisabled={recommendSongs.length === 0}
                _hover={{ opacity: 0.9 }}
                _active={{ transform: "scale(0.97)" }}
                onClick={() => playAll(recommendSongs)}
              >
                播放全部
              </Button>
            </HStack>
            <VirtualList
              items={recommendSongs}
              itemHeight={60}
              renderItem={renderDailyTrackItem}
              getKey={(song, i) => `${song.provider}-${song.id}-${i}`}
              loading={false}
              loadingText="加载推荐中..."
              emptyText="每日推荐无法获取（请确认已登录网易云）"
              resetKey="daily"
              scrollbarSx={memoScrollbarSx}
              hasMore={false}
            />
          </>
        ) : rightPanelView === "tracks" ? (
          <>
            {/* 推荐歌单曲目视图 */}
            <HStack spacing={2} mb={3} flexShrink={0}>
              <Tooltip label="返回推荐歌单">
                <IconButton
                  aria-label="Back"
                  icon={<ArrowLeft size={16} />}
                  size="sm"
                  variant="ghost"
                  onClick={handleBackToRecommendations}
                  sx={{ color: activeColor, _hover: { bg: hoverBg } }}
                />
              </Tooltip>
              <Text fontSize="sm" fontWeight="bold" color={textColor} noOfLines={1}>
                {rightPlaylistMeta?.name || "曲目列表"}
              </Text>
              <Text color={subTextColor} fontSize="xs" flexShrink={0}>
                ({rightPlaylistTracks.length} 首)
              </Text>
              <Box flex={1} />
              <Button
                size="xs"
                leftIcon={<PlayBtn size={12} />}
                variant="solid"
                bg={activeColor}
                color={contrastText}
                isDisabled={rightPlaylistTracks.length === 0}
                _hover={{ opacity: 0.9 }}
                _active={{ transform: "scale(0.97)" }}
                onClick={() => playAll(rightPlaylistTracks)}
              >
                播放全部
              </Button>
            </HStack>
            <VirtualList
              items={rightPlaylistTracks}
              itemHeight={60}
              renderItem={renderRightTrackItem}
              getKey={(song, i) => `${song.provider}-${song.id}-${i}`}
              loading={loadingRightTracks}
              loadingText="加载曲目中..."
              emptyText="暂无曲目"
              resetKey={rightPlaylistMeta?.id}
              scrollbarSx={memoScrollbarSx}
              onEndReached={() => loadMoreRightPlaylistTracks()}
              hasMore={(rightPlaylistMeta?.track_count ?? 0) > rightPlaylistTracks.length}
            />
          </>
        ) : playbackSource === "qishui" ? (
          <>
            {/* 汽水无推荐歌单接口：右侧展示官方「听歌模式」，点击即起播推荐流 */}
            <HStack justify="space-between" mb={3} flexShrink={0}>
              <HStack spacing={2}>
                <Sparkles size={16} color={activeColor} />
                <Text fontSize="sm" fontWeight="bold" color={textColor}>
                  听歌模式
                </Text>
              </HStack>
              <Button size="xs" variant="ghost" onClick={loadQishuiFeedModes} sx={{ color: activeColor, _hover: { bg: hoverBg } }}>
                刷新
              </Button>
            </HStack>
            <Box flex={1} overflowY="auto" sx={memoScrollbarSx}>
              {!isLoggedIn ? (
                <VStack py={8} spacing={3}>
                  <MusicIcon size={32} color={subTextColor} />
                  <Text color={subTextColor} fontSize="sm" textAlign="center">登录后查看听歌模式</Text>
                </VStack>
              ) : !qishuiFeedModes || qishuiFeedModes.length === 0 ? (
                <VStack py={8} spacing={3}>
                  <Sparkles size={32} color={subTextColor} />
                  {qishuiDeps.checked && !qishuiDeps.ready ? (
                    <>
                      <Text color={subTextColor} fontSize="sm" textAlign="center">
                        需下载 Node 包后可播放「听歌模式」
                      </Text>
                      {qishuiDeps.downloading ? (
                        <Progress
                          value={qishuiDeps.progress}
                          size="xs"
                          w="7.5rem"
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
                    </>
                  ) : qishuiFeedModes ? (
                    <>
                      <Text color={subTextColor} fontSize="sm" textAlign="center">
                        听歌模式获取失败（可能需要重新登录）
                      </Text>
                      <Button
                        size="xs"
                        variant="ghost"
                        color={activeColor}
                        onClick={loadQishuiFeedModes}
                      >
                        重新加载
                      </Button>
                    </>
                  ) : (
                    <Text color={subTextColor} fontSize="sm">加载听歌模式中…</Text>
                  )}
                </VStack>
              ) : (
                <SimpleGrid columns={4} spacing={2}>
                  {qishuiFeedModes.map((mode, i) => {
                    const ModeIcon = QISHUI_FEED_ICONS[i % QISHUI_FEED_ICONS.length];
                    return (
                      <VStack
                        key={`${mode.block}-${mode.name}-${mode.sceneModeId}`}
                        spacing={1.5}
                        px={1.5}
                        py={3}
                        borderRadius="lg"
                        border="1px solid"
                        borderColor={borderColor}
                        bg="transparent"
                        cursor="pointer"
                        transition="border-color 0.15s, background-color 0.15s"
                        _hover={{ borderColor: `${activeColor}88`, bg: `${activeColor}12` }}
                        onClick={() => playQishuiFeed(mode.sceneModeId, mode.subQueueType)}
                      >
                        {mode.name.includes("抖音") ? (
                          <img loading="lazy" src={asset("/icons/douyin.webp")}
                            alt=""
                            style={{ width: 16, height: 16, objectFit: "contain", display: "block" }}
                            draggable={false}
                           />
                        ) : (
                          <Box color={activeColor} display="flex">
                            <ModeIcon size={16} />
                          </Box>
                        )}
                        <Text
                          color={textColor}
                          fontSize="xs"
                          fontWeight="medium"
                          noOfLines={1}
                          textAlign="center"
                          w="100%"
                        >
                          {mode.name}
                        </Text>
                      </VStack>
                    );
                  })}
                </SimpleGrid>
              )}
            </Box>
          </>
        ) : (
          <>
            {isLoggedIn && playbackSource !== "kugou" && playbackSource !== "qqmusic" && (
              <>
            <HStack justify="space-between" mb={3} flexShrink={0}>
              <HStack spacing={2}>
                <Sparkles size={16} color={activeColor} />
                <Text fontSize="sm" fontWeight="bold" color={textColor}>
                  推荐歌单
                </Text>
              </HStack>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => loadRecommendations()}
                sx={{ color: activeColor, _hover: { bg: hoverBg } }}
              >
                刷新
              </Button>
            </HStack>
              </>
            )}

            {/* 官方榜单 */}
            {isLoggedIn && (
            <VStack spacing={2} align="stretch" mb={2} flexShrink={chartIsGrid ? undefined : 0} flex={chartIsGrid ? 1 : undefined} overflowY={chartIsGrid ? "auto" : undefined} sx={chartIsGrid ? memoScrollbarSx : undefined}>
              <HStack spacing={1.5}>
                <TrendingUp size={13} color={activeColor} />
                <Text fontSize="2xs" fontWeight="bold" color={subTextColor}>官方榜单</Text>
              </HStack>
              {chartIsGrid ? (
                /* 酷狗/QQ: 网格布局铺满面板 */
                <Box>
                  <SimpleGrid columns={3} spacing={2}>
                    {officialCharts.length > 0 ? officialCharts.map((chart) => (
                      <VStack
                        key={chart.id}
                        spacing={0.5}
                        cursor="pointer"
                        onClick={() => playbackSource === "qqmusic" ? handleChartClick(chart) : handleRecPlaylistClick(chart)}
                        _hover={{ transform: "scale(1.04)" }}
                        transition="transform 0.15s"
                      >
                        <Box
                          w="100%"
                          borderRadius="lg"
                          overflow="hidden"
                          sx={{ aspectRatio: "1 / 1" }}
                        >
                          <ChakraImage
                            src={coverProxyUrl(chart.cover, proxyPort)}
                            alt=""
                            w="100%"
                            h="100%"
                            objectFit="cover"
                            fallback={
                              <Box w="100%" h="100%" bg="gray.700" display="flex" alignItems="center" justifyContent="center">
                                <TrendingUp size={14} color={subTextColor} />
                              </Box>
                            }
                          />
                        </Box>
                        <Text color={textColor} fontSize="xs" fontWeight="medium" noOfLines={1} textAlign="center" w="100%">
                          {chart.name}
                        </Text>
                      </VStack>
                    )) : (
                      <>
                        {[0, 1, 2, 3, 4, 5].map((i) => (
                          <Box key={i} borderRadius="lg" bg={itemHoverBg} sx={{ aspectRatio: "1 / 1" }} />
                        ))}
                      </>
                    )}
                  </SimpleGrid>
                </Box>
              ) : (
                /* 网易云: 横向滚动 */
                <HStack spacing={1.5} minW={0} overflowX="auto" sx={memoScrollbarSx}
                  onWheel={(e) => {
                    e.currentTarget.scrollLeft += e.deltaY;
                  }}
                >
                {/* 每日推荐入口（网易云） */}
                {playbackSource === "netease" && (
                  <VStack
                    spacing={0.5}
                    cursor="pointer"
                    minW="3.75rem"
                    maxW="4.375rem"
                    flexShrink={0}
                    onClick={handleDailyRecommendClick}
                    _hover={{ transform: "scale(1.04)" }}
                    transition="transform 0.15s"
                  >
                    <Box
                      w="100%"
                      borderRadius="lg"
                      overflow="hidden"
                      sx={{ aspectRatio: "1 / 1" }}
                    >
                      <Box
                        w="100%"
                        h="100%"
                        bgGradient="linear(135deg, #f6b26b 0%, #e06666 100%)"
                        display="flex"
                        alignItems="center"
                        justifyContent="center"
                      >
                        <Sparkles size={16} color="#fff" />
                      </Box>
                    </Box>
                    <Text color={textColor} fontSize="xs" fontWeight="medium" noOfLines={1} textAlign="center">
                      每日推荐
                    </Text>
                  </VStack>
                )}
                {officialCharts.length > 0 ? officialCharts.map((chart) => (
                  <VStack
                    key={chart.id}
                    spacing={0.5}
                    cursor="pointer"
                    minW="3.75rem"
                    maxW="4.375rem"
                    flexShrink={0}
                    onClick={() => handleChartClick(chart)}
                    _hover={{ transform: "scale(1.04)" }}
                    transition="transform 0.15s"
                  >
                    <Box
                      w="100%"
                      borderRadius="lg"
                      overflow="hidden"
                      sx={{ aspectRatio: "1 / 1" }}
                    >
                      {playbackSource === "migu" ? (
                        /* 咪咕: 榜单无可用封面，直接把榜单名写在主题色渐变卡片上 */
                        <Box
                          w="100%"
                          h="100%"
                          display="flex"
                          alignItems="center"
                          justifyContent="center"
                          p={1}
                          bg={`linear-gradient(160deg, ${activeColor}55 0%, ${activeColor}18 100%)`}
                        >
                          <Text fontSize="2xs" fontWeight="bold" color={textColor} noOfLines={3} textAlign="center" lineHeight="1.25">
                            {chart.name}
                          </Text>
                        </Box>
                      ) : (
                        <ChakraImage
                          src={coverProxyUrl(chart.cover, proxyPort)}
                          alt=""
                          w="100%"
                          h="100%"
                          objectFit="cover"
                          fallback={
                            <Box w="100%" h="100%" bg="gray.700" display="flex" alignItems="center" justifyContent="center">
                              <Text fontSize="lg" fontWeight="bold" color="#fff">{chart.name.slice(0, 1)}</Text>
                            </Box>
                          }
                        />
                      )}
                    </Box>
                    <Text color={textColor} fontSize="xs" fontWeight="medium" noOfLines={1} textAlign="center">
                      {chart.name}
                    </Text>
                  </VStack>
                )) : (
                  <>
                    {[0, 1, 2, 3, 4, 5].map((i) => (
                      <Box key={i} minW="3.75rem" maxW="4.375rem" flexShrink={0} borderRadius="lg" bg={itemHoverBg} sx={{ aspectRatio: "1 / 1" }} />
                    ))}
                  </>
                )}
                </HStack>
              )}
            </VStack>
            )}

            {playbackSource !== "kugou" && playbackSource !== "qqmusic" && (
            <Box flex={1} overflowY="auto" sx={memoScrollbarSx}>
              {!isLoggedIn ? (
                <VStack py={8} spacing={3}>
                  <MusicIcon size={32} color={subTextColor} />
                  <Text color={subTextColor} fontSize="sm" textAlign="center">登录后查看推荐内容</Text>
                </VStack>
              ) : dailyRecommendPlaylists.length === 0 ? (
                <VStack py={8} spacing={3}>
                  <Sparkles size={32} color={subTextColor} />
                  <Text color={subTextColor} fontSize="sm" textAlign="center">点击刷新加载推荐</Text>
                </VStack>
              ) : (
                <motion.div variants={listContainerVariants} initial="hidden" animate="visible" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  {dailyRecommendPlaylists.map((pl) => (
                    <motion.div key={`rec-${pl.id}`} variants={listItemVariants}>
                      <PlaylistRow
                        pl={pl}
                        prefix="rec-"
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
                        onPick={handleRecPlaylistClick}
                        onToggleSubscribe={handleTogglePlaylistSubscribe}
                      />
                    </motion.div>
                  ))}
                </motion.div>
              )}
            </Box>
            )}
          </>
        )}
      </LiquidGlassCard>
    </VStack>
  );
}
