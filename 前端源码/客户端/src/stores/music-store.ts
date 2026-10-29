// 自 music-store.ts 拆出：音乐播放器 store 聚合入口（各状态切片见 ./music/ 目录）。
// 对外导出的名称与签名保持不变：useMusicStore / coverProxyUrl / stopTimeSync / cleanupMusicListeners。
import { create } from "zustand";
import type { MusicState } from "./music/state";
import { createPlayerSlice } from "./music/player.slice";
import { createLocalSlice } from "./music/local.slice";
import { createLoginSlice } from "./music/login.slice";
import { createSearchSlice } from "./music/search.slice";
import { createQishuiSlice } from "./music/qishui.slice";
import { createLibrarySlice } from "./music/library.slice";
import { createLyricsSlice } from "./music/lyrics.slice";
import { createSettingsSlice } from "./music/settings.slice";
import { createDesktopLyricsSlice } from "./music/desktop-lyrics.slice";
import { createCommentsSlice } from "./music/comments.slice";
import { createHistorySlice } from "./music/history.slice";

export { coverProxyUrl } from "./music/internals";
export { stopTimeSync, cleanupMusicListeners } from "./music/player.slice";

export const useMusicStore = create<MusicState>()((set, get) => ({
  ...createPlayerSlice(set, get),
  ...createLocalSlice(set, get),
  ...createLoginSlice(set, get),
  ...createSearchSlice(set, get),
  ...createQishuiSlice(set, get),
  ...createLibrarySlice(set, get),
  ...createLyricsSlice(set, get),
  ...createSettingsSlice(set, get),
  ...createDesktopLyricsSlice(set, get),
  ...createCommentsSlice(set, get),
  ...createHistorySlice(set, get),
}));
