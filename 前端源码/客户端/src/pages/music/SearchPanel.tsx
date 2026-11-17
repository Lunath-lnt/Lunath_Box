// 自 MusicPage.tsx 拆出：搜索平台切换器与搜索框组件
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { asset } from "@/lib/asset-path";
import { Box, Button, HStack, IconButton, Input, InputGroup, InputLeftElement, Text, Tooltip, VStack, useColorModeValue } from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { AudioWaveform, Disc3, Music as MusicIcon, Search, Sparkles, TrendingUp, Waves, X } from "lucide-react";
import { useMusicStore } from "@/stores/music-store";
import type { Artist, MusicProvider, Song } from "@/types/music";
import { useBackground } from "@/contexts/background-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { AnimatePresence, motion } from "framer-motion";
import { listContainerVariants, listItemVariants, dropdownVariants } from "./shared";
import { SongRow } from "./SongRows";

// ═══════════════════════════════════════════════
// SearchProviderSwitcher — 搜索结果多平台切换器
// 显示各平台（带登录状态圆点），点击切换搜索来源（歌曲/歌单/歌手）
// ═══════════════════════════════════════════════
export const SEARCH_PROVIDERS: { id: MusicProvider; name: string; logo: string }[] = [
  { id: "netease", name: "网易云", logo: asset("/music-providers/wyy.webp") },
  { id: "kugou", name: "酷狗", logo: asset("/music-providers/kugou.webp") },
  { id: "qqmusic", name: "QQ音乐", logo: asset("/music-providers/qqmusic.webp") },
  { id: "migu", name: "咪咕", logo: asset("/music-providers/migu.webp") },
  { id: "qishui", name: "汽水", logo: asset("/music-providers/qishui.webp") },
];

/** 汽水「听歌模式」条目，对应 Rust 端 qishui_feed_modes 的返回结构 */
export interface QishuiFeedMode {
  name: string;
  block: string;
  sceneModeId: number;
  subQueueType: string;
}

/** 听歌模式卡片图标：按顺序循环取用，官方接口不给封面样式 */
export const QISHUI_FEED_ICONS = [Sparkles, Disc3, Waves, TrendingUp, AudioWaveform, MusicIcon];

export function SearchProviderSwitcher({ onSwitch }: { onSwitch?: (provider: MusicProvider) => void }) {
  const searchProvider = useMusicStore((s) => s.searchProvider);
  const loginInfos = useMusicStore((s) => s.loginInfos);
  const { liquidGlassEnabled, liquidGlassBlur } = useBackground();
  const { getActiveColor, getContrastTextColor } = useThemeColor();

  const activeColor = getActiveColor();
  const contrastText = getContrastTextColor();
  // 模糊立即生效
  const effectiveBlur = liquidGlassEnabled ? liquidGlassBlur : 0;
  const glassTransition = "background 0.45s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.45s cubic-bezier(0.4, 0, 0.2, 1)";
  // 未开启液态玻璃：不透明背景（hover 用不透明色，不透明不透视）
  const plainBg = useColorModeValue("#ffffff", "#1a1a1a");
  const plainHoverBg = useColorModeValue("#f0f0f0", "#2a2a2a");
  const plainBorder = useColorModeValue("gray.200", "#333333");
  // 开启液态玻璃：半透明背景，hover 时提高不透明度（更实，不透明）
  const glassBg = useColorModeValue("rgba(255,255,255,0.25)", "rgba(0,0,0,0.25)");
  const glassHoverBg = useColorModeValue("rgba(255,255,255,0.35)", "rgba(0,0,0,0.35)");
  const glassBorder = useColorModeValue("rgba(255,255,255,0.25)", "rgba(255,255,255,0.12)");
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#a0a0a0");

  // 已登录平台排在前面，未登录排后面（组内保持原有顺序）
  const sortedProviders = useMemo(() => {
    return [...SEARCH_PROVIDERS].sort((a, b) => {
      const la = loginInfos[a.id]?.logged_in ? 0 : 1;
      const lb = loginInfos[b.id]?.logged_in ? 0 : 1;
      return la - lb;
    });
  }, [loginInfos]);

  return (
    <HStack spacing={2} flexShrink={0} flexWrap="wrap">
      {sortedProviders.map((p) => {
        const active = searchProvider === p.id;
        const loggedIn = !!loginInfos[p.id]?.logged_in;
        // 未登录平台不可搜索（当前激活来源除外，保持可点以便重新搜索）
        const disabled = !loggedIn && !active;
        return (
          <Tooltip
            key={p.id}
            label={
              loggedIn
                ? `${p.name} · 已登录`
                : active
                  ? `${p.name} · 未登录（当前搜索来源）`
                  : `${p.name} · 未登录，登录后可搜索`
            }
          >
            <Button
              size="sm"
              isDisabled={disabled}
              onClick={() => {
                if (disabled) return;
                useMusicStore.getState().setSearchProvider(p.id);
                onSwitch?.(p.id);
              }}
              leftIcon={
                <Box position="relative" display="flex" alignItems="center" flexShrink={0}>
                  <Box
                    w="1.125rem"
                    h="1.125rem"
                    borderRadius="4px"
                    overflow="hidden"
                    flexShrink={0}
                    bg="white"
                    display="flex"
                    alignItems="center"
                    justifyContent="center"
                  >
                    <img
                      src={p.logo}
                      alt=""
                      style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                      draggable={false}
                    />
                  </Box>
                  {/* 登录状态圆点：绿=已登录，灰=未登录 */}
                  <Box
                    position="absolute"
                    right="-3px"
                    bottom="-3px"
                    w="0.5625rem"
                    h="0.5625rem"
                    borderRadius="full"
                    border="2px solid"
                    borderColor={active ? activeColor : (liquidGlassEnabled ? glassBg : plainBg)}
                    bg={loggedIn ? "#38a169" : "#a0a0a0"}
                  />
                </Box>
              }
              sx={{
                bg: active
                  ? activeColor
                  : (liquidGlassEnabled ? glassBg : plainBg),
                color: active ? contrastText : textColor,
                border: "1px solid",
                borderColor: active ? activeColor : (liquidGlassEnabled ? glassBorder : plainBorder),
                fontWeight: active ? "bold" : "normal",
                backdropFilter: liquidGlassEnabled ? `blur(${effectiveBlur}px) saturate(1.3)` : undefined,
                WebkitBackdropFilter: liquidGlassEnabled ? `blur(${effectiveBlur}px) saturate(1.3)` : undefined,
                transition: glassTransition,
                opacity: disabled ? 0.45 : 1,
                cursor: disabled ? "not-allowed" : "pointer",
                // hover 不透明：未开启玻璃用不透明色；开启玻璃提高不透明度
                _hover: disabled
                  ? {}
                  : active
                    ? { bg: activeColor, filter: "brightness(0.9)" }
                    : { bg: liquidGlassEnabled ? glassHoverBg : plainHoverBg, borderColor: activeColor },
              }}
              borderRadius="lg"
            >
              {p.name}
            </Button>
          </Tooltip>
        );
      })}
      {/* 当前搜索来源提示 */}
      <Text fontSize="xs" color={subTextColor} flexShrink={0}>
        搜索结果来源：{SEARCH_PROVIDERS.find((p) => p.id === searchProvider)?.name}
      </Text>
    </HStack>
  );
}

// ═══════════════════════════════════════════════
// SearchBox — 独立 memo 组件，管理搜索状态
// 不订阅 currentTime/duration，播放时不会重渲染
// ═══════════════════════════════════════════════

// ── 搜索历史（localStorage 持久化，最新在前，去重，最多 10 条）──
export const SEARCH_HISTORY_KEY = "music_search_history";
export const SEARCH_HISTORY_MAX = 10;
export function loadSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr)
      ? arr.filter((x) => typeof x === "string").slice(0, SEARCH_HISTORY_MAX)
      : [];
  } catch {
    return [];
  }
}
export function saveSearchHistory(list: string[]) {
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list.slice(0, SEARCH_HISTORY_MAX)));
  } catch {
    /* 忽略存储异常 */
  }
}
export function addSearchHistory(keyword: string, list: string[]): string[] {
  const v = keyword.trim();
  if (!v) return list;
  return [v, ...list.filter((k) => k !== v)].slice(0, SEARCH_HISTORY_MAX);
}

export interface SearchBoxProps {
  onUnifiedSearch: (searchInput: string) => void;
  onArtistClick?: (artist: Artist) => void;
}

export const SearchBox = memo(function SearchBox({
  onUnifiedSearch,
  onArtistClick,
}: SearchBoxProps) {
  // ── 非受控 input：用 ref 跟踪值，不使用 value prop ──
  // 这样即使组件重渲染，input 也不会丢失焦点
  const inputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef("");
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 订阅 searching + likedSongIds，让爱心状态实时更新；不订阅 currentTime/duration
  const likedSongIds = useMusicStore((s) => s.likedSongIds);
  const searching = useMusicStore((s) => s.searching);
  const searchingArtists = useMusicStore((s) => s.searchingArtists);

  const [showSearchDropdown, setShowSearchDropdown] = useState(false);
  const [dropdownResults, setDropdownResults] = useState<Song[]>([]);
  // 搜索历史：localStorage 持久化；输入为空时聚焦显示
  const [searchHistory, setSearchHistory] = useState<string[]>(loadSearchHistory);
  const [showHistory, setShowHistory] = useState(false);

  // actions 是稳定的
  const storeActionsRef = useRef(useMusicStore.getState());
  const storeActions = storeActionsRef.current;
  const showToast = useDynamicIsland("music");

  const { liquidGlassEnabled } = useBackground();
  const { getActiveColor, getHoverColor, getContrastTextColor, getBorderColor } = useThemeColor();

  const activeColor = getActiveColor();
  const contrastText = getContrastTextColor();
  const hoverBg = getHoverColor(false);
  const themeBorder = getBorderColor();

  const bgColor = useColorModeValue("white", "#111111");
  const borderColor = useColorModeValue("gray.200", "#333333");
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#ffffff");
  const itemHoverBg = useColorModeValue("gray.50", "rgba(255,255,255,0.05)");
  const itemActiveBg = useColorModeValue(`${activeColor}22`, "rgba(255,255,255,0.08)");
  const dropdownBg = useColorModeValue("white", "#1a1a1a");
  const glassInputBg = useColorModeValue("rgba(255,255,255,0.15)", "rgba(0,0,0,0.25)");
  const dropdownBorder = useColorModeValue("gray.200", "#333333");

  // 点击外部关闭搜索下拉/历史
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setShowSearchDropdown(false);
        setShowHistory(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  // 卸载时清理 debounce 定时器，防止回调操作已卸载组件
  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, []);

  // ── 搜索：边输入边出预览（debounce 300ms）──
  // 非受控：直接从 input ref 读取值，不触发 setState
  const handleInputChange = useCallback((value: string) => {
    searchInputRef.current = value;
    // 输入清空时显示历史，非空时隐藏历史
    setShowHistory(!value.trim());
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!value.trim()) {
      setDropdownResults([]);
      setShowSearchDropdown(false);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      await storeActions.search(value);
      const results = useMusicStore.getState().searchResults;
      setDropdownResults(results);
      setShowSearchDropdown(true);
    }, 300);
  }, [storeActions]);

  // ── 统一搜索（回车/搜索按钮/历史项共用）：搜歌曲+歌单+歌手，并记录搜索历史 ──
  const runUnifiedSearch = useCallback((value: string) => {
    const v = value.trim();
    if (!v) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    // 记录历史（去重置顶）
    setSearchHistory((prev) => {
      const next = addSearchHistory(v, prev);
      saveSearchHistory(next);
      return next;
    });
    setShowHistory(false);
    Promise.all([
      storeActions.search(v),
      storeActions.searchArtists(v),
      storeActions.searchPlaylists(v),
    ]).then(() => {
      onUnifiedSearch(v);
      setShowSearchDropdown(false);
    });
  }, [storeActions, onUnifiedSearch]);

  // ── 历史交互：点击搜索 / 删除单条 / 清除全部 ──
  const handleHistorySelect = useCallback((kw: string) => {
    searchInputRef.current = kw;
    if (inputRef.current) inputRef.current.value = kw;
    runUnifiedSearch(kw);
  }, [runUnifiedSearch]);

  const removeHistoryItem = useCallback((kw: string) => {
    setSearchHistory((prev) => {
      const next = prev.filter((k) => k !== kw);
      saveSearchHistory(next);
      return next;
    });
  }, []);

  const clearSearchHistory = useCallback(() => {
    setSearchHistory([]);
    saveSearchHistory([]);
  }, []);

  // 为了让 Input 有稳定的 onChange handler（防止失焦），将它提取为 useCallback
  const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    handleInputChange(e.currentTarget.value);
  }, [handleInputChange]);

  // ── 回车：统一搜索，同时搜歌曲、歌单和歌手 ──
  const handleSearchEnter = useCallback(() => {
    runUnifiedSearch(searchInputRef.current);
  }, [runUnifiedSearch]);

  // ── 搜索按钮：统一搜索 ──
  const handleSearchButtonClick = useCallback(() => {
    runUnifiedSearch(searchInputRef.current);
  }, [runUnifiedSearch]);

  // ── 回调函数（稳定引用）──
  const onPlay = useCallback((song: Song) => {
    // 默认播放队列只包含这一首歌
    useMusicStore.getState().playSong(song, [song]);
  }, []);
  const onAddToQueue = useCallback((song: Song) => {
    const added = useMusicStore.getState().appendToQueue([song]);
    showToast(
      added > 0
        ? { title: "已添加到播放队列", status: "success", duration: 1500 }
        : { title: "歌曲已在播放队列中", status: "info", duration: 1500 },
    );
  }, []);
  const onTogglePlay = useCallback(() => {
    useMusicStore.getState().togglePlay();
  }, []);
  const onToggleLike = useCallback((songId: string) => {
    useMusicStore.getState().toggleLike(songId);
  }, []);

  // ── 渲染歌曲行 ──
  const renderSongRow = useCallback((song: Song, index: number) => {
    const state = useMusicStore.getState();
    return (
      <SongRow
        key={`${song.provider}-${song.id}-${index}`}
        song={song}
        index={index}
        isCurrent={state.currentSong?.id === song.id}
        isPlaying={state.isPlaying}
        isLiked={likedSongIds.has(song.id)}
        isLoggedIn={!!state.loginInfo?.logged_in}
        proxyPort={state.proxyPort}
        activeColor={activeColor}
        hoverBg={hoverBg}
        itemHoverBg={itemHoverBg}
        itemActiveBg={itemActiveBg}
        textColor={textColor}
        subTextColor={subTextColor}
        liquidGlassEnabled={liquidGlassEnabled}
        onPlay={onPlay}
        onAddToQueue={onAddToQueue}
        onTogglePlay={onTogglePlay}
        onToggleLike={onToggleLike}
        onArtistClick={onArtistClick}
      />
    );
  }, [likedSongIds, activeColor, hoverBg, itemHoverBg, itemActiveBg, textColor, subTextColor, liquidGlassEnabled, onPlay, onAddToQueue, onTogglePlay, onToggleLike, onArtistClick]);

  return (
    <Box ref={searchBoxRef} position="relative" flexShrink={0}>
      <motion.div
        initial={{ opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: "easeOut" }}
        style={{ position: "relative", zIndex: 31 }}
      >
      <HStack spacing={2}>
        <InputGroup size="md">
          <InputLeftElement pointerEvents="none">
            <Search size={16} color={subTextColor} />
          </InputLeftElement>
          {/* 非受控 input：不使用 value prop，用 ref 跟踪值 */}
          {/* 这样即使组件因任何原因重渲染，input 焦点也不会丢失 */}
          <Input
            ref={inputRef}
            placeholder="搜索歌曲和歌手... (回车查看全部)"
            defaultValue=""
            onChange={handleSearchChange}
            onFocus={() => setShowHistory(true)}
            onKeyDown={(e) => e.key === "Enter" && handleSearchEnter()}
            bg={liquidGlassEnabled ? glassInputBg : bgColor}
            borderColor={liquidGlassEnabled ? themeBorder : borderColor}
            borderRadius="xl"
            transition="border-color 0.2s, box-shadow 0.2s"
            _focus={{ borderColor: activeColor, boxShadow: `0 0 0 2px ${activeColor}33, 0 0 0 1px ${activeColor}` }}
          />
          {/* 搜索历史下拉：输入为空且聚焦时显示；宽度=输入框（不延伸至搜索按钮） */}
          <AnimatePresence>
            {showHistory && searchHistory.length > 0 && !searchInputRef.current.trim() && (
              <motion.div
                key="search-history"
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.15 }}
                style={{
                  padding: "6px",
                  position: "absolute",
                  top: "44px",
                  left: 0,
                  right: 0,
                  zIndex: 30,
                  maxHeight: "280px",
                  overflowY: "auto",
                  background: dropdownBg,
                  borderRadius: "0.5rem",
                  boxShadow: "0 4px 16px rgba(0,0,0,0.2)",
                }}
              >
                <HStack justify="space-between" px={2} py={1}>
                  <Text fontSize="xs" color={subTextColor} fontWeight="semibold">搜索历史</Text>
                  <Button size="xs" variant="ghost" color="red.400" onClick={clearSearchHistory} _hover={{ color: "red.300", bg: "rgba(255,0,0,0.08)" }}>
                    全部清除
                  </Button>
                </HStack>
                <VStack spacing={0} align="stretch">
                  {searchHistory.map((kw, i) => (
                    <HStack
                      key={kw}
                      spacing={1}
                      px={2}
                      py={1.5}
                      borderRadius="md"
                      cursor="pointer"
                      onClick={() => handleHistorySelect(kw)}
                      _hover={{ bg: itemHoverBg }}
                    >
                      <Text fontSize="xs" color={subTextColor} w={5} textAlign="left" flexShrink={0}>{i + 1}.</Text>
                      <Text fontSize="sm" color={textColor} flex={1} noOfLines={1}>{kw}</Text>
                      <IconButton
                        size="xs"
                        variant="ghost"
                        aria-label="删除搜索历史"
                        icon={<X size={12} />}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeHistoryItem(kw);
                        }}
                        _hover={{ bg: "transparent", color: "red.400" }}
                      />
                    </HStack>
                  ))}
                </VStack>
              </motion.div>
            )}
          </AnimatePresence>
        </InputGroup>
        <Button
          leftIcon={<Search size={16} />}
          onClick={handleSearchButtonClick}
          isLoading={searching || searchingArtists}
          size="md"
          borderRadius="xl"
          flexShrink={0}
          sx={{
            bg: activeColor,
            color: contrastText,
            _hover: { bg: activeColor, filter: "brightness(0.9)" },
            _active: { bg: activeColor, filter: "brightness(0.8)" },
          }}
        >
          搜索
        </Button>
      </HStack>
      </motion.div>

      {/* 搜索下拉预览 */}
      <AnimatePresence>
        {showSearchDropdown && dropdownResults.length > 0 && (
          <motion.div
            key="search-dropdown"
            initial="hidden"
            animate="visible"
            exit="exit"
            variants={dropdownVariants}
            style={{
              padding: "8px",
              position: "absolute",
              top: "50px",
              left: 0,
              right: 0,
              zIndex: 30,
              maxHeight: "320px",
              overflowY: "auto",
              background: dropdownBg,
              borderRadius: "0.5rem",
              boxShadow: "0 4px 16px rgba(0,0,0,0.2)",
            }}
          >
            <motion.div
              variants={listContainerVariants}
              initial="hidden"
              animate="visible"
              style={{ display: "flex", flexDirection: "column", gap: "4px" }}
            >
              {dropdownResults.slice(0, 6).map((song, i) => (
                <motion.div key={`${song.provider}-${song.id}-${i}`} variants={listItemVariants}>
                  {renderSongRow(song, i)}
                </motion.div>
              ))}
              <motion.div variants={listItemVariants}>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const val = searchInputRef.current;
                    Promise.all([
                      storeActions.search(val),
                      storeActions.searchArtists(val),
                      storeActions.searchPlaylists(val),
                    ]).then(() => {
                      onUnifiedSearch(val);
                      setShowSearchDropdown(false);
                    });
                  }}
                  sx={{ color: activeColor, _hover: { bg: hoverBg } }}
                >
                  查看全部 ({dropdownResults.length})
                </Button>
              </motion.div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </Box>
  );
});
