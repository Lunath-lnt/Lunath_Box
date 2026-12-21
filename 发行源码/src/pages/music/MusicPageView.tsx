// 自 MusicPage.tsx 拆出：音乐页面主组件（原 MusicPage 主函数原样搬移，结构与逻辑不变）
import { listContainerVariants, listItemVariants, tabContentVariants, scrollbarSx, rangeSliderSx, sliderBgStyle } from "./shared";
import { PlayBtn, PauseIcon } from "./PlayerIcons";
import { formatCommentTime } from "./CommentPanel";
import { ExpandedPlayer } from "./ExpandedPlayer";
import { formatTime, PlayerBar } from "./PlayerBar";
import { SongRow, LocalSongRow, HistorySongRow } from "./SongRows";
import { PlaylistRow } from "./PlaylistRow";
import { ArtistAlbumRow, ArtistMvRow } from "./ArtistDetailRows";
import { FullArtistList } from "./FullArtistList";
import { MvPlayer } from "./MvPlayer";
import { UnifiedSearchView } from "./UnifiedSearchView";
import { ArtistDetailContent } from "./ArtistDetailContent";
import { RecommendPanel } from "./RecommendPanel";
import { LibraryPanel } from "./LibraryPanel";
import { PlayQueueDrawer } from "./PlayQueueDrawer";
import { QishuiFeedMode, QISHUI_FEED_ICONS, SearchProviderSwitcher, SearchBox } from "./SearchPanel";
import { useEffect, useRef, useState, useCallback, useMemo, memo, lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

import { useLocation } from "react-router-dom";
import { useAppStartup } from "@/contexts/app-startup-context";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import {
  Box,
  VStack,
  HStack,
  Input,
  InputGroup,
  InputLeftElement,
  InputRightElement,
  Button,
  Text,
  Spinner,
  useColorModeValue,
  IconButton,
  Tooltip,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Image as ChakraImage,
  Heading,
  Portal,
  Fade,
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverBody,
  Switch,
  SimpleGrid,
  Progress,
  Drawer,
  DrawerOverlay,
  DrawerContent,
  DrawerBody,
} from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import {
  Search,
  Volume2,
  VolumeX,
  ListMusic,
  Repeat,
  Repeat1,
  Shuffle,
  Music as MusicIcon,
  Heart,
  ArrowLeft,
  Sparkles,
  ChevronDown,
  MonitorSpeaker,
  Settings,
  User,
  MicVocal,
  Palette,
  Droplets,
  TrendingUp,
  Film,
  MessageCircle,
  Send,
  Disc3,
  Info,
  ChevronRight,
  X,
  Maximize2,
  Minimize2,
  Trash2,
  FolderOpen,
  FolderPlus,
  FileMusic,
  HeartPulse,
  ListPlus,
  GripVertical,
  Waves,
  AudioWaveform,
  Aperture,
  Image as ImageIcon,
  AlertCircle,
  History,
  Timer,
} from "lucide-react";
import { useMusicStore, coverProxyUrl, stopTimeSync } from "@/stores/music-store";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import type { Song, Playlist, Artist, MusicComment, Album, Mv, MusicProvider, PlayHistoryEntry } from "@/types/music";
import { MusicLoginSection } from "@/components/MusicLoginSection";
import { useBackground } from "@/contexts/background-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { buildKaraokeLines } from "@/lib/karaoke-lyrics";
import { KaraokeLyricsView } from "@/components/KaraokeLyricsView";
import { ImmersiveLyricsView, ImmersiveRippleField } from "@/components/ImmersiveLyricsView";
import { VinylDisc } from "@/components/VinylDisc";
import { CustomColorPicker } from "@/components/special/custom-color-picker";
import { hexToHsv, hsvToHex } from "@/lib/color-utils";
import { VirtualList } from "@/components/VirtualList";
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { DesktopLyricsSettingsModal } from "@/components/DesktopLyricsSettingsModal";
import { useCoverColor, useCoverEdgeColor } from "@/hooks/use-cover-color";
import { isOverlayOpen } from "@/hooks/use-esc-back";
import {
  isEditableShortcutTarget,
  isInteractiveShortcutTarget,
  resolveMusicShortcut,
} from "@/lib/music-shortcuts";
import { motion, AnimatePresence } from "framer-motion";
import { useTranslation } from "react-i18next";
// ═══════════════════════════════════════════════
// Main MusicPage
// ═══════════════════════════════════════════════
export default function MusicPage() {
  const { t } = useTranslation();
  const borderColorValue = useColorModeValue("gray.200", "rgba(255,255,255,0.12)");
  const bgValue = useColorModeValue("gray.100", "rgba(255,255,255,0.08)");
  const artistTabActiveBgValue = useColorModeValue("white", "rgba(255,255,255,0.1)");
  const artistTabBarBgValue = useColorModeValue("gray.100", "rgba(255,255,255,0.04)");
  // ── 使用独立选择器，每个字段用 Object.is 比较 ──
  // 比 useShallow 更可靠：播放时 timeupdate 只改 currentTime，
  // 这些选择器都不会触发重渲染
  const currentSong = useMusicStore((s) => s.currentSong);
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const searchResults = useMusicStore((s) => s.searchResults);
  const userPlaylists = useMusicStore((s) => s.userPlaylists);
  const localSongs = useMusicStore((s) => s.localSongs);
  // 持久化播放历史（最近在前）：左侧「播放历史」入口卡片与列表共用
  const playHistoryList = useMusicStore((s) => s.playHistoryList);
  const importingLocal = useMusicStore((s) => s.importingLocal);
  const leftPlaylistTracks = useMusicStore((s) => s.leftPlaylistTracks);
  const leftPlaylistMeta = useMusicStore((s) => s.leftPlaylistMeta);
  const rightPlaylistTracks = useMusicStore((s) => s.rightPlaylistTracks);
  const rightPlaylistMeta = useMusicStore((s) => s.rightPlaylistMeta);
  const likedSongIds = useMusicStore((s) => s.likedSongIds);
  const dailyRecommendPlaylists = useMusicStore((s) => s.dailyRecommendPlaylists);
  const recommendSongs = useMusicStore((s) => s.recommendSongs);
  const loginInfo = useMusicStore((s) => s.loginInfo);
  const playbackSource = useMusicStore((s) => s.playbackSource);
  const searchProvider = useMusicStore((s) => s.searchProvider);

  const providerName = useMemo(() => {
    const map: Record<string, string> = {
      netease: "网易云音乐",
      kugou: "酷狗音乐",
      qqmusic: "QQ 音乐",
      migu: "咪咕音乐",
      qishui: "汽水音乐",
    };
    return map[playbackSource] ?? playbackSource;
  }, [playbackSource]);
  const searching = useMusicStore((s) => s.searching);
  const loadingPlaylists = useMusicStore((s) => s.loadingPlaylists);
  const userPlaylistsError = useMusicStore((s) => s.userPlaylistsError);
  const loadingLeftTracks = useMusicStore((s) => s.loadingLeftTracks);
  const leftPlaylistLoadingAll = useMusicStore((s) => s.leftPlaylistLoadingAll);
  const loadingRightTracks = useMusicStore((s) => s.loadingRightTracks);
  const proxyPort = useMusicStore((s) => s.proxyPort);
  const artistSearchResults = useMusicStore((s) => s.artistSearchResults);
  const artistSongs = useMusicStore((s) => s.artistSongs);
  const selectedArtist = useMusicStore((s) => s.selectedArtist);
  const searchingArtists = useMusicStore((s) => s.searchingArtists);
  const loadingArtistSongs = useMusicStore((s) => s.loadingArtistSongs);
  const artistDetail = useMusicStore((s) => s.artistDetail);
  const artistAlbums = useMusicStore((s) => s.artistAlbums);
  const artistMvs = useMusicStore((s) => s.artistMvs);
  const albumDetailSongs = useMusicStore((s) => s.albumDetailSongs);
  const albumDetailMeta = useMusicStore((s) => s.albumDetailMeta);
  const loadingArtistDetail = useMusicStore((s) => s.loadingArtistDetail);
  const loadingArtistAlbums = useMusicStore((s) => s.loadingArtistAlbums);
  const loadingArtistMvs = useMusicStore((s) => s.loadingArtistMvs);
  const loadingAlbumDetail = useMusicStore((s) => s.loadingAlbumDetail);
  const playlistSearchResults = useMusicStore((s) => s.playlistSearchResults);
  const searchingPlaylists = useMusicStore((s) => s.searchingPlaylists);
  const musicToast = useMusicStore((s) => s.musicToast);

  const toast = useDynamicIsland("music");

  // 监听 musicToast 变化，弹出提示
  useEffect(() => {
    if (musicToast) {
      toast({
        title: musicToast.message,
        status: musicToast.type,
        duration: 3000,
        isClosable: true,
      });
      useMusicStore.setState({ musicToast: null });
    }
  }, [musicToast, toast]);

  // actions 是稳定的，用 useRef 只获取一次，避免每次渲染重新创建导致 useCallback 失效
  const storeActionsRef = useRef(useMusicStore.getState());
  const storeActions = storeActionsRef.current;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [viewMode, setViewMode] = useState<"main" | "unifiedSearch" | "fullArtistList" | "artistDetail">("main");
  const [searchInput, setSearchInput] = useState("");
  const [searchTab, setSearchTab] = useState<"songs" | "playlists" | "artists">("songs");
  const previousViewRef = useRef<typeof viewMode>("main");
  const [leftPanelView, setLeftPanelView] = useState<"playlists" | "tracks" | "local" | "history">("playlists");
  const [rightPanelView, setRightPanelView] = useState<"recommendations" | "tracks" | "daily">("recommendations");
  // 左侧「我的歌单」曲目视图的歌单内搜索关键词（空 = 不筛选）
  const [playlistKeyword, setPlaylistKeyword] = useState("");
  const [expandedPlayer, setExpandedPlayer] = useState(false);
  const [artistTab, setArtistTab] = useState<"songs" | "albums" | "mvs" | "info">("songs");
  const [expandedAlbum, setExpandedAlbum] = useState<Album | null>(null);
  const [playingMv, setPlayingMv] = useState<Mv | null>(null);
  const [mvUrl, setMvUrl] = useState("");
  const [mvLoading, setMvLoading] = useState(false);
  const mvVideoRef = useRef<HTMLVideoElement | null>(null);
  const mvPlayerRef = useRef<HTMLDivElement | null>(null);
  const mvCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // MV 打开前内部歌曲是否在播放：关闭 MV 时按原状态恢复，保证 MV 与内部音频互斥
  const mvInternalWasPlayingRef = useRef(false);
  const [mvClosing, setMvClosing] = useState(false);
  const [mvIsPlaying, setMvIsPlaying] = useState(false);
  const [mvCurrentTime, setMvCurrentTime] = useState(0);
  const [mvDuration, setMvDuration] = useState(0);
  const [mvVolume, setMvVolume] = useState(() => {
    try {
      const saved = localStorage.getItem("lunathbox-mv-volume");
      const num = saved ? parseFloat(saved) : NaN;
      return isNaN(num) ? 1 : Math.min(1, Math.max(0, num));
    } catch {
      return 1;
    }
  });
  // MV 音量条展开状态 — 仅悬停音量按钮/音量条本身时展开，移开后自动收缩
  const [mvVolumeOpen, setMvVolumeOpen] = useState(false);
  const mvVolumeCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const openMvVolume = useCallback(() => {
    if (mvVolumeCloseTimerRef.current) {
      clearTimeout(mvVolumeCloseTimerRef.current);
      mvVolumeCloseTimerRef.current = null;
    }
    setMvVolumeOpen(true);
  }, []);

  const scheduleCloseMvVolume = useCallback(() => {
    if (mvVolumeCloseTimerRef.current) {
      clearTimeout(mvVolumeCloseTimerRef.current);
    }
    mvVolumeCloseTimerRef.current = setTimeout(() => {
      setMvVolumeOpen(false);
      mvVolumeCloseTimerRef.current = null;
    }, 120);
  }, []);

  // 卸载时清理定时器
  useEffect(() => {
    return () => {
      if (mvVolumeCloseTimerRef.current) {
        clearTimeout(mvVolumeCloseTimerRef.current);
      }
    };
  }, []);

  // 音量变化时持久化，重进/重开播放器后保持用户设置
  useEffect(() => {
    try {
      localStorage.setItem("lunathbox-mv-volume", String(mvVolume));
    } catch {}
    if (mvVideoRef.current) {
      mvVideoRef.current.volume = mvVolume;
    }
     
  }, [mvVolume]);

  const closeMvPlayer = useCallback(() => {
    if (mvClosing) return;
    setMvClosing(true);
    mvCloseTimerRef.current = setTimeout(() => {
      setPlayingMv(null);
      setMvUrl("");
      setMvIsPlaying(false);
      setMvClosing(false);
      // MV 关闭后恢复内部歌曲原先的播放状态（原本未播放则保持暂停）
      if (mvInternalWasPlayingRef.current) {
        mvInternalWasPlayingRef.current = false;
        const st = useMusicStore.getState();
        if (st.currentSong && st.audioRef) void st.togglePlay();
      }
    }, 300);
  }, [mvClosing]);

  // 搜索结果中展开的歌单
  const [searchExpandedPlaylist, setSearchExpandedPlaylist] = useState<Playlist | null>(null);
  const [searchExpandedTracks, setSearchExpandedTracks] = useState<Song[]>([]);
  const [searchLoadingExpanded, setSearchLoadingExpanded] = useState(false);

  const officialCharts = useMusicStore((s) => s.officialCharts);

  const { liquidGlassEnabled } = useBackground();
  const { getActiveColor, getHoverColor, getContrastTextColor, getBorderColor } = useThemeColor();

  const activeColor = getActiveColor();
  const contrastText = getContrastTextColor();
  const hoverBg = getHoverColor(false);

  const borderColor = useColorModeValue("gray.200", "#333333");
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const adaptiveTitle = useAdaptiveTextColor();
  const subTextColor = useColorModeValue("gray.500", "#ffffff");
  const itemHoverBg = useColorModeValue("gray.50", "rgba(255,255,255,0.05)");
  const itemActiveBg = useColorModeValue(`${activeColor}22`, "rgba(255,255,255,0.08)");
  const dropdownBg = useColorModeValue("white", "#1a1a1a");

  // 汽水引导条配色（签名依赖缺失提示）
  const qishuiNoticeBg = useColorModeValue(`${activeColor}0d`, `${activeColor}1a`);
  const qishuiNoticeBorder = useColorModeValue(`${activeColor}33`, `${activeColor}55`);

  // memoize scrollbarSx，避免每次渲染创建新对象导致子组件不必要重渲染
  const memoScrollbarSx = useMemo(() => scrollbarSx(activeColor), [activeColor]);

  useEffect(() => {
    const storeState = useMusicStore.getState();
    const audio = storeState.audioRef ?? new Audio();
    const isExisting = !!storeState.audioRef;

    // CORS 模式加载音频（createMediaElementSource 频谱依赖）；preload=metadata 防预缓冲整首
    if (!audio.crossOrigin) audio.crossOrigin = "anonymous";
    if (audio.preload !== "metadata") audio.preload = "metadata";

    audioRef.current = audio;
    storeActions.setAudioRef(audio);

    if (!isExisting) {
      audio.addEventListener("ended", () => {
        const st = useMusicStore.getState();
        // 「播完当前停止」：本曲结束即收工，不再推进队列
        if (st.sleepAfterTrack) {
          st.finishAfterTrack();
          return;
        }
        st.nextTrack();
      });

      let recovering = false;
      // 同一首歌的自愈只允许一次：坏地址会 error → 重新取址 → error 死循环，
      // 汽水杯一次就是整首下载 + Node 解密，必须掐住。
      let recoveredSongId = "";
      audio.addEventListener("error", async () => {
        if (recovering) return;
        const state = useMusicStore.getState();
        if (!state.currentSong || !state.isPlaying) return;
        const songKey = `${state.currentSong.provider}-${state.currentSong.id}`;
        if (recoveredSongId === songKey) return;
        recoveredSongId = songKey;
        recovering = true;
        const savedTime = audio.currentTime;
        try {
          await state.playSong(state.currentSong);
          audio.currentTime = savedTime;
        } catch {}
        recovering = false;
      });
      // 真正播起来了就放开自愈额度，避免长会话里同首歌再也拿不到重试机会
      audio.addEventListener("playing", () => {
        recoveredSongId = "";
      });
    }

    const initAndResume = async () => {
      await storeActions.init();
      const state = useMusicStore.getState();
      if (state.currentSong && !isExisting) {
        state.playSong(state.currentSong);
      }
    };
    initAndResume();

    return () => {
      // 离开页面不暂停 — Audio 留在 store 中继续播放
      // 停止桌面歌词时间同步定时器，避免 100ms 间隔的空转
      stopTimeSync();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 音乐页内快捷键：输入框/按钮焦点、弹窗和 MV 播放时让位，避免抢占原生键盘行为。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const state = useMusicStore.getState();
      const action = resolveMusicShortcut({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        isComposing: event.isComposing,
        defaultPrevented: event.defaultPrevented,
        editableTarget: isEditableShortcutTarget(event.target),
        interactiveTarget: isInteractiveShortcutTarget(event.target),
        overlayOpen: isOverlayOpen(),
        hasSong: Boolean(state.currentSong && state.audioRef),
        mediaPlaying: Boolean(playingMv),
      });
      if (!action) return;
      event.preventDefault();

      switch (action.type) {
        case "toggle-play":
          void state.togglePlay();
          break;
        case "toggle-mute":
          state.toggleMute();
          break;
        case "prev":
          state.prevTrack();
          break;
        case "next":
          state.nextTrack();
          break;
        case "seek": {
          const audio = state.audioRef;
          if (!audio) break;
          const rawDuration = audio.duration;
          const max =
            Number.isFinite(rawDuration) && rawDuration > 0
              ? rawDuration
              : Number.POSITIVE_INFINITY;
          const target = Math.min(
            max,
            Math.max(0, audio.currentTime + action.deltaSeconds),
          );
          state.seekTo(target);
          break;
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [playingMv]);

  // 自动加载推荐歌单（登录后且无推荐数据时）
  useEffect(() => {
    if (loginInfo?.logged_in && dailyRecommendPlaylists.length === 0) {
      storeActions.loadRecommendations();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loginInfo?.logged_in]);

  // 汽水：进入汽水源后探测签名依赖（Node 包）并拉取「听歌模式」列表
  const qishuiDeps = useMusicStore((s) => s.qishuiDeps);
  // null = 尚未请求；数组 = 已请求（空数组说明接口失败或无模式，据此结束 loading 态）
  const [qishuiFeedModes, setQishuiFeedModes] = useState<QishuiFeedMode[] | null>(null);
  const loadQishuiFeedModes = useCallback(() => {
    setQishuiFeedModes(null);
    invoke<QishuiFeedMode[]>("qishui_feed_modes")
      .then((modes) => setQishuiFeedModes(modes ?? []))
      .catch((e) => {
        console.error("qishui_feed_modes failed:", e);
        setQishuiFeedModes([]);
      });
  }, []);
  useEffect(() => {
    if (playbackSource !== "qishui" || !loginInfo?.logged_in) return;
    void storeActions.checkQishuiDeps(true);
    if (qishuiFeedModes) return;
    loadQishuiFeedModes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackSource, loginInfo?.logged_in]);

  const handleBack = useCallback(() => {
    if (viewMode === "artistDetail") {
      setViewMode(previousViewRef.current);
    } else {
      setViewMode("main");
      storeActions.clearArtistState();
    }
  }, [viewMode, storeActions]);

  const handleBackToMain = useCallback(() => {
    setViewMode("main");
    storeActions.clearArtistState();
  }, [storeActions]);

  // 展开播放器时加载歌词
  const handleExpandPlayer = useCallback(() => {
    const song = useMusicStore.getState().currentSong;
    if (song) {
      useMusicStore.getState().loadLyricsForSong(song);
    }
    setExpandedPlayer(true);
  }, []);

  const handleCloseExpandedPlayer = useCallback(() => {
    setExpandedPlayer(false);
  }, []);

  // 关闭播放（底部播放条 × 按钮）后清空歌曲：同步收起展开播放器与 MV 播放器，避免残留空壳
  useEffect(() => {
    if (!currentSong) {
      if (expandedPlayer) setExpandedPlayer(false);
      if (playingMv) {
        setPlayingMv(null);
        setMvUrl("");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSong]);

  // 灵动岛「打开播放器」按钮：携带 expandPlayer 标记跳转到此页，自动展开全屏播放器
  const location = useLocation();
  useEffect(() => {
    const shouldExpand = (location.state as { expandPlayer?: boolean } | null)?.expandPlayer;
    if (shouldExpand) handleExpandPlayer();
  }, [location.state, handleExpandPlayer]);

  // 统一搜索：进入综合搜索结果页
  const handleUnifiedSearch = useCallback((input: string) => {
    setSearchInput(input);
    setSearchExpandedPlaylist(null);
    setSearchExpandedTracks([]);
    setViewMode("unifiedSearch");
  }, []);

  // 切换搜索平台：换源后立即用当前关键词重新搜索（歌曲/歌单/歌手）
  const handleSearchProviderChange = useCallback((_provider: MusicProvider) => {
    const kw = searchInput;
    if (!kw) return;
    setSearchExpandedPlaylist(null);
    setSearchExpandedTracks([]);
    Promise.all([
      storeActions.search(kw),
      storeActions.searchArtists(kw),
      storeActions.searchPlaylists(kw),
    ]);
  }, [searchInput, storeActions]);

  // 从统一搜索进入全部歌手列表
  const handleShowAllArtists = useCallback(() => {
    setViewMode("fullArtistList");
  }, []);

  // 从全部歌手列表返回统一搜索
  const handleBackToUnifiedSearch = useCallback(() => {
    setViewMode("unifiedSearch");
  }, []);

  // 点击歌手卡片进入歌手详情
  const handleArtistClick = useCallback((artist: Artist) => {
    previousViewRef.current = viewMode;
    const patched = { ...artist };
    useMusicStore.setState({ selectedArtist: patched });
    const artistId = patched.mid || patched.id || "";
    // 歌手来源：优先歌手自带 provider（搜索时已回填），兜底当前搜索平台/播放源
    const artistProvider = (patched.provider as MusicProvider) || searchProvider || playbackSource;
    storeActions.loadArtistSongs(artistId);
    setViewMode("artistDetail");
    // 网易云歌手扩展: 简介/专辑/MV
    if (artistProvider === "netease" && artistId) {
      storeActions.loadArtistDetail(artistId);
      storeActions.loadArtistAlbums(artistId);
      storeActions.loadArtistMvs(artistId);
    }
    // 歌手可能没有头像（从歌曲卡片进入时），按来源异步搜索补齐
    if (!patched.pic_url && patched.name) {
      const cmd =
        artistProvider === "kugou" ? "kugou_artist_search"
          : artistProvider === "qqmusic" ? "qq_artist_search"
          : artistProvider === "qishui" ? "qishui_search_artists"
          : "music_artist_search";
      invoke<Artist[]>(cmd, { keywords: patched.name, limit: 10 }).then((results) => {
        if (!results?.length) return;
        // 各来源候选项命中方式不同：netease/kugou 用 id，qq 搜索项不带 id 需用 mid；名称精确匹配为辅
        const match =
          results.find((a) =>
            (a.id != null && a.id === patched.id) ||
            (a.mid != null && a.mid === patched.mid) ||
            (patched.name && a.name === patched.name)) ??
          results.find((a) => a.pic_url) ?? // 兜底：取首个带头像的结果
          results[0];
        if (match?.pic_url) {
          useMusicStore.setState({ selectedArtist: { ...patched, pic_url: match.pic_url } });
        }
      }).catch(() => {});
    }
  }, [storeActions, viewMode, playbackSource, searchProvider]);

// ── 我的歌单点击：在左侧面板切换到曲目视图 ──
const handlePlaylistClick = useCallback((pl: Playlist) => {
storeActions.loadLeftPlaylistTracks(pl.id);
setLeftPanelView("tracks");
setRightPanelView("recommendations");
setPlaylistKeyword("");
}, [storeActions]);

  const handleBackToPlaylists = useCallback(() => {
    setLeftPanelView("playlists");
    setPlaylistKeyword("");
  }, []);

  // ── 本地导入歌曲 ──
  const handleImportLocal = useCallback(async () => {
    try {
      const selected = await open({
        multiple: true,
        title: t("music.import.localSongs"),
        filters: [
          {
            name: t("music.import.audioFiles"),
            extensions: ["mp3", "wav", "ogg", "m4a", "flac", "aac", "opus", "wma", "aiff", "ape", "oga"],
          },
        ],
      });
      if (!selected) return;
      const paths = (Array.isArray(selected) ? selected : [selected]).filter((p): p is string => typeof p === "string");
      if (paths.length === 0) return;
      const result = await storeActions.importLocalSongs(paths);
      if (result.count > 0) {
        const noCover = result.noCoverCount > 0
          ? t("music.import.noCoverSuffix", { n: result.noCoverCount })
          : "";
        toast({
          title: t("audioEq.importSuccess"),
          description: t("music.import.importedCount", { n: result.count, noCover }),
          status: "success",
          duration: 3000,
          isClosable: true,
        });
        setLeftPanelView("local");
      } else {
        toast({ title: t("audioEq.importFailed"), description: t("music.import.noAudio"), status: "warning", duration: 2500, isClosable: true });
      }
    } catch (e) {
      console.error("Import local music error:", e);
      toast({ title: t("audioEq.importFailed"), description: String(e) || t("music.import.openFileFailed"), status: "error", duration: 2500, isClosable: true });
    }
  }, [storeActions, toast]);

  // ── 导入本地歌曲文件夹（递归） ──
  const handleImportLocalFolder = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: t("music.import.localSongsFolder"),
      });
      if (!selected) return;
      const folder = Array.isArray(selected) ? selected[0] : selected;
      if (!folder) return;
      const result = await storeActions.importLocalFolder(folder);
      if (result.count > 0) {
        const noCover = result.noCoverCount > 0
          ? t("music.import.noCoverSuffix", { n: result.noCoverCount })
          : "";
        toast({
          title: t("audioEq.importSuccess"),
          description: t("music.import.importedFolderCount", { n: result.count, noCover }),
          status: "success",
          duration: 3000,
          isClosable: true,
        });
        setLeftPanelView("local");
      } else {
        toast({ title: t("audioEq.importFailed"), description: t("music.import.noAudioInFolder"), status: "warning", duration: 2500, isClosable: true });
      }
    } catch (e) {
      console.error("Import local music folder error:", e);
      toast({ title: t("audioEq.importFailed"), description: String(e) || t("music.import.openFolderFailed"), status: "error", duration: 2500, isClosable: true });
    }
  }, [storeActions, toast]);

  // ── 点击本地歌曲：播放 ──
  const handleLocalPlay = useCallback((song: Song) => {
    // 默认播放队列只包含这一首歌
    storeActions.playSong(song, [song]);
  }, [storeActions]);

  // ── 播放全部：整张列表进入播放队列并从第一首播放 ──
  const playAll = useCallback((songs: Song[]) => {
    if (songs.length === 0) return;
    useMusicStore.getState().playSong(songs[0], songs);
  }, []);

  // 左侧歌单「播放全部」：立即用已加载曲目开播，剩余曲目后台续载追加进队列
  const handlePlayAllLeft = useCallback(() => {
    const st = useMusicStore.getState();
    if (st.leftPlaylistTracks.length === 0) return;
    const total = st.leftPlaylistMeta?.track_count ?? st.leftPlaylistTracks.length;
    useMusicStore.getState().playSong(st.leftPlaylistTracks[0], st.leftPlaylistTracks);
    // 未加载完则后台拉全（loadAll 会按条件把新页同步追加进播放队列）
    if (st.leftPlaylistTracks.length < total) {
      void st.loadAllLeftPlaylistTracks();
    }
  }, []);

  const handleRemoveLocalSong = useCallback((id: string) => {
    storeActions.removeLocalSong(id);
  }, [storeActions]);

  const handleClearLocalSongs = useCallback(() => {
    storeActions.clearLocalSongs();
  }, [storeActions]);

  // ── 播放历史 ──
  /**
   * 视图用「进入时快照」渲染，不直接读 store：列表里点歌播放会实时重排 store（置顶 + 刷新时间），
   * 直接订阅会让正在看的行突然跳到顶部、时间变成「刚刚」；快照保证退出再进才刷新。
   * （store 的 playHistoryList 仍给入口卡片显示条数/最近时间，那边不在列表视图内，实时无干扰）
   */
  const [historyViewList, setHistoryViewList] = useState<PlayHistoryEntry[]>([]);

  const openHistoryView = useCallback(() => {
    setHistoryViewList(useMusicStore.getState().playHistoryList);
    setLeftPanelView("history");
  }, []);

  /**
   * 快照已按 provider+id 去重（同平台同曲只一条），这里再走一遍防御性去重，
   * 保证旧数据下也不会把重复条目当播放队列（会让 playSong 的 findIndex 命中错位）
   */
  const historyQueueSongs = useMemo(() => {
    const seen = new Set<string>();
    const list: Song[] = [];
    for (const entry of historyViewList) {
      const key = `${entry.song.provider}-${entry.song.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(entry.song);
    }
    return list;
  }, [historyViewList]);

  const handlePlayHistorySong = useCallback(
    (song: Song) => {
      void useMusicStore.getState().playSong(song, historyQueueSongs);
    },
    [historyQueueSongs]
  );

  const handleRemoveHistoryEntry = useCallback(
    (provider: string, id: string) => {
      // store 按平台+歌曲 id 删（快照下标已与 store 不一致，不能按下标删）；快照同步去掉才能立即见效果
      storeActions.removePlayHistoryEntry(provider, id);
      setHistoryViewList((prev) =>
        prev.filter((e) => !(e.song.provider === provider && e.song.id === id))
      );
    },
    [storeActions]
  );

  const handleClearPlayHistory = useCallback(() => {
    void storeActions.clearPlayHistoryList();
    setHistoryViewList([]);
    toast({ title: t("music.history.cleared"), status: "info", duration: 1500 });
  }, [storeActions, toast]);

// ── 推荐歌单点击：在右侧面板切换到曲目视图 ──
const handleRecPlaylistClick = useCallback((pl: Playlist) => {
storeActions.loadRightPlaylistTracks(pl.id);
setRightPanelView("tracks");
}, [storeActions]);

// ── 官方榜单点击：QQ/咪咕榜单走榜单歌曲接口，其他平台走歌单歌曲接口 ──
const handleChartClick = useCallback((pl: Playlist) => {
  useMusicStore.setState({ rightPlaylistMeta: pl });
  setRightPanelView("tracks");
  if (playbackSource === "qqmusic" || playbackSource === "migu") {
    storeActions.loadRightRankTracks(pl.id);
  } else {
    storeActions.loadRightPlaylistTracks(pl.id);
  }
}, [playbackSource, storeActions]);

// 榜单平铺：酷狗/QQ 用网格铺满面板，网易云/咪咕保持横向滚动小卡片
const chartIsGrid = playbackSource === "kugou" || playbackSource === "qqmusic";

  const handleBackToRecommendations = useCallback(() => {
    setRightPanelView("recommendations");
  }, []);

  // ── 每日推荐入口：切换右侧面板到每日推荐歌曲列表 ──
  const handleDailyRecommendClick = useCallback(() => {
    setRightPanelView("daily");
  }, []);

  // ── 收藏/取消收藏歌单 ──
  const handleTogglePlaylistSubscribe = useCallback((pl: Playlist) => {
    useMusicStore.getState().togglePlaylistSubscribe(pl.id, pl.subscribed);
  }, []);

  // ── 搜索结果中点击歌单：在搜索页内加载曲目 ──
  const handleSearchPlaylistClick = useCallback(async (pl: Playlist) => {
    setSearchExpandedPlaylist(pl);
    setSearchExpandedTracks([]);
    setSearchLoadingExpanded(true);
    try {
      const cmd = pl.provider === "kugou" ? "kugou_playlist_tracks"
        : pl.provider === "qqmusic" ? "qq_playlist_tracks"
        : pl.provider === "migu" ? "migu_playlist_tracks"
        : pl.provider === "qishui" ? "qishui_playlist_tracks"
        : "music_playlist_tracks";
      const result = await invoke<[Playlist, Song[]]>(cmd, { id: pl.id });
      setSearchExpandedTracks(result[1]);
    } catch {
      setSearchExpandedTracks([]);
    } finally {
      setSearchLoadingExpanded(false);
    }
  }, []);

  // 判断是否为用户自建歌单（在我的歌单里且 subscribed=false）
  const isOwnPlaylist = useCallback((pl: Playlist) => {
    return userPlaylists.some((p) => p.id === pl.id && !p.subscribed);
  }, [userPlaylists]);

  // ── 回调函数 ──
  const onPlay = useCallback((song: Song) => {
    // 默认播放队列只包含这一首歌
    useMusicStore.getState().playSong(song, [song]);
  }, []);
  const onAddToQueue = useCallback((song: Song) => {
    const added = useMusicStore.getState().appendToQueue([song]);
    toast(
      added > 0
        ? { title: t("music.queue.added"), status: "success", duration: 1500 }
        : { title: t("music.queue.exists"), status: "info", duration: 1500 },
    );
  }, []);
  const onTogglePlay = useCallback(() => {
    useMusicStore.getState().togglePlay();
  }, []);
  const onToggleLike = useCallback((songId: string) => {
    useMusicStore.getState().toggleLike(songId);
  }, []);

  // ── 渲染歌曲行 ──
  // queue 可选：传入时点击该行会把整个列表作为播放队列（整体进队，而不是只播单曲）；
  // 不传则走默认单曲播放（onPlay）
  const renderSongRow = useCallback((song: Song, index: number, queue?: Song[]) => (
    <SongRow
      key={`${song.provider}-${song.id}-${index}`}
      song={song}
      index={index}
      isCurrent={currentSong?.id === song.id}
      isPlaying={isPlaying}
      isLiked={likedSongIds.has(song.id)}
      isLoggedIn={!!loginInfo?.logged_in}
      proxyPort={proxyPort}
      activeColor={activeColor}
      hoverBg={hoverBg}
      itemHoverBg={itemHoverBg}
      itemActiveBg={itemActiveBg}
      textColor={textColor}
      subTextColor={subTextColor}
      liquidGlassEnabled={liquidGlassEnabled}
      onPlay={queue ? (s) => { void useMusicStore.getState().playSong(s, queue); } : onPlay}
      onAddToQueue={onAddToQueue}
      onTogglePlay={onTogglePlay}
      onToggleLike={onToggleLike}
      onArtistClick={handleArtistClick}
    />
  ), [currentSong, isPlaying, likedSongIds, loginInfo, proxyPort, activeColor, hoverBg, itemHoverBg, itemActiveBg, textColor, subTextColor, liquidGlassEnabled, onPlay, onAddToQueue, onTogglePlay, onToggleLike, handleArtistClick]);

  // VirtualList renderItem 回调（useCallback 稳定引用，避免 VirtualList memo 失效）
  // 点某一首时把整张列表作为播放队列
  const renderArtistSongItem = useCallback(
    (song: Song, i: number) => renderSongRow(song, i, artistSongs),
    [renderSongRow, artistSongs]
  );
  const renderAlbumSongItem = useCallback(
    (song: Song, i: number) => renderSongRow(song, i, albumDetailSongs),
    [renderSongRow, albumDetailSongs]
  );

  // 左侧「我的歌单」曲目：歌单内搜索。输入关键词时先把歌单全部曲目拉齐，再按歌名/歌手筛选（忽略大小写）
  const displayedLeftTracks = useMemo(() => {
    const kw = playlistKeyword.trim().toLowerCase();
    if (!kw) return leftPlaylistTracks;
    return leftPlaylistTracks.filter(
      (s) => s.name.toLowerCase().includes(kw) || (s.artist || "").toLowerCase().includes(kw)
    );
  }, [playlistKeyword, leftPlaylistTracks]);

  // 歌单内搜索框输入：更新关键词；若非空且歌单未加载完，则触发一次性加载全部剩余曲目
  const handlePlaylistSearchChange = useCallback((value: string) => {
    setPlaylistKeyword(value);
    const st = useMusicStore.getState();
    const kw = value.trim();
    if (kw && st.leftPlaylistMeta
      && st.leftPlaylistTracks.length < (st.leftPlaylistMeta.track_count ?? 0)
      && !st.leftPlaylistLoadingAll) {
      // fire-and-forget：加载完成后 leftPlaylistTracks 更新会驱动 displayedLeftTracks 重新筛选
      void storeActions.loadAllLeftPlaylistTracks();
    }
  }, [storeActions]);

  const renderFilteredLeftTrackItem = useCallback(
    (song: Song, i: number) => renderSongRow(song, i, displayedLeftTracks),
    [renderSongRow, displayedLeftTracks]
  );

  const searchingPlaylist = playlistKeyword.trim() !== "";
  // 左侧歌单点击单曲：把当前歌单（含筛选结果）整体作为播放队列
  const renderLeftTrackItem = useCallback(
    (song: Song, i: number) => renderSongRow(song, i, displayedLeftTracks),
    [renderSongRow, displayedLeftTracks]
  );
  const renderRightTrackItem = useCallback(
    (song: Song, i: number) => renderSongRow(song, i, rightPlaylistTracks),
    [renderSongRow, rightPlaylistTracks]
  );
  const renderDailyTrackItem = useCallback(
    (song: Song, i: number) => renderSongRow(song, i, recommendSongs),
    [renderSongRow, recommendSongs]
  );

  // 本地导入歌曲行渲染
  const renderLocalTrackItem = useCallback(
    (song: Song, _i: number) => (
      <LocalSongRow
        song={song}
        isCurrent={currentSong?.id === song.id}
        isPlaying={isPlaying}
        proxyPort={proxyPort}
        activeColor={activeColor}
        hoverBg={hoverBg}
        itemHoverBg={itemHoverBg}
        itemActiveBg={itemActiveBg}
        textColor={textColor}
        subTextColor={subTextColor}
        liquidGlassEnabled={liquidGlassEnabled}
        onPlay={handleLocalPlay}
        onAddToQueue={onAddToQueue}
        onTogglePlay={onTogglePlay}
        onRemove={handleRemoveLocalSong}
      />
    ),
    [currentSong, isPlaying, proxyPort, activeColor, hoverBg, itemHoverBg, itemActiveBg, textColor, subTextColor, liquidGlassEnabled, handleLocalPlay, onAddToQueue, onTogglePlay, handleRemoveLocalSong]
  );

  // 播放历史行渲染：数据是进入视图时的快照，列表内播歌不会重排/刷时间；删除按 provider+id 定位
  const renderHistoryRow = useCallback(
    (entry: PlayHistoryEntry) => (
      <HistorySongRow
        entry={entry}
        isCurrent={currentSong?.id === entry.song.id && currentSong?.provider === entry.song.provider}
        isPlaying={isPlaying}
        proxyPort={proxyPort}
        activeColor={activeColor}
        hoverBg={hoverBg}
        itemHoverBg={itemHoverBg}
        itemActiveBg={itemActiveBg}
        textColor={textColor}
        subTextColor={subTextColor}
        liquidGlassEnabled={liquidGlassEnabled}
        onPlay={handlePlayHistorySong}
        onAddToQueue={onAddToQueue}
        onTogglePlay={onTogglePlay}
        onRemove={handleRemoveHistoryEntry}
      />
    ),
    [currentSong, isPlaying, proxyPort, activeColor, hoverBg, itemHoverBg, itemActiveBg, textColor, subTextColor, liquidGlassEnabled, handlePlayHistorySong, onAddToQueue, onTogglePlay, handleRemoveHistoryEntry]
  );

  // ═══════════════════════════════════════════════
  // 歌手详情视图
  // ═══════════════════════════════════════════════
  if (viewMode === "artistDetail") {
    const artistTabBarBg = artistTabBarBgValue;
    const artistTabActiveBg = artistTabActiveBgValue;

    const renderAlbumItem = (album: Album) => (
      <ArtistAlbumRow
        key={album.id}
        album={album}
        onOpen={(a) => {
          setExpandedAlbum(a);
          storeActions.loadAlbumDetail(a.id);
        }}
        itemHoverBg={itemHoverBg}
        textColor={textColor}
        subTextColor={subTextColor}
        proxyPort={proxyPort}
      />
    );

    const handlePlayMv = async (mv: Mv) => {
      // 记录内部歌曲原播放状态并立即暂停内部 <audio>，避免 MV 视频与内部歌曲两路声音并行
      const state = useMusicStore.getState();
      const audio = state.audioRef;
      mvInternalWasPlayingRef.current = !!state.isPlaying && !!audio && !audio.paused;
      if (audio && !audio.paused) {
        audio.pause();
        useMusicStore.setState({ isPlaying: false });
        state.refreshSmtc();
      }
      setPlayingMv(mv);
      setMvUrl("");
      setMvLoading(true);
      try {
        const url = await invoke<string>("music_mv_url", { mvId: mv.id, resolution: 1080 });
        setMvUrl(url);
      } catch (e) {
        console.error("[Music] load mv url failed:", e);
        toast({ title: t("music.mv.loadFailed"), description: String(e), status: "error", duration: 3000, isClosable: true });
        setPlayingMv(null);
        // MV 加载失败：内部歌曲按原先状态恢复播放
        if (mvInternalWasPlayingRef.current) {
          mvInternalWasPlayingRef.current = false;
          const st = useMusicStore.getState();
          if (st.currentSong && st.audioRef) void st.togglePlay();
        }
      } finally {
        setMvLoading(false);
      }
    };

    const renderMvItem = (mv: Mv) => (
      <ArtistMvRow
        key={mv.id}
        mv={mv}
        onPlay={handlePlayMv}
        itemHoverBg={itemHoverBg}
        textColor={textColor}
        subTextColor={subTextColor}
        proxyPort={proxyPort}
      />
    );

    const artistTabs: { key: "songs" | "albums" | "mvs" | "info"; label: string; icon: React.ReactElement; count?: number }[] = [
      { key: "songs", label: t("music.artistTab.songs"), icon: <MusicIcon size={13} />, count: artistSongs.length },
      ...(playbackSource === "netease"
        ? ([
            { key: "albums", label: t("music.artistTab.albums"), icon: <Disc3 size={13} />, count: artistAlbums.length },
            { key: "mvs", label: "MV", icon: <Film size={13} />, count: artistMvs.length },
            { key: "info", label: t("music.artistTab.info"), icon: <Info size={13} /> },
          ] as { key: "albums" | "mvs" | "info"; label: string; icon: React.ReactElement; count?: number }[])
        : []),
    ];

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
              onClick={handleBack}
              sx={{ color: activeColor, _hover: { bg: hoverBg } }}
            />
          </Tooltip>
          {selectedArtist && (
            <HStack spacing={3}>
              <ChakraImage
                src={coverProxyUrl(selectedArtist.pic_url || "", proxyPort)}
                alt=""
                w="3.5rem"
                h="3.5rem"
                borderRadius="full"
                objectFit="cover"
                fallback={<Box w="3.5rem" h="3.5rem" borderRadius="full" bg="gray.700" />}
              />
              <VStack spacing={0} align="start">
                <Text fontSize="xl" fontWeight="bold" color={textColor}>
                  {selectedArtist.name}
                </Text>
                <Text color={subTextColor} fontSize="sm">
                  {t("music.artist.songsCount", { n: artistSongs.length })}
                </Text>
              </VStack>
            </HStack>
          )}
          {!selectedArtist && (
            <Text fontSize="lg" fontWeight="bold" color={textColor}>
              {t("music.artist.title")}
            </Text>
          )}
        </HStack>

        <SearchBox
          onUnifiedSearch={handleUnifiedSearch}
          onArtistClick={handleArtistClick}
        />

        {/* Tab 切换 */}
        <HStack spacing={1} flexShrink={0} flexWrap="wrap">
          {artistTabs.map((tab) => (
            <Button
              key={tab.key}
              size="sm"
              onClick={() => setArtistTab(tab.key)}
              leftIcon={tab.icon}
              sx={{
                bg: artistTab === tab.key ? artistTabActiveBg : "transparent",
                color: artistTab === tab.key ? activeColor : subTextColor,
                fontWeight: artistTab === tab.key ? "bold" : "normal",
                _hover: { bg: artistTab === tab.key ? artistTabActiveBg : artistTabBarBg },
              }}
              borderRadius="full"
            >
              {tab.label}
              {tab.count != null && <Text ml={1} fontSize="xs" color={subTextColor}>({tab.count})</Text>}
            </Button>
          ))}
        </HStack>

        <ArtistDetailContent
          expandedAlbum={expandedAlbum}
          setExpandedAlbum={setExpandedAlbum}
          albumDetailMeta={albumDetailMeta}
          loadingAlbumDetail={loadingAlbumDetail}
          albumDetailSongs={albumDetailSongs}
          renderAlbumSongItem={renderAlbumSongItem}
          memoScrollbarSx={memoScrollbarSx}
          artistTab={artistTab}
          loadingArtistSongs={loadingArtistSongs}
          artistSongs={artistSongs}
          renderArtistSongItem={renderArtistSongItem}
          selectedArtist={selectedArtist}
          loadingArtistAlbums={loadingArtistAlbums}
          artistAlbums={artistAlbums}
          renderAlbumItem={renderAlbumItem}
          loadingArtistMvs={loadingArtistMvs}
          artistMvs={artistMvs}
          renderMvItem={renderMvItem}
          loadingArtistDetail={loadingArtistDetail}
          artistDetail={artistDetail}
          activeColor={activeColor}
          hoverBg={hoverBg}
          textColor={textColor}
          subTextColor={subTextColor}
        />

        <PlayerBar onExpand={handleExpandPlayer} hidden={expandedPlayer} />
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
        {expandedPlayer && <ExpandedPlayer onClose={handleCloseExpandedPlayer} />}

        {/* MV 播放器遮罩 — 自定义控制栏 */}
        {playingMv && (
          <MvPlayer
            playingMv={playingMv}
            selectedArtist={selectedArtist}
            proxyPort={proxyPort}
            mvClosing={mvClosing}
            mvUrl={mvUrl}
            mvLoading={mvLoading}
            mvIsPlaying={mvIsPlaying}
            mvCurrentTime={mvCurrentTime}
            mvDuration={mvDuration}
            mvVolume={mvVolume}
            mvVolumeOpen={mvVolumeOpen}
            mvVideoRef={mvVideoRef}
            mvPlayerRef={mvPlayerRef}
            toast={toast}
            closeMvPlayer={closeMvPlayer}
            openMvVolume={openMvVolume}
            scheduleCloseMvVolume={scheduleCloseMvVolume}
            setMvIsPlaying={setMvIsPlaying}
            setMvCurrentTime={setMvCurrentTime}
            setMvDuration={setMvDuration}
            setMvVolume={setMvVolume}
          />
        )}
      </VStack>
    );
  }

  // ═══════════════════════════════════════════════
  // 统一搜索结果视图：三标签切换 (单曲 / 歌单 / 歌手)
  // ═══════════════════════════════════════════════
  if (viewMode === "unifiedSearch") {
    return (
      <UnifiedSearchView
        searchInput={searchInput}
        searchResults={searchResults}
        playlistSearchResults={playlistSearchResults}
        artistSearchResults={artistSearchResults}
        searching={searching}
        searchingArtists={searchingArtists}
        searchingPlaylists={searchingPlaylists}
        searchTab={searchTab}
        searchExpandedPlaylist={searchExpandedPlaylist}
        searchExpandedTracks={searchExpandedTracks}
        searchLoadingExpanded={searchLoadingExpanded}
        loginInfoLoggedIn={!!loginInfo?.logged_in}
        liquidGlassEnabled={liquidGlassEnabled}
        proxyPort={proxyPort}
        activeColor={activeColor}
        contrastText={contrastText}
        hoverBg={hoverBg}
        itemHoverBg={itemHoverBg}
        itemActiveBg={itemActiveBg}
        textColor={textColor}
        subTextColor={subTextColor}
        dropdownBg={dropdownBg}
        borderColor={borderColor}
        memoScrollbarSx={memoScrollbarSx}
        expandedPlayer={expandedPlayer}
        renderSongRow={renderSongRow}
        playAll={playAll}
        onSetSearchTab={setSearchTab}
        onCollapseExpandedPlaylist={() => { setSearchExpandedPlaylist(null); setSearchExpandedTracks([]); }}
        onBackToMain={handleBackToMain}
        onShowAllArtists={handleShowAllArtists}
        onUnifiedSearch={handleUnifiedSearch}
        onArtistClick={handleArtistClick}
        onSearchProviderChange={handleSearchProviderChange}
        onSearchPlaylistClick={handleSearchPlaylistClick}
        onTogglePlaylistSubscribe={handleTogglePlaylistSubscribe}
        onExpandPlayer={handleExpandPlayer}
        onCloseExpandedPlayer={handleCloseExpandedPlayer}
      />
    );
  }

  // ═══════════════════════════════════════════════
  // 全部歌手列表视图
  // ═══════════════════════════════════════════════
  if (viewMode === "fullArtistList") {
    return (
      <FullArtistList
        artistSearchResults={artistSearchResults}
        searchInput={searchInput}
        proxyPort={proxyPort}
        activeColor={activeColor}
        hoverBg={hoverBg}
        itemHoverBg={itemHoverBg}
        itemActiveBg={itemActiveBg}
        textColor={textColor}
        subTextColor={subTextColor}
        dropdownBg={dropdownBg}
        borderColor={borderColor}
        scrollbarSx={memoScrollbarSx}
        expandedPlayer={expandedPlayer}
        onBackToUnifiedSearch={handleBackToUnifiedSearch}
        onUnifiedSearch={handleUnifiedSearch}
        onArtistClick={handleArtistClick}
        onExpandPlayer={handleExpandPlayer}
        onCloseExpandedPlayer={handleCloseExpandedPlayer}
      />
    );
  }

  // ═══════════════════════════════════════════════
  // 主视图
  // ═══════════════════════════════════════════════
  return (
    <VStack
      spacing={4}
      align="stretch"
      w="100%"
      h="calc(100vh - 120px)"
      overflow="hidden"
      sx={{ maxWidth: "100%", overflowX: "hidden", position: "relative" }}
    >
      {/* 标题 + 登录 */}
      <HStack justify="space-between" w="100%" flexShrink={0}>
        <HStack spacing={3}>
          <MusicIcon size={24} color={activeColor} />
          <Heading size="md" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
            {t("music.page.title")}
          </Heading>
          <Box
            px={2.5}
            py={0.5}
            borderRadius="md"
            bg={bgValue}
            border="1px solid"
            borderColor={borderColorValue}
          >
            <Text fontSize="xs" color={subTextColor} fontWeight="medium" whiteSpace="nowrap">
              {t("music.page.currentPlatform")}{t("music.platform." + playbackSource, providerName)}
            </Text>
          </Box>
        </HStack>
        <MusicLoginSection />
      </HStack>

      {/* 主内容区：左右 50/50 */}
      <HStack spacing={4} align="stretch" flex={1} w="100%" minH={0} overflow="hidden">
        {/* ══ 左侧：我的音乐（本地导入 / 播放历史）/ 我的歌单 / 歌单曲目 ══ */}
        <LibraryPanel
          leftPanelView={leftPanelView}
          setLeftPanelView={setLeftPanelView}
          isLoggedIn={!!loginInfo?.logged_in}
          playbackSource={playbackSource}
          searchingPlaylist={searchingPlaylist}
          leftPlaylistMeta={leftPlaylistMeta}
          leftPlaylistTracks={leftPlaylistTracks}
          rightPlaylistMeta={rightPlaylistMeta}
          displayedLeftTracks={displayedLeftTracks}
          handleBackToPlaylists={handleBackToPlaylists}
          handlePlayAllLeft={handlePlayAllLeft}
          playlistKeyword={playlistKeyword}
          handlePlaylistSearchChange={handlePlaylistSearchChange}
          leftPlaylistLoadingAll={leftPlaylistLoadingAll}
          renderFilteredLeftTrackItem={renderFilteredLeftTrackItem}
          renderLeftTrackItem={renderLeftTrackItem}
          loadingLeftTracks={loadingLeftTracks}
          loadMoreLeftPlaylistTracks={storeActions.loadMoreLeftPlaylistTracks}
          localSongs={localSongs}
          importingLocal={importingLocal}
          handleImportLocal={handleImportLocal}
          handleImportLocalFolder={handleImportLocalFolder}
          handleClearLocalSongs={handleClearLocalSongs}
          renderLocalTrackItem={renderLocalTrackItem}
          historyQueueSongs={historyQueueSongs}
          historyViewList={historyViewList}
          handleClearPlayHistory={handleClearPlayHistory}
          renderHistoryRow={renderHistoryRow}
          playAll={playAll}
          playHistoryList={playHistoryList}
          openHistoryView={openHistoryView}
          loadingPlaylists={loadingPlaylists}
          userPlaylists={userPlaylists}
          userPlaylistsError={userPlaylistsError}
          isOwnPlaylist={isOwnPlaylist}
          handlePlaylistClick={handlePlaylistClick}
          handleTogglePlaylistSubscribe={handleTogglePlaylistSubscribe}
          qishuiDeps={qishuiDeps}
          qishuiNoticeBg={qishuiNoticeBg}
          qishuiNoticeBorder={qishuiNoticeBorder}
          proxyPort={proxyPort}
          activeColor={activeColor}
          contrastText={contrastText}
          hoverBg={hoverBg}
          itemHoverBg={itemHoverBg}
          itemActiveBg={itemActiveBg}
          textColor={textColor}
          subTextColor={subTextColor}
          borderColor={borderColor}
          liquidGlassEnabled={liquidGlassEnabled}
          getBorderColor={getBorderColor}
          memoScrollbarSx={memoScrollbarSx}
          downloadQishuiDeps={storeActions.downloadQishuiDeps}
        />

        {/* ══ 右侧：搜索 + 推荐 ══ */}
        <RecommendPanel
          isLoggedIn={!!loginInfo?.logged_in}
          handleUnifiedSearch={handleUnifiedSearch}
          handleArtistClick={handleArtistClick}
          rightPanelView={rightPanelView}
          recommendSongs={recommendSongs}
          renderDailyTrackItem={renderDailyTrackItem}
          rightPlaylistMeta={rightPlaylistMeta}
          rightPlaylistTracks={rightPlaylistTracks}
          loadingRightTracks={loadingRightTracks}
          renderRightTrackItem={renderRightTrackItem}
          playbackSource={playbackSource}
          loadQishuiFeedModes={loadQishuiFeedModes}
          qishuiFeedModes={qishuiFeedModes}
          qishuiDeps={qishuiDeps}
          chartIsGrid={chartIsGrid}
          officialCharts={officialCharts}
          dailyRecommendPlaylists={dailyRecommendPlaylists}
          leftPlaylistMeta={leftPlaylistMeta}
          isOwnPlaylist={isOwnPlaylist}
          proxyPort={proxyPort}
          activeColor={activeColor}
          contrastText={contrastText}
          hoverBg={hoverBg}
          itemHoverBg={itemHoverBg}
          itemActiveBg={itemActiveBg}
          textColor={textColor}
          subTextColor={subTextColor}
          borderColor={borderColor}
          liquidGlassEnabled={liquidGlassEnabled}
          memoScrollbarSx={memoScrollbarSx}
          playAll={playAll}
          handleBackToRecommendations={handleBackToRecommendations}
          handleChartClick={handleChartClick}
          handleRecPlaylistClick={handleRecPlaylistClick}
          handleDailyRecommendClick={handleDailyRecommendClick}
          handleTogglePlaylistSubscribe={handleTogglePlaylistSubscribe}
          loadMoreRightPlaylistTracks={storeActions.loadMoreRightPlaylistTracks}
          loadRecommendations={storeActions.loadRecommendations}
          downloadQishuiDeps={storeActions.downloadQishuiDeps}
          playQishuiFeed={storeActions.playQishuiFeed}
        />
      </HStack>

      {/* 底部播放器 */}
      <PlayerBar onExpand={handleExpandPlayer} hidden={expandedPlayer} />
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
      {expandedPlayer && <ExpandedPlayer onClose={handleCloseExpandedPlayer} />}
    </VStack>
  );
}

