// 自 music-store.ts 拆出：本地导入歌曲切片
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { Song } from "@/types/music";
import { getStore, serializeLocalSong, LocalSongInfoPayload, mergeLocalSongInfos, repairLocalCovers } from "./internals";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";


export const createLocalSlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  localSongs: [],
  importingLocal: false,
  // ── 本地导入歌曲 Actions ──
  loadLocalSongs: async () => {
    try {
      const s = await getStore();
      const stored = await s.get<Song[]>("localSongs");
      // 恢复封面：有缓存文件路径时用 asset 协议 URL，否则保留原 cover（兼容历史 data URI）
      const restored = (Array.isArray(stored) ? stored : []).map((song) =>
        song._localCoverPath
          ? { ...song, cover: convertFileSrc(song._localCoverPath) }
          : song
      );
      set({ localSongs: restored });
      // 后台自愈：封面缓存文件可能已被清理，失效时从音频重新提取（不阻塞启动）
      void repairLocalCovers(set, get);
    } catch {
      set({ localSongs: [] });
    }
  },

  importLocalSongs: async (paths) => {
    set({ importingLocal: true });
    try {
      const infos = await invoke<LocalSongInfoPayload[]>("import_local_music", { paths });
      return await mergeLocalSongInfos(infos, set, get);
    } catch (e) {
      console.error("Import local songs failed:", e);
      return { count: 0, noCoverCount: 0 };
    } finally {
      set({ importingLocal: false });
    }
  },

  importLocalFolder: async (folder) => {
    set({ importingLocal: true });
    try {
      const infos = await invoke<LocalSongInfoPayload[]>("import_local_music_folder", { folder });
      return await mergeLocalSongInfos(infos, set, get);
    } catch (e) {
      console.error("Import local music folder failed:", e);
      return { count: 0, noCoverCount: 0 };
    } finally {
      set({ importingLocal: false });
    }
  },

  setImportingLocal: (importing) => set({ importingLocal: importing }),

  removeLocalSong: async (id) => {
    const victim = get().localSongs.find((s) => s.id === id);
    set((state) => ({ localSongs: state.localSongs.filter((s) => s.id !== id) }));
    try {
      const s = await getStore();
      const list = get().localSongs.map(serializeLocalSong);
      await s.set("localSongs", list);
      await s.save();
      // 清理孤儿封面缓存：仅当没有其他歌曲共用同一封面文件（同目录歌曲会共享）
      const orphan = victim?._localCoverPath;
      if (orphan && !get().localSongs.some((song) => song._localCoverPath === orphan)) {
        await invoke("delete_cover_cache_files", { paths: [orphan] }).catch(() => {});
      }
    } catch (e) {
      console.error("Remove local song persist failed:", e);
    }
  },

  clearLocalSongs: async () => {
    // 清空前收集全部封面缓存路径（去重），清空后同步删除，避免缓存目录无限膨胀
    const coverPaths = Array.from(
      new Set(
        get()
          .localSongs.map((s) => s._localCoverPath)
          .filter(Boolean)
      )
    ) as string[];
    set({ localSongs: [] });
    try {
      const s = await getStore();
      await s.set("localSongs", []);
      await s.save();
      if (coverPaths.length > 0) {
        await invoke("delete_cover_cache_files", { paths: coverPaths }).catch(() => {});
      }
    } catch (e) {
      console.error("Clear local songs persist failed:", e);
    }
  },
} satisfies Partial<MusicState>);
