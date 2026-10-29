// 自 music-store.ts 拆出：歌词加载切片
import { invoke } from "@tauri-apps/api/core";
import type { Lyrics, Song } from "@/types/music";
import { getStore, serializeLocalSong } from "./internals";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";


export const createLyricsSlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  currentLyrics: null,
  currentLyricsSongId: null,
  loadingLyrics: false,
  loadLyrics: async (songId) => {
    set({ loadingLyrics: true });
    try {
      const lyrics = await invoke<Lyrics>("music_lyric", { id: songId });
      set({ currentLyrics: lyrics });
      if (get().desktopLyricsVisible) {
        get().emitDesktopLyricsData();
      }
    } catch {
      set({ currentLyrics: null });
      if (get().desktopLyricsVisible) {
        get().emitDesktopLyricsData();
      }
    } finally {
      set({ loadingLyrics: false });
    }
  },

  loadLyricsForSong: async (song) => {
    // 本地导入歌曲：读取同目录的同名 .lrc 歌词文件
    if (song.provider === "local") {
      // 加载期间清空归属标记，避免用残留的旧歌词（切歌时 currentLyrics 不立即清空）误判布局
      set({ loadingLyrics: true, currentLyricsSongId: null });
      try {
        let hasLyric = false;
        const localPath = song._localPath || song.hash || "";
        if (localPath) {
          const lrcText = await invoke<string>("get_local_lyric", { path: localPath });
          if (lrcText && lrcText.trim()) {
            hasLyric = true;
            set({ currentLyrics: { lyric: lrcText }, currentLyricsSongId: song.id });
            if (get().desktopLyricsVisible) {
              get().emitDesktopLyricsData();
            }
          }
        }
        if (!hasLyric) {
          set({ currentLyrics: null, currentLyricsSongId: song.id });
          if (get().desktopLyricsVisible) {
            get().emitDesktopLyricsData();
          }
        }
        // 自愈：歌词文件在导入后被新增/删除时，同步歌曲标识并持久化
        if (hasLyric !== !!song._localHasLyric) {
          set((state) => {
            const st = state as { localSongs: Song[]; currentSong: Song | null };
            const nextLocal = st.localSongs.map((s) =>
              s.id === song.id ? { ...s, _localHasLyric: hasLyric } : s
            );
            const cur = st.currentSong;
            // 同步当前播放歌曲的标识：历史导入的歌曲首次播放时也能立即显示歌词面板
            return cur && cur.id === song.id
              ? { localSongs: nextLocal, currentSong: { ...cur, _localHasLyric: hasLyric } }
              : { localSongs: nextLocal };
          });
          try {
            const s = await getStore();
            await s.set("localSongs", get().localSongs.map(serializeLocalSong));
            await s.save();
          } catch (e) {
            console.error("Sync local lyric flag persist failed:", e);
          }
        }
      } catch {
        set({ currentLyrics: null });
        if (get().desktopLyricsVisible) {
          get().emitDesktopLyricsData();
        }
      } finally {
        set({ loadingLyrics: false });
      }
      return;
    }
    set({ loadingLyrics: true });
    try {
      const lyrics = song.provider === "kugou"
        ? await invoke<Lyrics>("kugou_lyric", {
            hash: song.hash || song.id,
            albumAudioId: song.album_audio_id,
            duration: Math.floor(song.duration / 1000),
          })
        : song.provider === "qqmusic"
        ? await invoke<Lyrics>("qq_lyric", {
            mid: song.mid || song.id,
            id: song.id,
          })
        : song.provider === "migu"
        ? await invoke<Lyrics>("migu_lyric", {
            contentId: song.content_id || song.id,
            copyrightId: song.id,
          })
        : song.provider === "qishui"
        ? await invoke<Lyrics>("qishui_lyric", { id: song.id })
        : await invoke<Lyrics>("music_lyric", { id: song.id });
      set({ currentLyrics: lyrics });
      if (get().desktopLyricsVisible) {
        get().emitDesktopLyricsData();
      }
    } catch {
      set({ currentLyrics: null });
      if (get().desktopLyricsVisible) {
        get().emitDesktopLyricsData();
      }
    } finally {
      set({ loadingLyrics: false });
    }
  },
} satisfies Partial<MusicState>);
