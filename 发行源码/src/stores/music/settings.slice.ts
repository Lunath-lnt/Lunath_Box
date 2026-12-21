// 自 music-store.ts 拆出：界面与播放器设置切片（歌词样式/彩胶/灵动岛/封面/媒体键/代理端口）
import { getStore, pushSmtc } from "./internals";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";


export const createSettingsSlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  lyricsFontSize: 18,
  lyricsHighlightColor: "#fff0b8",
  vinylColorMode: "auto",
  vinylCustomColor: "#E8B04B",
  expandedStyle: "modern",
  musicToast: null,
  dynamicEnabled: false,
  coverFilmEffect: false,
  mediaKeysEnabled: true,
  queueAutoFollow: true,
  proxyPort: 0,
  setLyricsFontSize: async (size) => {
    set({ lyricsFontSize: size });
    getStore().then((s) => s.set("lyricsFontSize", size).then(() => s.save()));
  },

  setLyricsHighlightColor: async (color) => {
    set({ lyricsHighlightColor: color });
    getStore().then((s) => s.set("lyricsHighlightColor", color).then(() => s.save()));
  },

  setExpandedStyle: async (style) => {
    set({ expandedStyle: style });
    getStore().then((s) => s.set("expandedStyle", style).then(() => s.save()));
  },

  setVinylColorMode: async (mode) => {
    set({ vinylColorMode: mode });
    getStore().then((s) => s.set("vinylColorMode", mode).then(() => s.save()));
  },

  setVinylCustomColor: async (color) => {
    set({ vinylCustomColor: color });
    getStore().then((s) => s.set("vinylCustomColor", color).then(() => s.save()));
  },

  setDynamicEnabled: async (enabled) => {
    set({ dynamicEnabled: enabled });
    getStore().then((s) => s.set("dynamicEnabled", enabled).then(() => s.save()));
  },

  setCoverFilmEffect: async (enabled) => {
    set({ coverFilmEffect: enabled });
    getStore().then((s) => s.set("coverFilmEffect", enabled).then(() => s.save()));
  },

  // 键盘媒体键控制（仅更新内存态；持久化由设置页「高级」开关负责）
  setMediaKeysEnabled: (enabled) => {
    set({ mediaKeysEnabled: enabled });
  },
  setQueueAutoFollow: (enabled) => {
    set({ queueAutoFollow: enabled });
    getStore().then((s) => s.set("queueAutoFollow", enabled).then(() => s.save()));
  },

  // 立即重推一次当前播放状态到系统媒体会话（无歌时清除会话）
  refreshSmtc: () => {
    pushSmtc(true);
  },
} satisfies Partial<MusicState>);
