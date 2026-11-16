// 自 music-store.ts 拆出：桌面歌词切片（含独立音乐窗口的开关命令）
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { buildKaraokeLines } from "@/lib/karaoke-lyrics";
import { getStore } from "./internals";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";
import { startTimeSync, stopTimeSync } from "./player.slice";


export const createDesktopLyricsSlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  desktopLyricsVisible: false,
  desktopLyricsFontSize: 36,
  desktopLyricsFontFamily: "",
  desktopLyricsHighlightColor: "#FFD700",
  desktopLyricsBaseColor: "rgba(255,255,255,0.35)",
  desktopLyricsLineCount: 2,
  desktopLyricsLocked: false,
  desktopLyricsShowTranslation: true,
  desktopLyricsHideUnlockBtn: false,
  // ══ 桌面歌词 Actions ══
  toggleDesktopLyrics: async () => {
    const visible = !get().desktopLyricsVisible;
    await get().setDesktopLyricsVisible(visible);
  },

  setDesktopLyricsVisible: async (visible) => {
    set({ desktopLyricsVisible: visible });
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const win = await WebviewWindow.getByLabel("desktop-lyrics");
      if (win) {
        if (visible) {
          await win.show();
          await win.setFocus();
          startTimeSync();
          // 发送当前歌曲数据（此时新窗口可能还没挂载，listener 尚未注册）
          get().emitDesktopLyricsData();
          get().emitDesktopLyricsSettings();
          emit("desktop-lyrics:state", {
            isPlaying: get().isPlaying,
            playMode: get().playMode,
            volume: get().volume,
          });
          // 延迟重推：给桌面歌词窗口足够时间完成 React 挂载和 listener 注册
          [1500, 3000].forEach((ms) => {
            setTimeout(() => {
              if (get().desktopLyricsVisible) {
                get().emitDesktopLyricsData();
                get().emitDesktopLyricsSettings();
                emit("desktop-lyrics:state", {
                  isPlaying: get().isPlaying,
                  playMode: get().playMode,
                  volume: get().volume,
                });
              }
            }, ms);
          });
        } else {
          await win.hide();
          stopTimeSync();
          // 关闭桌面歌词时同时重置锁定状态，防止重启后残留锁定状态
          await get().setDesktopLyricsLocked(false);
          // 通知桌面歌词页面解锁并停止轮询，防止在隐藏窗口后仍显示解锁按钮
          emit("desktop-lyrics:settings", {
            fontSize: get().desktopLyricsFontSize,
            highlightColor: get().desktopLyricsHighlightColor,
            baseColor: get().desktopLyricsBaseColor,
            lineCount: get().desktopLyricsLineCount,
            isLocked: false,
            showTranslation: get().desktopLyricsShowTranslation,
            hideUnlockBtn: get().desktopLyricsHideUnlockBtn,
          });
        }
      }
    } catch (e) {
      console.error("[DesktopLyrics] toggle failed:", e);
    }
  },

  setDesktopLyricsFontSize: async (size) => {
    set({ desktopLyricsFontSize: size });
    getStore().then((s) => s.set("desktopLyricsFontSize", size).then(() => s.save()));
    get().emitDesktopLyricsSettings();
  },

  setDesktopLyricsFontFamily: async (family) => {
    set({ desktopLyricsFontFamily: family });
    getStore().then((s) => s.set("desktopLyricsFontFamily", family).then(() => s.save()));
    get().emitDesktopLyricsSettings();
  },

  setDesktopLyricsHighlightColor: async (color) => {
    set({ desktopLyricsHighlightColor: color });
    getStore().then((s) => s.set("desktopLyricsHighlightColor", color).then(() => s.save()));
    get().emitDesktopLyricsSettings();
  },

  setDesktopLyricsBaseColor: async (color) => {
    set({ desktopLyricsBaseColor: color });
    getStore().then((s) => s.set("desktopLyricsBaseColor", color).then(() => s.save()));
    get().emitDesktopLyricsSettings();
  },

  setDesktopLyricsLineCount: async (count) => {
    set({ desktopLyricsLineCount: count });
    getStore().then((s) => s.set("desktopLyricsLineCount", count).then(() => s.save()));
    get().emitDesktopLyricsSettings();
  },

  setDesktopLyricsLocked: async (locked) => {
    set({ desktopLyricsLocked: locked });
    const s = await getStore();
    await s.set("desktopLyricsLocked", locked);
    await s.save();
  },

  setDesktopLyricsShowTranslation: async (show) => {
    set({ desktopLyricsShowTranslation: show });
    getStore().then((s) => s.set("desktopLyricsShowTranslation", show).then(() => s.save()));
    get().emitDesktopLyricsSettings();
  },

  setDesktopLyricsHideUnlockBtn: async (hide) => {
    set({ desktopLyricsHideUnlockBtn: hide });
    getStore().then((s) => s.set("desktopLyricsHideUnlockBtn", hide).then(() => s.save()));
    get().emitDesktopLyricsSettings();
  },

  toggleDesktopLyricsHideUnlockBtn: async () => {
    await get().setDesktopLyricsHideUnlockBtn(!get().desktopLyricsHideUnlockBtn);
  },

  emitDesktopLyricsSettings: () => {
    const s = get();
    emit("desktop-lyrics:settings", {
      fontSize: s.desktopLyricsFontSize,
      fontFamily: s.desktopLyricsFontFamily,
      highlightColor: s.desktopLyricsHighlightColor,
      baseColor: s.desktopLyricsBaseColor,
      lineCount: s.desktopLyricsLineCount,
      isLocked: s.desktopLyricsLocked,
      showTranslation: s.desktopLyricsShowTranslation,
      hideUnlockBtn: s.desktopLyricsHideUnlockBtn,
    });
  },

  // ══ 独立音乐窗口：窗口本身由 Rust 按需创建（label = "music-window"），
  // 这里只负责发命令，供主窗口的入口按钮调用，避免每个组件各写一遍 invoke ══
  openMusicWindow: async () => {
    try {
      await invoke("music_window_open");
    } catch (e) {
      console.error("[MusicWindow] 打开独立音乐窗口失败:", e);
    }
  },

  closeMusicWindow: async () => {
    try {
      await invoke("music_window_close");
    } catch (e) {
      console.error("[MusicWindow] 关闭独立音乐窗口失败:", e);
    }
  },

  isMusicWindowOpen: async () => {
    try {
      return await invoke<boolean>("music_window_status");
    } catch {
      return false;
    }
  },

  emitDesktopLyricsData: () => {
    const s = get();
    const karaokeLines = buildKaraokeLines(s.currentLyrics);
    emit("desktop-lyrics:data", {
      song: s.currentSong,
      karaokeLines,
      currentTime: s.audioRef?.currentTime ?? 0,
      isPlaying: s.isPlaying,
    });
  },
} satisfies Partial<MusicState>);
