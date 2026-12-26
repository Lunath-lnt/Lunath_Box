// 自 music-store.ts 拆出：播放核心切片（播放/队列/进度/音量/音质/倍速/睡眠/心动模式/外部播放，SMTC 与时间同步模块状态）
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import type { LoginInfo, MusicProvider, PlayMode, PlaybackQuality, Playlist, Song, SongUrlResult } from "@/types/music";
import { store } from "@/lib/store";
import { ensureAudioContextActive } from "@/lib/audio-spectrum";
import { buildDesktopLyricsPlaybackEvents } from "@/lib/desktop-lyrics-playback";
import {
  isCurrentQualitySwitch,
  planQualityResume,
  songRequestKey,
} from "@/lib/music-quality-switch";
import { reorderPlayQueue } from "@/lib/music-queue";
import { PlaybackResumeGuard } from "@/lib/playback-race";
import { useMusicStore } from "../music-store";
import { notifyQishuiDepsMissing, qualityLabel, getStore, flushPersistHistory, appendPersistedHistory, getProxyAudioUrl, shouldHandleSmtc, pushSmtc } from "./internals";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";

// 模块级：无版权自动跳过控制
export let isAutoSkipping = false;
export let unplayableSkipCount = 0;
// 桌面歌词时间同步定时器
export let timeSyncTimer: ReturnType<typeof setInterval> | null = null;
// 防止 React Strict Mode 双重调用 init 导致重复注册 listener
export let listenersRegistered = false;
// 页面关闭时仅注册一次 unload 清理，避免重复绑定
export let unloadCleanupBound = false;
// 当前已绑定 SMTC 事件的 <audio> 元素，用于替换/卸载时解绑，防止监听残留
export let smtcBoundAudio: HTMLAudioElement | null = null;
// SMTC 事件具名回调：绑定/解绑需引用同一函数
export function onSmtcTimeUpdate() {
  pushSmtc();
}
export function onSmtcPlay() {
  useMusicStore.setState({ isPlaying: true });
  pushSmtc(true);
  emitDesktopLyricsPlayback();
}
export function onSmtcPause() {
  useMusicStore.setState({ isPlaying: false });
  pushSmtc(true);
  emitDesktopLyricsPlayback();
}
export function onSmtcLoadedMetadata() {
  pushSmtc(true);
}
export function onSmtcEnded() {
  useMusicStore.setState({ isPlaying: false });
  pushSmtc(true);
  emitDesktopLyricsPlayback();
}
export function bindSmtcHandlers(audio: HTMLAudioElement) {
  audio.addEventListener("timeupdate", onSmtcTimeUpdate);
  audio.addEventListener("play", onSmtcPlay);
  audio.addEventListener("pause", onSmtcPause);
  audio.addEventListener("loadedmetadata", onSmtcLoadedMetadata);
  audio.addEventListener("ended", onSmtcEnded);
  audio.addEventListener("loadedmetadata", onSpeedReapply);
}
export function unbindSmtcHandlers(audio: HTMLAudioElement | null) {
  if (!audio) return;
  audio.removeEventListener("timeupdate", onSmtcTimeUpdate);
  audio.removeEventListener("play", onSmtcPlay);
  audio.removeEventListener("pause", onSmtcPause);
  audio.removeEventListener("loadedmetadata", onSmtcLoadedMetadata);
  audio.removeEventListener("ended", onSmtcEnded);
  audio.removeEventListener("loadedmetadata", onSpeedReapply);
}
// 倍速：换源/重新取址后 WebView 可能把 playbackRate 复位，元数据到位时补写一次
export function onSpeedReapply() {
  const { audioRef, playbackSpeed } = useMusicStore.getState();
  if (audioRef && audioRef.playbackRate !== playbackSpeed) {
    audioRef.playbackRate = playbackSpeed;
  }
}
export let sleepTimer: ReturnType<typeof setInterval> | null = null;

export function stopSleepTicker() {
  if (sleepTimer) {
    clearInterval(sleepTimer);
    sleepTimer = null;
  }
}

export function startSleepTicker() {
  stopSleepTicker();
  sleepTimer = setInterval(() => {
    const state = useMusicStore.getState();
    if (state.sleepEndsAt == null) {
      stopSleepTicker();
      return;
    }
    const left = Math.round((state.sleepEndsAt - Date.now()) / 1000);
    if (left <= 0) {
      stopSleepTicker();
      useMusicStore.setState({ sleepEndsAt: null, sleepMinutes: null, sleepRemainingSec: 0 });
      // 走 togglePlay 才能复用淡出渐变与 SMTC/桌面歌词同步
      if (!state.audioRef?.paused) state.togglePlay();
      useMusicStore.setState({ musicToast: { type: "success", message: "睡眠定时到点，已停止播放" } });
      return;
    }
    if (left !== state.sleepRemainingSec) useMusicStore.setState({ sleepRemainingSec: left });
  }, 1000);
}
// 存储 Tauri 事件监听器的取消函数，防止内存泄漏
export const unlistenFns: (() => void)[] = [];

export function startTimeSync() {
  if (timeSyncTimer) return;
  timeSyncTimer = setInterval(() => {
    const state = useMusicStore.getState();
    // 仅桌面歌词可见且音频实际出声时同步（含暂停缓出期间，桌面歌词需跟随渐弱的音乐）
    if (state.audioRef && state.desktopLyricsVisible && !state.audioRef.paused) {
      emit("desktop-lyrics:time", {
        currentTime: state.audioRef.currentTime,
        isPlaying: true,
      });
    }
  }, 200);
}
export function stopTimeSync() {
  if (timeSyncTimer) {
    clearInterval(timeSyncTimer);
    timeSyncTimer = null;
  }
}

/** 主窗口权威播放快照：时间和状态成对发送，副窗口暂停/恢复时不依赖旧插值漂移。 */
export function emitDesktopLyricsPlayback(currentTime?: number) {
  const state = useMusicStore.getState();
  if (!state.desktopLyricsVisible) return;
  const events = buildDesktopLyricsPlaybackEvents({
    currentTime: currentTime ?? state.audioRef?.currentTime ?? state.currentTime,
    isPlaying: state.isPlaying,
    playMode: state.playMode,
    volume: state.volume,
  });
  emit("desktop-lyrics:time", events.time);
  emit("desktop-lyrics:state", events.state);
}

/** 清理所有 Tauri 事件监听器，防止内存泄漏 */
export function cleanupMusicListeners() {
  unlistenFns.forEach((fn) => fn());
  unlistenFns.length = 0;
  listenersRegistered = false;
  unbindSmtcHandlers(smtcBoundAudio);
  smtcBoundAudio = null;
  stopTimeSync();
  // 退出前把防抖窗口内的播放历史落盘，避免丢失最近一条
  flushPersistHistory();
}

/** 绑定页面卸载时的统一清理（只注册一次），避免 Tauri listener/音频监听残留在整个会话 */
export function bindUnloadCleanup() {
  if (unloadCleanupBound) return;
  unloadCleanupBound = true;
  window.addEventListener("beforeunload", cleanupMusicListeners);
}
// 播放队列上限：防止内存无限增长
export const MAX_PLAY_QUEUE = 2000;

export let playSongSeq = 0;
// 音质切换请求序号：切歌、关闭播放或发起更新的音质切换后，旧请求不得覆盖新音源
export let qualitySwitchSeq = 0;
// 恢复播放竞态令牌：暂停/切歌后，迟到的 play() resolve 不得再把状态置回播放中
const resumeGuard = new PlaybackResumeGuard();
// ── 播放/暂停音量缓入缓出 ──
// 进度按已流逝时间计算：定时器被后台节流时只会跳变到终点，不会卡在半途
export const VOLUME_FADE_MS = 350;
export const VOLUME_FADE_TICK_MS = 16;
export let volumeFadeTimer: ReturnType<typeof setInterval> | null = null;
export let volumeFadeSeq = 0;
// 当前渐变是否为「渐出后暂停」：渐出中途调音量时需立即补上暂停，避免"已暂停"状态下仍出声
export let volumeFadeIsPause = false;

export function cancelVolumeFade() {
  volumeFadeSeq++;
  if (volumeFadeTimer) {
    clearInterval(volumeFadeTimer);
    volumeFadeTimer = null;
  }
}

/** 音量从当前值渐变到 to（smoothstep 缓入缓出曲线），结束时回调 onDone（如渐出后 pause） */
export function startVolumeFade(audio: HTMLAudioElement, to: number, onDone?: () => void) {
  cancelVolumeFade();
  const seq = ++volumeFadeSeq;
  const from = audio.volume;
  const start = performance.now();
  volumeFadeTimer = setInterval(() => {
    if (seq !== volumeFadeSeq) {
      clearInterval(volumeFadeTimer!);
      volumeFadeTimer = null;
      return;
    }
    const t = Math.min(1, (performance.now() - start) / VOLUME_FADE_MS);
    const eased = t * t * (3 - 2 * t);
    audio.volume = from + (to - from) * eased;
    if (t >= 1) {
      clearInterval(volumeFadeTimer!);
      volumeFadeTimer = null;
      onDone?.();
    }
  }, VOLUME_FADE_TICK_MS);
}

// 播放历史上限：防止长期运行内存无限增长
export const MAX_PLAY_HISTORY = 100;

// 最后一次真正成功播放的歌曲（模块级）：无版权跳过的中间曲不会更新此值，
// 确保历史栈记录的是用户实际听过的播放顺序
export let lastPlayedSong: Song | null = null;

/** 播放成功后记录历史：把上一次实际播放的歌入栈；历史回溯与同曲重播不入栈 */
export function recordPlayHistory(newSong: Song, fromHistory: boolean) {
  const prev = lastPlayedSong;
  lastPlayedSong = newSong;
  // 持久化时间线独立记账：「上一首」回溯也算一次播放，所以必须在下方 early return 之前
  appendPersistedHistory(newSong);
  if (fromHistory || !prev || prev.id === newSong.id) return;
  useMusicStore.setState((st) => {
    const next = [...st.playHistory, prev];
    return next.length > MAX_PLAY_HISTORY
      ? { playHistory: next.slice(next.length - MAX_PLAY_HISTORY) }
      : { playHistory: next };
  });
}

export const createPlayerSlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  currentSong: null,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  volume: 0.7,
  prevVolume: 0.7,
  playMode: "list",
  playQueue: [],
  currentIndex: -1,
  heartbeatQueue: [],
  heartbeatLoading: false,
  heartbeatPlayedIds: new Set(),
  playHistory: [],
  queuePanelOpen: false,
  externalTrack: null,
  externalPlaying: false,
  externalPositionMs: 0,
  externalDurationMs: 0,
  playbackQuality: "hires",
  currentQuality: "",
  currentBitrate: 0,
  playbackSpeed: 1,
  sleepMinutes: null,
  sleepEndsAt: null,
  sleepRemainingSec: 0,
  sleepAfterTrack: false,
  audioRef: null,
  init: async () => {
    // 加载本地导入的歌曲（不阻塞其余初始化）
    get().loadLocalSongs();
    // 加载持久化播放历史（不阻塞，完成后左侧「播放历史」直接可用）
    void get().loadPlayHistoryList();

    try {
      const port = await invoke<number>("cmd_get_proxy_port");
      set({ proxyPort: port });
    } catch {
      console.warn("Failed to get proxy port");
    }

    // 加载设置
    try {
      const store = await getStore();
      const vol = await store.get<number>("volume");
      const mode = await store.get<PlayMode>("playMode");
      const quality = await store.get<PlaybackQuality>("quality");
      const speed = await store.get<number>("playbackSpeed");
      const fontSize = await store.get<number>("lyricsFontSize");
      const highlightColor = await store.get<string>("lyricsHighlightColor");
      const dlFontSize = await store.get<number>("desktopLyricsFontSize");
      const dlHighlightColor = await store.get<string>("desktopLyricsHighlightColor");
      const dlBaseColor = await store.get<string>("desktopLyricsBaseColor");
      const dlLineCount = await store.get<1 | 2>("desktopLyricsLineCount");
      const dlLocked = await store.get<boolean>("desktopLyricsLocked");
      const dlFontFamily = await store.get<string>("desktopLyricsFontFamily");
      const dlShowTranslation = await store.get<boolean>("desktopLyricsShowTranslation");
      const dlHideUnlockBtn = await store.get<boolean>("desktopLyricsHideUnlockBtn");
      const queueAutoFollow = await store.get<boolean>("queueAutoFollow");
      if (vol != null) set({ volume: vol, prevVolume: vol > 0 ? vol : 0.7 });
      if (mode) set({ playMode: mode });
      if (quality) set({ playbackQuality: quality });
      if (typeof speed === "number" && speed >= 0.5 && speed <= 2) set({ playbackSpeed: speed });
      if (fontSize != null) set({ lyricsFontSize: fontSize });
      const expStyle = await store.get<string>("expandedStyle");
      if (highlightColor) set({ lyricsHighlightColor: highlightColor });
      const vinylMode = await store.get<"auto" | "custom">("vinylColorMode");
      const vinylColor = await store.get<string>("vinylCustomColor");
      if (vinylMode === "auto" || vinylMode === "custom") set({ vinylColorMode: vinylMode });
      if (vinylColor) set({ vinylCustomColor: vinylColor });
      // 恢复播放器样式（modern/glass/immersive/spectrum/vinyl 都需还原，否则切换后重启会退回默认 modern）
      if (expStyle === "modern" || expStyle === "glass" || expStyle === "immersive" || expStyle === "spectrum" || expStyle === "vinyl" || expStyle === "cover") set({ expandedStyle: expStyle });
      const dynamic = await store.get<boolean>("dynamicEnabled");
      if (dynamic) set({ dynamicEnabled: true });
      const filmEffect = await store.get<boolean>("coverFilmEffect");
      if (filmEffect) set({ coverFilmEffect: true });
      if (dlFontSize != null) set({ desktopLyricsFontSize: dlFontSize });
      if (dlFontFamily != null) set({ desktopLyricsFontFamily: dlFontFamily });
      if (dlHighlightColor) set({ desktopLyricsHighlightColor: dlHighlightColor });
      if (dlBaseColor) set({ desktopLyricsBaseColor: dlBaseColor });
      if (dlLineCount) set({ desktopLyricsLineCount: dlLineCount });
      if (dlShowTranslation != null) set({ desktopLyricsShowTranslation: dlShowTranslation });
      if (dlHideUnlockBtn != null) set({ desktopLyricsHideUnlockBtn: dlHideUnlockBtn });
      if (typeof queueAutoFollow === "boolean") set({ queueAutoFollow });
      if (dlLocked != null) {
        // 锁定状态仅在当前会话有效，启动时始终重置为 false
        // 防止跨会话残留导致桌面歌词未开但解锁按钮仍在的问题
        if (dlLocked) {
          await store.set("desktopLyricsLocked", false);
          await store.save();
        }
      }

      // 确保内存状态与持久化一致
      set({ desktopLyricsLocked: false });
    } catch {
      // ignore
    }

    // 键盘媒体键控制开关（设置 → 高级 → 媒体键控制，存于 settings.json）
    try {
      const mediaKeys = await store.get<boolean>("lunathbox_media_keys_enabled");
      if (mediaKeys != null) set({ mediaKeysEnabled: mediaKeys });
    } catch {
      // ignore
    }

    // 加载缓存的官方榜单（优先显示缓存；封面全空的旧缓存直接弃用，
    // 避免启动时闪现无封面榜单，等 loadOfficialCharts 拉到新数据）
    try {
      const s = await getStore();
      const cached = await s.get<Playlist[]>("officialCharts");
      if (cached && cached.length > 0 && cached.some((c) => c.cover)) {
        set({ officialCharts: cached });
      }
    } catch {}

    // 加载播放源 (重启后恢复上次使用的平台)
    try {
      const source = await invoke<MusicProvider>("music_get_playback_source");
      if (source) set({ playbackSource: source, searchProvider: source });
    } catch {}

    // 防止 React Strict Mode 双重调用导致重复注册
    if (listenersRegistered) {
      // 无论是否首次注册，确保绑定了页面卸载清理（唯一一次真实注册时绑定）
      bindUnloadCleanup();
      return;
    }
    listenersRegistered = true;
    bindUnloadCleanup();

    // 桌面歌词控制事件监听
    unlistenFns.push(
      await listen<{ action: string; value?: number }>("desktop-lyrics:control", (event) => {
        const { action, value } = event.payload;
        switch (action) {
          case "play-pause":
            get().togglePlay();
            break;
          case "prev":
            get().prevTrack();
            break;
          case "next":
            get().nextTrack();
            break;
          case "toggle-shuffle":
            get().togglePlayMode();
            break;
          case "volume":
            if (typeof value === "number") {
              get().setVolume(value);
            }
            break;
          case "lock":
            get().setDesktopLyricsLocked(true);
            break;
          case "unlock":
            get().setDesktopLyricsLocked(false);
            break;
          case "close":
            get().setDesktopLyricsVisible(false);
            break;
        }
      })
    );

    // 全局音乐控制热键事件监听（上一曲/下一曲/播放暂停）
    unlistenFns.push(
      await listen<{ action: string }>("music-hotkey", (event) => {
        const { action } = event.payload;
        switch (action) {
          case "play-pause":
            get().togglePlay();
            break;
          case "prev":
            get().prevTrack();
            break;
          case "next":
            get().nextTrack();
            break;
        }
      })
    );

    // 系统媒体键 / 音量浮层控制事件（后端 SMTC 转发）→ 控制内部播放器
    // 注意：物理媒体键会同时触发「低层键盘钩子」与系统的 SMTC ButtonPressed 两条链路，
    // 毫秒级内会对同一动作各 emit 一次；这里在窗口期内忽略相同动作的重复事件，避免按一次跳两首/切换两次。
    unlistenFns.push(
      await listen<{ action: string; positionMs?: number }>("smtc:control", (event) => {
        const { action, positionMs } = event.payload;
        if (!shouldHandleSmtc(action)) return;
        // 设置 → 高级 → 键盘媒体键控制 关闭时不响应任何系统媒体控制事件
        if (!get().mediaKeysEnabled) return;
        switch (action) {
          case "play-pause":
            get().togglePlay();
            break;
          case "prev":
            get().prevTrack();
            break;
          case "next":
            get().nextTrack();
            break;
          case "stop":
            cancelVolumeFade();
            set({ isPlaying: false });
            get().audioRef?.pause();
            emitDesktopLyricsPlayback();
            break;
          case "seek":
            if (typeof positionMs === "number") {
              get().seekTo(positionMs / 1000);
            }
            break;
        }
      })
    );

    // 外部客户端播放状态监听已移至 DynamicIslandHost（全局常驻组件）注册，
    // 避免仅在音乐页打开时才生效导致灵动岛不显示。

    // 桌面歌词窗口就绪后请求数据
    // 解决窗口首次打开时 emit 早于 listen 注册的时序问题
    unlistenFns.push(
      await listen("desktop-lyrics:request-data", () => {
        setTimeout(() => {
          get().emitDesktopLyricsData();
          get().emitDesktopLyricsSettings();
          emitDesktopLyricsPlayback();
        }, 50);
      })
    );

    // 监听解锁按钮显示/隐藏热键事件（Rust 端触发，切换 hideUnlockBtn 开关）
    unlistenFns.push(
      await listen("lyrics:toggle-hide-unlock-btn", () => {
        get().toggleDesktopLyricsHideUnlockBtn();
      })
    );

    // 监听网易云登录成功事件
    unlistenFns.push(
      await listen<LoginInfo>("netease-login-success", async (event) => {
        const info = event.payload;
        if (info && info.logged_in) {
          // 如果当前播放源未登录, 自动切换到网易云
          const currentInfo = get().loginInfos[get().playbackSource];
          const shouldSwitch = !currentInfo?.logged_in;
          if (shouldSwitch) {
            set({ playbackSource: "netease" });
            try { await invoke("music_switch_provider", { provider: "netease" }); } catch {}
          }
          set((s) => ({
            loginInfo: (shouldSwitch || s.playbackSource === "netease") ? info : s.loginInfo,
            loginInfos: { ...s.loginInfos, netease: info }
          }));
          get().loadUserPlaylists();
          get().loadLikedList();
          get().loadOfficialCharts();
          get().loadRecommendations();
        }
      })
    );

    // 监听酷狗登录成功事件
    unlistenFns.push(
      await listen<LoginInfo>("kugou-login-success", async (event) => {
        const info = event.payload;
        if (info && info.logged_in) {
          // 如果当前播放源未登录, 自动切换到酷狗
          const currentInfo = get().loginInfos[get().playbackSource];
          const shouldSwitch = !currentInfo?.logged_in;
          if (shouldSwitch) {
            set({ playbackSource: "kugou" });
            try { await invoke("music_switch_provider", { provider: "kugou" }); } catch {}
          }
          set((s) => ({
            loginInfo: (shouldSwitch || s.playbackSource === "kugou") ? info : s.loginInfo,
            loginInfos: { ...s.loginInfos, kugou: info }
          }));
          // 加载歌单等数据
          get().loadUserPlaylists();
          get().loadLikedList();
          get().loadRecommendations();
          get().loadOfficialCharts();
        }
      })
    );

    // 监听登录失败事件
    unlistenFns.push(
      await listen<string>("netease-login-failed", (event) => {
        console.error("[Music] Netease login failed");
      })
    );
    unlistenFns.push(
      await listen<string>("kugou-login-failed", (event) => {
        console.error("[Music] Kugou login failed");
      })
    );

    // 监听 QQ 音乐登录成功事件
    unlistenFns.push(
      await listen<LoginInfo>("qqmusic-login-success", async (event) => {
        const info = event.payload;
        if (info && info.logged_in) {
          const currentInfo = get().loginInfos[get().playbackSource];
          const shouldSwitch = !currentInfo?.logged_in;
          if (shouldSwitch) {
            set({ playbackSource: "qqmusic" });
            try { await invoke("music_switch_provider", { provider: "qqmusic" }); } catch {}
          }
          set((s) => ({
            loginInfo: (shouldSwitch || s.playbackSource === "qqmusic") ? info : s.loginInfo,
            loginInfos: { ...s.loginInfos, qqmusic: info }
          }));
          get().loadUserPlaylists();
          get().loadLikedList();
          get().loadOfficialCharts();
        }
      })
    );
    unlistenFns.push(
      await listen<string>("qqmusic-login-failed", (event) => {
        console.error("[Music] QQ music login failed");
      })
    );

    // 监听咪咕登录成功事件
    unlistenFns.push(
      await listen<LoginInfo>("migu-login-success", async (event) => {
        const info = event.payload;
        if (info && info.logged_in) {
          const currentInfo = get().loginInfos[get().playbackSource];
          const shouldSwitch = !currentInfo?.logged_in;
          if (shouldSwitch) {
            set({ playbackSource: "migu" });
            try { await invoke("music_switch_provider", { provider: "migu" }); } catch {}
          }
          set((s) => ({
            loginInfo: (shouldSwitch || s.playbackSource === "migu") ? info : s.loginInfo,
            loginInfos: { ...s.loginInfos, migu: info }
          }));
          get().loadUserPlaylists();
          get().loadOfficialCharts();
        }
      })
    );
    unlistenFns.push(
      await listen<string>("migu-login-failed", (event) => {
        console.error("[Music] Migu login failed");
      })
    );

    // 监听汽水音乐登录成功事件
    unlistenFns.push(
      await listen<LoginInfo>("qishui-login-success", async (event) => {
        const info = event.payload;
        if (info && info.logged_in) {
          const currentInfo = get().loginInfos[get().playbackSource];
          const shouldSwitch = !currentInfo?.logged_in;
          if (shouldSwitch) {
            set({ playbackSource: "qishui" });
            try { await invoke("music_switch_provider", { provider: "qishui" }); } catch {}
          }
          set((s) => ({
            loginInfo: (shouldSwitch || s.playbackSource === "qishui") ? info : s.loginInfo,
            loginInfos: { ...s.loginInfos, qishui: info }
          }));
          get().loadUserPlaylists();
          // 事件里的 info 可能只有 cookie 判定，再拉一次带个人信息的登录态
          void get().loginStatusFor("qishui");
          // 登录后探测签名依赖（缺失时前端提示手动下载 Node 包）
          void get().checkQishuiDeps(true);
        }
      })
    );
    unlistenFns.push(
      await listen<string>("qishui-login-failed", (event) => {
        console.error("[Music] Qishui login failed");
      })
    );

    // 加载所有平台登录状态
    await get().loadAllLoginStatuses();
    // 加载当前播放源的歌单
    if (get().loginInfo?.logged_in) {
      get().loadUserPlaylists();
      if (get().playbackSource === "netease") {
        await get().loadLikedList();
        get().loadOfficialCharts();
        get().loadRecommendations();
      } else if (get().playbackSource === "kugou") {
        await get().loadLikedList();
        get().loadOfficialCharts();
        get().loadRecommendations();
      } else if (get().playbackSource === "qqmusic") {
        await get().loadLikedList();
        get().loadOfficialCharts();
      } else if (get().playbackSource === "migu") {
        get().loadOfficialCharts();
        get().loadRecommendations();
      }
    }
  },

  setAudioRef: (audio) => {
    if (smtcBoundAudio === audio) {
      set({ audioRef: audio });
      return;
    }
    // 若已有绑定元素且被替换，先解绑旧元素监听，避免监听残留
    unbindSmtcHandlers(smtcBoundAudio);
    smtcBoundAudio = audio;
    if (audio) {
      // 绑定 SMTC 推送与播放状态同步：无论音频被前端/系统媒体键/外部路径暂停或恢复，
      // isPlaying 都跟随 <audio> 真实状态，保证灵动岛/播放器按钮图标始终同步。
      bindSmtcHandlers(audio);
      audio.playbackRate = get().playbackSpeed;
    }
    set({ audioRef: audio });
  },
  playSong: async (song, queue, opts) => {
    const state = get();
    const audio = state.audioRef;
    if (!audio) return;

    // 用户手势内激活 AudioContext（点击播放歌曲；音域回响真实频谱依赖）
    void ensureAudioContextActive();

    // 立即停止当前播放，防止旧歌在新 URL 获取期间播完并触发 ended → nextTrack 竞态
    // 同时递增序列号，使任何正在飞行中的 playSong 调用被忽略
    const mySeq = ++playSongSeq;
    qualitySwitchSeq++;
    resumeGuard.invalidate();
    // 取消进行中的音量渐变，防止旧定时器在切歌后拉低新歌音量甚至误暂停
    cancelVolumeFade();
    audio.pause();
    audio.src = "";

    // 设置播放队列
    if (queue) {
      const idx = queue.findIndex((s) => s.id === song.id);
      set({ playQueue: queue, currentIndex: idx >= 0 ? idx : 0 });
    } else {
      // 手动切歌/上下首：在已有队列中找到对应位置
      const idx = state.playQueue.findIndex((s) => s.id === song.id);
      if (idx >= 0) set({ currentIndex: idx });
    }

    // 参考 Mineradio: 在 URL 获取之前就 dispatch 歌词加载（与 URL 获取并行）
    // 不立即清空 currentLyrics，保留旧歌词避免闪烁，新歌词加载完成后自动替换
    // 用户手动点击时重置跳过计数
    if (!isAutoSkipping) {
      unplayableSkipCount = 0;
    }
    set({ currentSong: song, currentTime: 0, duration: 0, isPlaying: false });
    emitDesktopLyricsPlayback(0);
    get().loadLyricsForSong(song);
    // 心动模式：仅对"我喜欢"歌单生效。
    // 用户手动播放（传入 queue）且队列非"我喜欢"歌单时自动降级为随机播放；
    // 心动模式自动续播（不传 queue）不触发降级，保证相似歌曲连续播放
    if (get().playMode === "heartbeat") {
      if (queue && queue.length > 0 && !queue.every((s) => get().likedSongIds.has(s.id))) {
        // 非"我喜欢"歌单：降级为随机播放（保留已播放记录，重新回到心动时不重复）
        set({ playMode: "shuffle", heartbeatQueue: [] });
        getStore().then((s) => s.set("playMode", "shuffle").then(() => s.save()));
        emitDesktopLyricsPlayback();
      } else if (song.provider === "netease") {
        // 记录已播放，用于去重（带上限，防止长期挂机集合无限增长）
        set((st) => {
          const next = new Set(st.heartbeatPlayedIds);
          next.add(song.id);
          if (next.size > 2000) {
            return { heartbeatPlayedIds: new Set([song.id]) };
          }
          return { heartbeatPlayedIds: next };
        });
        // 以当前播放歌曲为基准预拉相似歌曲，保证连续播放
        get().loadHeartbeatSongs(song);
      }
    }

    try {
      // ── 本地歌曲：直接播放本地文件，无需获取网络 URL ──
      if (song.provider === "local") {
        const localPath = song._localPath || song.hash;
        if (!localPath) {
          set({ isPlaying: false });
          return;
        }
        if (mySeq !== playSongSeq) return;
        const audioUrl = convertFileSrc(localPath);
        audio.src = audioUrl;
        audio.volume = state.volume;
        try {
          await audio.play();
          if (mySeq !== playSongSeq) return;
          set({ isPlaying: true, currentQuality: "本地", currentBitrate: 0 });
          pushSmtc(true);
          recordPlayHistory(song, !!opts?.fromHistory);
          emitDesktopLyricsPlayback(audio.currentTime);
        } catch (err) {
          if (mySeq !== playSongSeq) return;
          console.error("Play local song failed:", err);
          set({
            isPlaying: false,
            musicToast: { type: "warning", message: "无法播放该本地音频文件，请检查格式是否受支持" },
          });
        }
        return;
      }

      // 根据歌曲 provider 调用对应 API
      const result = song.provider === "kugou"
        ? await invoke<SongUrlResult>("kugou_song_url", {
            hash: song.hash || song.id,
            albumId: song.album_id,
            albumAudioId: song.album_audio_id,
            quality: state.playbackQuality,
            hqHash: song.hq_hash,
            sqHash: song.sq_hash,
            resHash: song.res_hash,
          })
        : song.provider === "qqmusic"
        ? await invoke<SongUrlResult>("qq_song_url", {
            mid: song.mid || song.id,
            mediaMid: song.media_mid,
            quality: state.playbackQuality,
          })
        : song.provider === "migu"
        ? await invoke<SongUrlResult>("migu_song_url", {
            contentId: song.content_id || song.id,
            copyrightId: song.id,
            quality: state.playbackQuality,
          })
        : song.provider === "qishui"
        ? await invoke<SongUrlResult>("qishui_song_url", {
            id: song.id,
            quality: state.playbackQuality,
          })
        : await invoke<SongUrlResult>("music_song_url", {
            id: song.id,
            quality: state.playbackQuality,
          });

      // 检查是否有更新的 playSong 调用覆盖了本次请求
      if (mySeq !== playSongSeq) return;

      if (!result.playable || !result.url) {
        console.warn("Cannot play:", result.message);
        set({ isPlaying: false });

        // 检查是否因版权/会员限制无法播放，自动跳过
        if (unplayableSkipCount < 10) {
          unplayableSkipCount++;
          isAutoSkipping = true;
          // 判断是否版权相关
          const msg = result.message || "";
          const isCopyright = msg.includes("版权") || msg.includes("会员") || msg.includes("copyright") || result.reason === "QQ_URL_UNAVAILABLE";
          set({
            musicToast: {
              type: "warning",
              message: isCopyright ? "无版权" : (result.message || "无法播放"),
            },
          });
          // 延迟跳转，让 toast 可见
          setTimeout(() => {
            if (get().playQueue.length > 1) {
              get().nextTrack();
            }
          }, 800);
        } else {
          // 连续跳过太多，停下
          isAutoSkipping = false;
          unplayableSkipCount = 0;
          set({
            musicToast: {
              type: "warning",
              message: "当前队列中多首歌曲无法播放，已停止自动切换",
            },
          });
        }
        return;
      }

      const audioUrl = await getProxyAudioUrl(result.url, state.proxyPort);

      if (mySeq !== playSongSeq) return;

      audio.src = audioUrl;
      audio.volume = state.volume;
      await audio.play();

      if (mySeq !== playSongSeq) return;

      set({ isPlaying: true, proxyPort: state.proxyPort || get().proxyPort, currentQuality: qualityLabel(result.quality), currentBitrate: result.br });
      pushSmtc(true);
      recordPlayHistory(song, !!opts?.fromHistory);
      // 推送桌面歌词状态
      // 歌词数据已由 loadLyricsForSong 并行加载完成后自动 emit，此处不再重复 emitDesktopLyricsData
      // 避免 loadLyricsForSong 未完成时推送旧歌词
      emitDesktopLyricsPlayback(audio.currentTime);
      // 歌词已在 playSong 开始时并行加载，此处不再重复调用
    } catch (e) {
      if (mySeq !== playSongSeq) return;
      console.error("Play failed:", e);
      notifyQishuiDepsMissing(e);
    }
  },

  appendToQueue: (songs) => {
    if (songs.length === 0) return 0;
    const state = get();
    const remaining = MAX_PLAY_QUEUE - state.playQueue.length;
    if (remaining <= 0) return 0;
    // 按 provider+id 去重（同一首歌可能来自不同平台，允许共存）
    const queueIds = new Set(state.playQueue.map((q) => `${q.provider}-${q.id}`));
    const unique = songs.filter((s) => !queueIds.has(`${s.provider}-${s.id}`));
    if (unique.length === 0) return 0;
    const toAdd = unique.slice(0, remaining);
    set({ playQueue: [...state.playQueue, ...toAdd] });
    return toAdd.length;
  },

  removeFromQueue: (index) => {
    const state = get();
    const queue = state.playQueue;
    if (index < 0 || index >= queue.length) return;
    const newQueue = queue.filter((_, i) => i !== index);
    if (index < state.currentIndex) {
      set({ playQueue: newQueue, currentIndex: state.currentIndex - 1 });
      return;
    }
    if (index > state.currentIndex) {
      set({ playQueue: newQueue });
      return;
    }
    // 移除的是当前播放歌曲
    if (newQueue.length === 0) {
      // 队列清空：停止播放，保留 currentSong 供界面显示
      state.audioRef?.pause();
      set({ playQueue: [], currentIndex: 0, isPlaying: false });
      pushSmtc(true);
      return;
    }
    // 自动续播该位置的新歌（业界惯例）
    const nextIdx = Math.min(index, newQueue.length - 1);
    const nextSong = newQueue[nextIdx];
    set({ playQueue: newQueue, currentIndex: nextIdx });
    if (nextSong) void get().playSong(nextSong, newQueue);
  },

  reorderQueue: (from, to) => {
    const state = get();
    const reordered = reorderPlayQueue(state.playQueue, state.currentIndex, from, to);
    if (!reordered) return;
    set({ playQueue: reordered.queue, currentIndex: reordered.currentIndex });
  },

  clearQueue: () => {
    const state = get();
    // 保留当前播放歌曲：清空其余，不打断播放
    if (state.currentSong) {
      set({ playQueue: [state.currentSong], currentIndex: 0 });
      return;
    }
    state.audioRef?.pause();
    set({ playQueue: [], currentIndex: 0, isPlaying: false });
    pushSmtc(true);
  },

  setQueuePanelOpen: (open) => set({ queuePanelOpen: open }),

  togglePlay: async () => {
    const { audioRef, isPlaying } = get();
    if (!audioRef) return;
    const resumeToken = resumeGuard.begin();
    if (isPlaying) {
      // 暂停即作废所有未决的恢复播放令牌：避免旧 play() 迟到 resolve 后把状态翻回播放中
      resumeGuard.invalidate();
      // 缓出：UI 立即翻转为暂停态，音量渐弱结束后才真正 pause；
      // 渐弱期间再次点播放会取消本次渐变并从当前音量继续渐入
      volumeFadeIsPause = true;
      startVolumeFade(audioRef, 0, () => {
        audioRef.pause();
        volumeFadeIsPause = false;
        // 恢复音量，避免未走渐入的播放路径（如单曲循环重播）静音
        audioRef.volume = useMusicStore.getState().volume;
        // 真正暂停后才推送桌面歌词暂停态（缓出期间歌词继续跟随音乐）
        emitDesktopLyricsPlayback(audioRef.currentTime);
      });
      set({ isPlaying: false });
      pushSmtc(true);
      // 桌面歌词状态延迟到真正暂停时才推送 isPlaying:false：
      // 缓出期间副窗口保持插值与逐字填充，歌词跟随渐弱的音乐（时间校正如常）
    } else {
      // 用户手势内激活 AudioContext：音域回响真实频谱依赖它（resume 成功后才接管 audio）
      void ensureAudioContextActive();
      // 从暂停恢复：从 0 渐入；渐出中途恢复：从当前音量继续渐入
      if (audioRef.paused) audioRef.volume = 0;
      volumeFadeIsPause = false;
      try {
        await audioRef.play();
        if (!resumeGuard.isValid(resumeToken)) return;
        startVolumeFade(audioRef, get().volume);
        set({ isPlaying: true });
        pushSmtc(true);
        emitDesktopLyricsPlayback(audioRef.currentTime);
      } catch {
        // 播放失败，URL 可能已过期，尝试重新获取
        cancelVolumeFade();
        audioRef.volume = get().volume;
        const state = get();
        const song = state.currentSong;
        if (song) {
          const savedTime = audioRef.currentTime;
          // 本地歌曲：直接重设 src 重试
          if (song.provider === "local") {
            const localPath = song._localPath || song.hash;
            if (localPath) {
              audioRef.src = convertFileSrc(localPath);
              audioRef.currentTime = savedTime;
              try {
                await audioRef.play();
                if (!resumeGuard.isValid(resumeToken)) return;
                set({ isPlaying: true });
                pushSmtc(true);
                emitDesktopLyricsPlayback(audioRef.currentTime);
                return;
              } catch {}
            }
            set({ isPlaying: false });
            emitDesktopLyricsPlayback(audioRef.currentTime);
            return;
          }
          try {
            const result = song.provider === "kugou"
              ? await invoke<SongUrlResult>("kugou_song_url", {
                  hash: song.hash || song.id,
                  albumId: song.album_id,
                  albumAudioId: song.album_audio_id,
                  quality: state.playbackQuality,
                  hqHash: song.hq_hash,
                  sqHash: song.sq_hash,
                  resHash: song.res_hash,
                })
              : song.provider === "qqmusic"
              ? await invoke<SongUrlResult>("qq_song_url", {
                  mid: song.mid || song.id,
                  mediaMid: song.media_mid,
                  quality: state.playbackQuality,
                })
              : song.provider === "migu"
              ? await invoke<SongUrlResult>("migu_song_url", {
                  contentId: song.content_id || song.id,
                  copyrightId: song.id,
                  quality: state.playbackQuality,
                })
              : song.provider === "qishui"
              ? await invoke<SongUrlResult>("qishui_song_url", {
                  id: song.id,
                  quality: state.playbackQuality,
                })
              : await invoke<SongUrlResult>("music_song_url", {
                  id: song.id,
                  quality: state.playbackQuality,
                });
            if (result.playable && result.url) {
              const audioUrl = await getProxyAudioUrl(result.url, state.proxyPort);
              audioRef.src = audioUrl;
              audioRef.currentTime = savedTime;
              await audioRef.play();
              if (!resumeGuard.isValid(resumeToken)) return;
              set({ isPlaying: true });
              pushSmtc(true);
              emitDesktopLyricsPlayback(audioRef.currentTime);
              return;
            }
          } catch {}
        }
        set({ isPlaying: false });
        emitDesktopLyricsPlayback(audioRef.currentTime);
      }
    }
  },

  closePlayback: () => {
    const state = get();
    qualitySwitchSeq++;
    resumeGuard.invalidate();
    // 取消进行中的音量渐变，防止残留定时器在清空后拉低音量
    cancelVolumeFade();
    if (state.audioRef) {
      state.audioRef.pause();
      state.audioRef.src = "";
      state.audioRef.currentTime = 0;
      // 清空后恢复音量，避免下次播放时音量被渐变置 0
      state.audioRef.volume = state.volume;
    }
    lastPlayedSong = null;
    set({
      currentSong: null,
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      playQueue: [],
      currentIndex: -1,
      playHistory: [],
      heartbeatQueue: [],
      heartbeatPlayedIds: new Set(),
      currentLyrics: null,
      currentLyricsSongId: null,
      loadingLyrics: false,
    });
    // 无歌后 SMTC 会话自动清除，灵动岛不再显示音乐卡片
    pushSmtc(true);
    // 桌面歌词同步清空（若可见）
    if (state.desktopLyricsVisible) {
      get().emitDesktopLyricsData();
      emitDesktopLyricsPlayback(0);
    }
  },

  nextTrack: () => {
    const { playQueue, currentIndex, playMode, audioRef, heartbeatQueue } = get();
    if (playQueue.length === 0) return;

    // 单曲循环：重新播放当前歌曲
    if (playMode === "one") {
      if (audioRef) {
        audioRef.currentTime = 0;
        audioRef.play().catch(() => {});
      }
      return;
    }

    // 心动模式：从相似歌曲队列取下一首，队列空则回退随机（队列会由 playSong 自动补充）
    if (playMode === "heartbeat") {
      let heartbeatNext: Song | null = null;
      if (heartbeatQueue.length > 0) {
        const [first, ...rest] = heartbeatQueue;
        heartbeatNext = first;
        set({ heartbeatQueue: rest });
      } else {
        heartbeatNext = playQueue[Math.floor(Math.random() * playQueue.length)] || null;
      }
      if (heartbeatNext) {
        get().playSong(heartbeatNext);
      }
      return;
    }

    let next: number;
    if (playMode === "shuffle") {
      // 随机只作用于「下一首」：队列多于一首时排除当前曲目，避免随机到正在播放的同一首
      if (playQueue.length > 1 && currentIndex >= 0) {
        next = Math.floor(Math.random() * (playQueue.length - 1));
        if (next >= currentIndex) next += 1;
      } else {
        next = Math.floor(Math.random() * playQueue.length);
      }
    } else {
      next = currentIndex + 1;
      if (next >= playQueue.length) {
        // 汽水听歌模式：一批播完自动续下一批（把已播放曲目回传，避免循环同一批）
        if (get().qishuiFeedSession && get().playbackSource === "qishui") {
          void get()
            .loadMoreQishuiFeed()
            .then((song) => {
              if (song) {
                get().playSong(song);
              } else {
                const first = get().playQueue[0];
                if (first) get().playSong(first);
              }
            });
          return;
        }
        next = 0;
      }
    }

    const song = playQueue[next];
    if (song) {
      get().playSong(song);
    }
  },

  prevTrack: () => {
    // 「上一首」不受随机影响：优先回溯真实播放历史栈，连按可逐级回退
    const history = get().playHistory;
    if (history.length > 0) {
      const prevSong = history[history.length - 1];
      set({ playHistory: history.slice(0, -1) });
      get().playSong(prevSong, undefined, { fromHistory: true });
      return;
    }
    // 无历史（如刚启动）时回退队列顺序
    const { playQueue, currentIndex } = get();
    if (playQueue.length === 0) return;
    let prev = currentIndex - 1;
    if (prev < 0) prev = playQueue.length - 1;
    const song = playQueue[prev];
    if (song) {
      get().playSong(song);
    }
  },

  seekTo: (time) => {
    const { audioRef, isPlaying } = get();
    if (audioRef) {
      audioRef.currentTime = time;
      set({ currentTime: time });
      pushSmtc(true);
      emitDesktopLyricsPlayback(time);
      // 在线音频 seek 后需要重新缓冲，浏览器可能自动暂停
      // 如果之前是在播放状态，确保 seek 后继续播放
      if (isPlaying) {
        audioRef.play().catch(() => {});
      }
    }
  },

  // 外部客户端控制（SMTC 会话，供灵动岛在接管外部播放时使用）
  externalControl: (action, valueMs) => {
    // 播放/暂停：先本地乐观翻转图标（外部平台有淡出/缓动，状态回调慢），
    // 避免按钮反馈延迟；后续每秒 SMTC 轮询会自动校正为平台真实状态。
    if (action === "play-pause") {
      set((s) => ({ externalPlaying: !s.externalPlaying }));
    }
    invoke("external_control", {
      action,
      valueMs: action === "seek" ? valueMs ?? 0 : undefined,
    }).catch(() => {});
  },

  setVolume: (v) => {
    const { audioRef, prevVolume } = get();
    if (audioRef) {
      if (volumeFadeTimer && volumeFadeIsPause && !audioRef.paused) {
        // 渐出暂停中途调音量：视为放弃渐出，立即暂停并应用新音量
        cancelVolumeFade();
        audioRef.pause();
      } else {
        // 渐入中途/无渐变：直接应用新音量
        cancelVolumeFade();
      }
      audioRef.volume = v;
    }
    set({ volume: v, prevVolume: v > 0 ? v : prevVolume });
    getStore().then((s) => s.set("volume", v).then(() => s.save()));
    // 桌面歌词可见时回推音量，保持调节条状态同步
    if (get().desktopLyricsVisible) {
      emitDesktopLyricsPlayback(audioRef?.currentTime);
    }
  },

  toggleMute: () => {
    const state = get();
    const restore = state.prevVolume > 0 ? state.prevVolume : 0.7;
    state.setVolume(state.volume > 0 ? 0 : restore);
  },

  // 心动模式：根据基准歌曲拉取相似歌曲并追加到心动队列（自动去重已播放/已排队歌曲）
  loadHeartbeatSongs: async (baseSong) => {
    if (!baseSong || baseSong.provider !== "netease") return;
    const state = get();
    // 一次只允许一个拉取任务，避免快速切歌时并发请求造成队列错乱
    if (state.heartbeatLoading) return;
    set({ heartbeatLoading: true });
    try {
      const songs = await invoke<Song[]>("music_simi_song", { id: baseSong.id, limit: 20 });
      // 去重：排除当前播放队列、心动队列、已播放过的相似歌曲
      const playedIds = new Set<string>([...state.playQueue.map((s) => s.id), ...state.heartbeatPlayedIds]);
      const queueIds = new Set(state.heartbeatQueue.map((s) => s.id));
      const currentId = get().currentSong?.id;
      const fresh = songs.filter(
        (s) => s.id && !playedIds.has(s.id) && !queueIds.has(s.id) && s.id !== currentId
      );
      if (fresh.length > 0) {
        set((st) => ({ heartbeatQueue: [...st.heartbeatQueue, ...fresh] }));
      }
    } catch (e) {
      console.error("[Music] loadHeartbeatSongs failed:", e);
    } finally {
      set({ heartbeatLoading: false });
    }
  },

  togglePlayMode: () => {
    const modes: PlayMode[] = ["list", "heartbeat", "shuffle", "one"];
    const current = modes.indexOf(get().playMode);
    const next = modes[(current + 1) % modes.length];
    // 心动模式：仅"我喜欢"歌单（网易云）可用，否则自动切换为随机播放
    if (next === "heartbeat") {
      const st = get();
      const usable = st.playbackSource === "netease"
        && st.playQueue.length > 0
        && st.playQueue.every((s) => st.likedSongIds.has(s.id));
      if (!usable) {
        set({ playMode: "shuffle", heartbeatQueue: [] });
        getStore().then((s) => s.set("playMode", "shuffle").then(() => s.save()));
        emitDesktopLyricsPlayback();
        return;
      }
    }
    // 离开心动模式时清空相似歌曲队列，防止残留旧数据
    set({ playMode: next, heartbeatQueue: next === "heartbeat" ? get().heartbeatQueue : [] });
    getStore().then((s) => s.set("playMode", next).then(() => s.save()));
    // 进入心动模式：以当前歌曲为基准预拉相似歌曲
    if (next === "heartbeat") {
      get().loadHeartbeatSongs(get().currentSong);
    }
    emitDesktopLyricsPlayback();
  },

  setCurrentTime: (t) => set({ currentTime: t }),
  setDuration: (d) => set({ duration: d }),

  setPlaybackSpeed: (speed) => {
    const clamped = Math.min(2, Math.max(0.5, speed));
    set({ playbackSpeed: clamped });
    const audio = get().audioRef;
    if (audio) audio.playbackRate = clamped;
    getStore().then((s) => s.set("playbackSpeed", clamped).then(() => s.save()));
  },

  setSleepTimer: (minutes) => {
    if (!minutes) {
      stopSleepTicker();
      set({ sleepMinutes: null, sleepEndsAt: null, sleepRemainingSec: 0 });
      return;
    }
    // 用绝对时间戳而非累加秒数：窗口挂起、系统休眠后仍然按真实时间到点
    set({
      sleepMinutes: minutes,
      sleepEndsAt: Date.now() + minutes * 60_000,
      sleepRemainingSec: minutes * 60,
      sleepAfterTrack: false,
    });
    startSleepTicker();
  },

  setSleepAfterTrack: (on) => {
    if (!on) {
      set({ sleepAfterTrack: false });
      return;
    }
    stopSleepTicker();
    set({ sleepAfterTrack: true, sleepMinutes: null, sleepEndsAt: null, sleepRemainingSec: 0 });
  },

  // 「播完当前停止」到点：由 ended 监听调用，复位开关并提示
  finishAfterTrack: () => {
    set({ sleepAfterTrack: false });
    set({ musicToast: { type: "success", message: "已播完当前歌曲，停止播放" } });
  },

  setPlaybackQuality: async (quality) => {
    const state = get();
    set({ playbackQuality: quality });
    getStore().then((s) => s.set("quality", quality).then(() => s.save()));

    const song = state.currentSong;
    const audio = state.audioRef;
    if (!song || !audio || !audio.src) return;

    const requestSeq = ++qualitySwitchSeq;
    const requestedSongKey = songRequestKey(song);
    try {
        const result = song.provider === "kugou"
          ? await invoke<SongUrlResult>("kugou_song_url", {
              hash: song.hash || song.id,
              albumId: song.album_id,
              albumAudioId: song.album_audio_id,
              quality,
              hqHash: song.hq_hash,
              sqHash: song.sq_hash,
              resHash: song.res_hash,
            })
          : song.provider === "qqmusic"
          ? await invoke<SongUrlResult>("qq_song_url", {
              mid: song.mid || song.id,
              mediaMid: song.media_mid,
              quality,
            })
          : song.provider === "migu"
          ? await invoke<SongUrlResult>("migu_song_url", {
              contentId: song.content_id || song.id,
              copyrightId: song.id,
              quality,
            })
          : song.provider === "qishui"
          ? await invoke<SongUrlResult>("qishui_song_url", {
              id: song.id,
              quality,
            })
          : await invoke<SongUrlResult>("music_song_url", {
              id: song.id,
              quality,
            });
        if (result.playable && result.url) {
          const audioUrl = await getProxyAudioUrl(result.url, state.proxyPort);
          const latest = get();
          if (
            !isCurrentQualitySwitch(
              requestSeq,
              qualitySwitchSeq,
              requestedSongKey,
              songRequestKey(latest.currentSong),
              latest.audioRef === audio,
            )
          ) {
            return;
          }

          // 网络请求返回后再读取真实播放态：等待期间用户主动暂停时不得被旧快照强行续播。
          const resumePlan = planQualityResume({
            storeIsPlaying: latest.isPlaying,
            audioPaused: audio.paused,
            audioEnded: audio.ended,
            currentTime: audio.currentTime,
            duration: audio.duration,
          });

          const applyNewSource = () => {
            const current = get();
            if (
              !isCurrentQualitySwitch(
                requestSeq,
                qualitySwitchSeq,
                requestedSongKey,
                songRequestKey(current.currentSong),
                current.audioRef === audio,
              )
            ) {
              return;
            }
            try {
              const duration = audio.duration;
              audio.currentTime =
                Number.isFinite(duration) && duration > 0
                  ? Math.min(resumePlan.resumeAt, duration)
                  : resumePlan.resumeAt;
            } catch {
              // 个别音频源不允许立即 seek；保留新音源从 0 开始，避免阻断播放。
            }
            if (resumePlan.shouldResume) {
              audio.play().catch(() => {});
            }
            set({
              currentQuality: qualityLabel(result.quality),
              currentBitrate: result.br,
            });
          };

          audio.src = audioUrl;
          if (audio.readyState >= 1) {
            applyNewSource();
          } else {
            audio.addEventListener("loadedmetadata", applyNewSource, { once: true });
          }
        }
      } catch (e) {
        if (requestSeq === qualitySwitchSeq) {
          console.error("Failed to switch quality:", e);
          notifyQishuiDepsMissing(e);
        }
      }
  },
} satisfies Partial<MusicState>);
