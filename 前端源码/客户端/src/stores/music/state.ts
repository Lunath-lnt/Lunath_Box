// 自 music-store.ts 拆出：MusicState 全量状态类型（原样搬移）与切片 set/get 类型
import type { Album, Artist, ArtistDetail, CommentPage, ExternalPlayback, LoginInfo, Lyrics, MusicProvider, Mv, PlayHistoryEntry, PlayMode, PlaybackQuality, Playlist, Song } from "@/types/music";
import type { StoreApi } from "zustand";

export interface MusicState {
  // 播放状态
  currentSong: Song | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  prevVolume: number;
  playMode: PlayMode;
  playQueue: Song[];
  currentIndex: number;
  // 心动模式：基于当前歌曲的相似歌曲动态队列（仅网易云源）
  heartbeatQueue: Song[];
  heartbeatLoading: boolean;
  // 心动模式已播放过的歌曲 ID（用于去重，避免相似歌曲重复播放）
  heartbeatPlayedIds: Set<string>;
  // 实际成功播放的历史栈（末尾为最近一首）：「上一首」按此回溯真实播放顺序，会话级不持久化
  playHistory: Song[];
  /** 持久化播放历史（最近在前）：跨所有平台的完整播放时间线，供左侧「播放历史」列表 */
  playHistoryList: PlayHistoryEntry[];
  // 播放队列右侧抽屉是否展开（会话级）
  queuePanelOpen: boolean;

  // 本地导入歌曲
  localSongs: Song[];
  // 本地导入进行中（文件夹/多文件导入耗时长，用于 UI 反馈避免误以为卡死）
  importingLocal: boolean;

  // 登录状态 (多平台)
  loginInfo: LoginInfo | null; // 当前播放源的登录信息 (向后兼容)
  loginInfos: Record<MusicProvider, LoginInfo | null>; // 所有平台登录信息
  playbackSource: MusicProvider; // 当前播放源
  // 搜索平台（独立于播放源，供搜索结果页切换不同平台：歌曲/歌单/歌手）
  searchProvider: MusicProvider;

  // 外部客户端播放（SMTC 接管系统媒体会话，供灵动岛显示）
  externalTrack: ExternalPlayback["track"];
  externalPlaying: boolean;
  externalPositionMs: number;
  externalDurationMs: number;

  // 数据
  searchResults: Song[];
  userPlaylists: Playlist[];
  userPlaylistsError: string;
  // 左侧「我的歌单」面板的曲目
  leftPlaylistTracks: Song[];
  leftPlaylistMeta: Playlist | null;
  // 右侧「推荐歌单」面板的曲目
  rightPlaylistTracks: Song[];
  rightPlaylistMeta: Playlist | null;
  // 歌单分页
  leftPlaylistTotalTrackIds: string[];
  rightPlaylistTotalTrackIds: string[];
  leftPlaylistLoadingMore: boolean;
  // 歌单内搜索时「先加载全部曲目」的进行中标记
  leftPlaylistLoadingAll: boolean;
  rightPlaylistLoadingMore: boolean;
  likedSongIds: Set<string>;
  currentLyrics: Lyrics | null;
  /// currentLyrics 所属的歌曲 id（运行时判定本地歌曲是否有歌词的兜底依据）
  currentLyricsSongId: string | null;
  recommendations: Playlist[];
  recommendSongs: Song[];
  dailyRecommendPlaylists: Playlist[];

  // 歌手搜索
  artistSearchResults: Artist[];
  artistSongs: Song[];
  selectedArtist: Artist | null;
  searchingArtists: boolean;
  loadingArtistSongs: boolean;
  artistDetail: ArtistDetail | null;
  artistAlbums: Album[];
  artistMvs: Mv[];
  albumDetailSongs: Song[];
  albumDetailMeta: Album | null;
  loadingArtistDetail: boolean;
  loadingArtistAlbums: boolean;
  loadingArtistMvs: boolean;
  loadingAlbumDetail: boolean;

  // 歌单搜索
  playlistSearchResults: Playlist[];
  searchingPlaylists: boolean;

  // 官方榜单
  officialCharts: Playlist[];

  // 音质
  playbackQuality: PlaybackQuality;
  currentQuality: string;
  currentBitrate: number;

  // 倍速播放（0.5~2.0，作用于 <audio>.playbackRate）
  playbackSpeed: number;

  // 睡眠定时：到点自动暂停。endAt 为绝对时间戳，跨标签页/挂钟跳变时以时间戳为准
  sleepMinutes: number | null;
  sleepEndsAt: number | null;
  sleepRemainingSec: number;
  // 「播完当前歌曲停止」：本曲结束即收工，不再推进队列
  sleepAfterTrack: boolean;

  // 代理端口
  proxyPort: number;

  // 歌词字体大小
  lyricsFontSize: number;
  // 歌词高亮颜色
  lyricsHighlightColor: string;

  // 透明彩胶样式：胶片颜色模式（auto=跟随封面主色 / custom=手动固定色）与手动颜色
  vinylColorMode: "auto" | "custom";
  vinylCustomColor: string;

  // 桌面歌词设置
  desktopLyricsVisible: boolean;
  desktopLyricsFontSize: number;
  desktopLyricsFontFamily: string;
  desktopLyricsHighlightColor: string;
  desktopLyricsBaseColor: string;
  desktopLyricsLineCount: 1 | 2;
  desktopLyricsLocked: boolean;
  desktopLyricsShowTranslation: boolean;
  desktopLyricsHideUnlockBtn: boolean;

  // UI 状态
  searching: boolean;
  loadingPlaylists: boolean;
  loadingLeftTracks: boolean;
  loadingRightTracks: boolean;
  loadingLyrics: boolean;
  expandedStyle: "glass" | "modern" | "immersive" | "spectrum" | "vinyl" | "cover";
  dynamicEnabled: boolean;
  coverFilmEffect: boolean;
  // 键盘媒体键控制内置播放器（设置 → 高级 → 媒体键控制）
  mediaKeysEnabled: boolean;

  // Toast 通知
  musicToast: { type: "warning" | "success"; message: string } | null;

  // 汽水「听歌模式」会话：用于播完一批后自动拉取下一批
  qishuiFeedSession: {
    sceneModeId: number | null;
    subQueueType: string | null;
    playedIds: string[];
  } | null;

  // 音频元素引用
  audioRef: HTMLAudioElement | null;

  // Actions
  init: () => Promise<void>;
  setAudioRef: (audio: HTMLAudioElement | null) => void;

  // 本地导入歌曲 Actions
  loadLocalSongs: () => Promise<void>;
  importLocalSongs: (paths: string[]) => Promise<{ count: number; noCoverCount: number }>;
  importLocalFolder: (folder: string) => Promise<{ count: number; noCoverCount: number }>;
  setImportingLocal: (importing: boolean) => void;
  removeLocalSong: (id: string) => Promise<void>;
  clearLocalSongs: () => Promise<void>;

  // 播放历史（持久化，跨平台）
  loadPlayHistoryList: () => Promise<void>;
  /** 删除一条历史：按平台 + 歌曲 id 定位，避开列表实时重排后下标错位删错条目 */
  removePlayHistoryEntry: (provider: string, id: string) => void;
  clearPlayHistoryList: () => Promise<void>;

  search: (keywords: string) => Promise<void>;
  searchArtists: (keywords: string) => Promise<void>;
  loadArtistSongs: (artistId: string, offset?: number) => Promise<void>;
  loadArtistDetail: (artistId: string) => Promise<void>;
  loadArtistAlbums: (artistId: string, offset?: number) => Promise<void>;
  loadArtistMvs: (artistId: string, offset?: number) => Promise<void>;
  loadAlbumDetail: (albumId: string) => Promise<void>;
  clearArtistState: () => void;
  searchPlaylists: (keywords: string) => Promise<void>;
  playSong: (song: Song, queue?: Song[], opts?: { fromHistory?: boolean }) => Promise<void>;
  /** 追加歌曲到播放队列尾部（去重，上限 2000），返回实际新增数量 */
  appendToQueue: (songs: Song[]) => number;
  /** 从播放队列移除指定位置歌曲；移除当前播放歌曲时自动续播下一首，队列空则暂停 */
  removeFromQueue: (index: number) => void;
  /** 拖拽调整播放顺序：把 from 位置的歌曲移动到 to 位置，当前歌曲跟随 */
  reorderQueue: (from: number, to: number) => void;
  /** 清空播放队列（保留当前播放歌曲，不打断播放） */
  clearQueue: () => void;
  setQueuePanelOpen: (open: boolean) => void;
  togglePlay: () => void;
  /** 关闭播放：停止音频并清空当前歌曲/队列，底部播放条随之收起 */
  closePlayback: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  seekTo: (time: number) => void;
  setVolume: (v: number) => void;
  togglePlayMode: () => void;
  /** 外部客户端控制命令（SMTC）：play-pause | prev | next | seek */
  externalControl: (action: "play-pause" | "prev" | "next" | "seek", valueMs?: number) => void;
  loadHeartbeatSongs: (baseSong: Song | null) => Promise<void>;
  setPlaybackQuality: (quality: PlaybackQuality) => Promise<void>;
  setPlaybackSpeed: (speed: number) => void;
  setSleepTimer: (minutes: number | null) => void;
  setSleepAfterTrack: (on: boolean) => void;
  finishAfterTrack: () => void;
  setLyricsFontSize: (size: number) => Promise<void>;
  setLyricsHighlightColor: (color: string) => Promise<void>;
  setVinylColorMode: (mode: "auto" | "custom") => Promise<void>;
  setVinylCustomColor: (color: string) => Promise<void>;
  setExpandedStyle: (style: "glass" | "modern" | "immersive" | "spectrum" | "vinyl" | "cover") => Promise<void>;
  setDynamicEnabled: (enabled: boolean) => Promise<void>;
  setCoverFilmEffect: (enabled: boolean) => Promise<void>;
  // 键盘媒体键控制（仅更新内存态）
  setMediaKeysEnabled: (enabled: boolean) => void;
  // 立即重推一次 SMTC 播放状态（重新开启媒体键后马上恢复系统媒体会话）
  refreshSmtc: () => void;
  setCurrentTime: (t: number) => void;
  setDuration: (d: number) => void;

  // 桌面歌词 Actions
  toggleDesktopLyrics: () => Promise<void>;
  setDesktopLyricsVisible: (visible: boolean) => Promise<void>;
  setDesktopLyricsFontSize: (size: number) => Promise<void>;
  setDesktopLyricsFontFamily: (family: string) => Promise<void>;
  setDesktopLyricsHighlightColor: (color: string) => Promise<void>;
  setDesktopLyricsBaseColor: (color: string) => Promise<void>;
  setDesktopLyricsLineCount: (count: 1 | 2) => Promise<void>;
  setDesktopLyricsLocked: (locked: boolean) => Promise<void>;
  setDesktopLyricsShowTranslation: (show: boolean) => Promise<void>;
  setDesktopLyricsHideUnlockBtn: (hide: boolean) => Promise<void>;
  toggleDesktopLyricsHideUnlockBtn: () => Promise<void>;
  emitDesktopLyricsSettings: () => void;
  emitDesktopLyricsData: () => void;

  // 独立音乐窗口 Actions（Rust 命令 music_window_open / close / status，label = "music-window"）
  /** 打开独立音乐窗口：不存在则创建，已存在则显示并聚焦 */
  openMusicWindow: () => Promise<void>;
  /** 关闭独立音乐窗口：Rust 侧只 hide 不销毁，下次打开秒开 */
  closeMusicWindow: () => Promise<void>;
  /** 查询独立音乐窗口当前是否可见 */
  isMusicWindowOpen: () => Promise<boolean>;

  loginStatus: () => Promise<void>;
  loginStatusFor: (provider: MusicProvider) => Promise<void>;
  loginWithCookie: (cookie: string) => Promise<boolean>;
  logout: () => Promise<void>;
  logoutFor: (provider: MusicProvider) => Promise<void>;
  openLoginWindow: (provider?: MusicProvider) => Promise<void>;
  switchPlaybackSource: (provider: MusicProvider) => Promise<void>;
  setSearchProvider: (provider: MusicProvider) => void;
  loadAllLoginStatuses: () => Promise<void>;

  // 汽水音乐扫码登录（全局弹窗状态）
  qishuiQrOpen: boolean;
  qishuiQrUrl: string;
  qishuiQrKey: string;
  qishuiQrLoading: boolean;
  qishuiQrStatus: string;
  openQishuiQr: () => Promise<void>;
  closeQishuiQr: () => void;
  // 汽水签名依赖（node.exe + bdms.node + metasecml.dll）状态：缺失时前端引导手动下载
  qishuiDeps: {
    checked: boolean;
    ready: boolean;
    nodeReady: boolean;
    bdmsReady: boolean;
    nodeSource: string;
    bdmsSource: string;
    downloading: boolean;
    progress: number;
    error: string;
  };
  checkQishuiDeps: (force?: boolean) => Promise<void>;
  downloadQishuiDeps: () => Promise<void>;

  loadUserPlaylists: () => Promise<void>;
  loadUserPlaylistsFor: (provider: MusicProvider) => Promise<void>;
  playQishuiFeed: (sceneModeId?: number, subQueueType?: string) => Promise<void>;
  loadMoreQishuiFeed: () => Promise<Song | null>;
  loadLeftPlaylistTracks: (id: string) => Promise<void>;
  loadMoreLeftPlaylistTracks: () => Promise<void>;
  // 歌单内搜索：一次性把当前歌单全部剩余曲目拉齐到 leftPlaylistTracks
  loadAllLeftPlaylistTracks: () => Promise<void>;
  loadRightPlaylistTracks: (id: string) => Promise<void>;
  loadRightRankTracks: (rankId: string) => Promise<void>;
  loadMoreRightPlaylistTracks: () => Promise<void>;
  loadLikedList: () => Promise<void>;
  toggleLike: (songId: string) => Promise<void>;
  loadLyrics: (songId: string) => Promise<void>;
  loadLyricsForSong: (song: Song) => Promise<void>;
  loadRecommendations: () => Promise<void>;
  loadOfficialCharts: () => Promise<void>;
  togglePlaylistSubscribe: (playlistId: string, currentSubscribed: boolean) => Promise<void>;

  // 评论系统
  currentComments: CommentPage | null;
  loadingComments: boolean;
  sendingComment: boolean;
  commentError: string;
  loadComments: (songId: string, page?: number) => Promise<void>;
  sendComment: (songId: string, content: string) => Promise<boolean>;
  clearComments: () => void;
}

// 切片创建函数使用的 set / get 类型（与 zustand create 传入的一致；StoreApi 来自 zustand）
export type MusicStoreSet = StoreApi<MusicState>["setState"];
export type MusicStoreGet = StoreApi<MusicState>["getState"];
