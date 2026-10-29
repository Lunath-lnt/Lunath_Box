// 自 music-store.ts 拆出：持久化播放历史切片
import { convertFileSrc } from "@tauri-apps/api/core";
import { Store } from "@tauri-apps/plugin-store";
import type { PlayHistoryEntry } from "@/types/music";
import { getStore, MAX_PERSIST_HISTORY, schedulePersistHistory, flushPersistHistory } from "./internals";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";


export const createHistorySlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  playHistoryList: [],
  // ── 播放历史 Actions（跨平台持久化）──
  loadPlayHistoryList: async () => {
    try {
      const s = await getStore();
      const stored = await s.get<PlayHistoryEntry[]>("playHistoryList");
      const diskList = (Array.isArray(stored) ? stored : []).filter((e) => e?.song?.name && e.playedAt);
      const diskHeadAt = diskList[0]?.playedAt ?? 0;
      // 读盘是异步的（Store.load 要等 IPC）：期间可能又播了歌，内存里已是新列表。
      // 直接拿磁盘快照覆盖会把刚播的那条抹掉（表现为「在列表里播了不更新，重进页面才更新」），
      // 所以这里做并集：同平台同曲只留 playedAt 更新的一条（同时自愈旧重复数据），跨平台互不影响
      const merged = new Map<string, PlayHistoryEntry>();
      for (const e of [...diskList, ...get().playHistoryList]) {
        const key = `${e.song.provider}-${e.song.id}`;
        const prev = merged.get(key);
        if (prev && prev.playedAt >= e.playedAt) continue;
        // 本地歌曲封面：存的是缓存文件路径，重新转 asset 协议 URL（与 loadLocalSongs 一致）
        merged.set(
          key,
          e.song._localCoverPath
            ? { ...e, song: { ...e.song, cover: convertFileSrc(e.song._localCoverPath) } }
            : e
        );
      }
      const list = Array.from(merged.values())
        .sort((a, b) => b.playedAt - a.playedAt)
        .slice(0, MAX_PERSIST_HISTORY);
      set({ playHistoryList: list });
      // 内存里有比磁盘更新的记录（上面的竞态）：回写一次，避免下次启动又读到旧快照
      const memHeadAt = list[0]?.playedAt ?? 0;
      if (memHeadAt > diskHeadAt) schedulePersistHistory();
    } catch {
      set({ playHistoryList: [] });
    }
  },

  removePlayHistoryEntry: (provider, id) => {
    set((state) => ({
      playHistoryList: state.playHistoryList.filter(
        (e) => !(e.song.provider === provider && e.song.id === id)
      ),
    }));
    schedulePersistHistory();
  },

  clearPlayHistoryList: async () => {
    // 只清记录，不动本地封面缓存文件：同一文件可能正被 localSongs 共享
    set({ playHistoryList: [] });
    flushPersistHistory();
  },
} satisfies Partial<MusicState>);
