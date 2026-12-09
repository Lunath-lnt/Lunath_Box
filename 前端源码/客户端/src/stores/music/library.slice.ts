// 自 music-store.ts 拆出：曲库切片（用户歌单/歌单曲目/红心/推荐/榜单/订阅）
import { invoke } from "@tauri-apps/api/core";
import type { Playlist, Song } from "@/types/music";
import { getStore } from "./internals";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";
import { MAX_PLAY_QUEUE } from "./player.slice";


export const createLibrarySlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  userPlaylists: [],
  userPlaylistsError: "",
  leftPlaylistTracks: [],
  leftPlaylistMeta: null,
  rightPlaylistTracks: [],
  rightPlaylistMeta: null,
  leftPlaylistTotalTrackIds: [],
  rightPlaylistTotalTrackIds: [],
  leftPlaylistLoadingMore: false,
  leftPlaylistLoadingAll: false,
  rightPlaylistLoadingMore: false,
  likedSongIds: new Set(),
  recommendations: [],
  recommendSongs: [],
  dailyRecommendPlaylists: [],
  officialCharts: [],
  loadingPlaylists: false,
  loadingLeftTracks: false,
  loadingRightTracks: false,
  loadUserPlaylists: async () => {
    await get().loadUserPlaylistsFor(get().playbackSource);
  },

  loadUserPlaylistsFor: async (provider) => {
    set({ loadingPlaylists: true, userPlaylistsError: "" });
    try {
      const cmd = provider === "kugou" ? "kugou_user_playlists"
        : provider === "qqmusic" ? "qq_user_playlists"
        : provider === "migu" ? "migu_user_playlists"
        : provider === "qishui" ? "qishui_user_playlists"
        : "music_user_playlist";
      const playlists = await invoke<Playlist[]>(cmd);
      set({ userPlaylists: playlists, userPlaylistsError: "" });
    } catch (e) {
      const msg = typeof e === "string" && e ? e : "歌单获取失败，登录可能已过期";
      set({ userPlaylists: [], userPlaylistsError: msg });
      // 酷狗/QQ/咪咕/汽水 登录态失效时刷新登录状态，让界面提示重新登录
      if (provider === "kugou" || provider === "qqmusic" || provider === "migu" || provider === "qishui") {
        get().loginStatusFor(provider);
      }
    } finally {
      set({ loadingPlaylists: false });
    }
  },
  loadLeftPlaylistTracks: async (id) => {
    set({ loadingLeftTracks: true, leftPlaylistTracks: [], leftPlaylistMeta: null });
    try {
      const provider = get().playbackSource;
      const cmd = provider === "kugou" ? "kugou_playlist_tracks"
        : provider === "qqmusic" ? "qq_playlist_tracks"
        : provider === "migu" ? "migu_playlist_tracks"
        : provider === "qishui" ? "qishui_playlist_tracks"
        : "music_playlist_tracks";
      const [meta, songs] = await invoke<[Playlist, Song[]]>(cmd, { id });
      set({ leftPlaylistMeta: meta, leftPlaylistTracks: songs });
    } catch {
      set({ leftPlaylistTracks: [] });
    } finally {
      set({ loadingLeftTracks: false });
    }
  },


  loadMoreLeftPlaylistTracks: async () => {
    const state = get();
    const id = state.leftPlaylistMeta?.id;
    const total = state.leftPlaylistMeta?.track_count ?? 0;
    if (!id || state.leftPlaylistLoadingMore) return;
    const start = state.leftPlaylistTracks.length;
    if (start >= total) return;
    set({ leftPlaylistLoadingMore: true });
    try {
      const provider = get().playbackSource;
      const cmd = provider === "kugou" ? "kugou_playlist_tracks_range"
        : provider === "qqmusic" ? "qq_playlist_tracks_range"
        : provider === "migu" ? "migu_playlist_tracks_range"
        : "music_playlist_tracks_range";
      const songs = await invoke<Song[]>(cmd, { id, start, count: 50 });
      set((s) => {
        // 如果当前播放队列是从左侧歌单播放的，同步追加（去重）
        const shouldSync = s.playQueue.length > 0
          && s.playQueue[s.currentIndex]?.id === s.currentSong?.id
          && s.leftPlaylistTracks.length > 0
          && s.leftPlaylistTracks[0]?.id === s.playQueue[0]?.id;
        if (shouldSync) {
          const queueIds = new Set(s.playQueue.map((q) => q.id));
          const unique = songs.filter((song) => !queueIds.has(song.id));
          return {
            leftPlaylistTracks: [...s.leftPlaylistTracks, ...songs],
            playQueue: unique.length > 0 ? [...s.playQueue, ...unique] : s.playQueue,
          };
        }
        return {
          leftPlaylistTracks: [...s.leftPlaylistTracks, ...songs],
        };
      });
    } catch (e) {
      console.error("loadMore left failed:", e);
    } finally {
      set({ leftPlaylistLoadingMore: false });
    }
  },

  // 歌单内搜索：一次性把当前歌单全部剩余曲目拉齐到 leftPlaylistTracks
  loadAllLeftPlaylistTracks: async () => {
    const state = get();
    const id = state.leftPlaylistMeta?.id;
    const total = state.leftPlaylistMeta?.track_count ?? 0;
    if (!id || total === 0) return;
    // 已加载完或已在加载中则直接返回
    if (state.leftPlaylistTracks.length >= total || state.leftPlaylistLoadingAll) return;
    set({ leftPlaylistLoadingAll: true });
    try {
      const provider = get().playbackSource;
      const cmd = provider === "kugou" ? "kugou_playlist_tracks_range"
        : provider === "qqmusic" ? "qq_playlist_tracks_range"
        : provider === "migu" ? "migu_playlist_tracks_range"
        : "music_playlist_tracks_range";
      // 循环拉取剩余所有页；任一页返回空或报错即退出，避免死循环
      for (;;) {
        const s = get();
        const start = s.leftPlaylistTracks.length;
        if (s.leftPlaylistMeta?.id !== id || start >= total) break;
        let songs: Song[] = [];
        try {
          songs = await invoke<Song[]>(cmd, { id, start, count: 50 });
        } catch (e) {
          console.error("loadAll left page failed:", e);
          break;
        }
        if (songs.length === 0) break;
        set((s) => {
          // 「播放全部」后台续载：若当前队列正是该歌单播放的，新页曲目去重后同步追加进队列
          const shouldSync = s.playQueue.length > 0
            && s.playQueue[s.currentIndex]?.id === s.currentSong?.id
            && s.leftPlaylistTracks.length > 0
            && s.leftPlaylistTracks[0]?.id === s.playQueue[0]?.id;
          if (shouldSync) {
            const queueIds = new Set(s.playQueue.map((q) => q.id));
            const unique = songs.filter((song) => !queueIds.has(song.id));
            const remaining = MAX_PLAY_QUEUE - s.playQueue.length;
            const toAdd = unique.slice(0, Math.max(0, remaining));
            return {
              leftPlaylistTracks: [...s.leftPlaylistTracks, ...songs],
              playQueue: toAdd.length > 0 ? [...s.playQueue, ...toAdd] : s.playQueue,
            };
          }
          return {
            leftPlaylistTracks: [...s.leftPlaylistTracks, ...songs],
          };
        });
      }
    } finally {
      set({ leftPlaylistLoadingAll: false });
    }
  },

  loadRightPlaylistTracks: async (id) => {
    set({ loadingRightTracks: true, rightPlaylistTracks: [], rightPlaylistMeta: null });
    try {
      const provider = get().playbackSource;
      const cmd = provider === "kugou" ? "kugou_playlist_tracks"
        : provider === "qqmusic" ? "qq_playlist_tracks"
        : provider === "migu" ? "migu_playlist_tracks"
        : provider === "qishui" ? "qishui_playlist_tracks"
        : "music_playlist_tracks";
      const [meta, songs] = await invoke<[Playlist, Song[]]>(cmd, { id });
      set({ rightPlaylistMeta: meta, rightPlaylistTracks: songs });
    } catch {
      set({ rightPlaylistTracks: [] });
    } finally {
      set({ loadingRightTracks: false });
    }
  },

  // QQ/咪咕榜单歌曲加载 (榜单不是普通歌单, 走各自榜单歌曲接口; meta 由前端提供)
  loadRightRankTracks: async (rankId) => {
    set({ loadingRightTracks: true, rightPlaylistTracks: [] });
    try {
      const provider = get().playbackSource;
      const songs = provider === "migu"
        ? await invoke<Song[]>("migu_rank_songs", { rankId, limit: 100 })
        : await invoke<Song[]>("qq_rank_songs", { rankId, limit: 99999 });
      set({ rightPlaylistTracks: songs });
    } catch {
      set({ rightPlaylistTracks: [] });
    } finally {
      set({ loadingRightTracks: false });
    }
  },

  loadMoreRightPlaylistTracks: async () => {
    const state = get();
    const id = state.rightPlaylistMeta?.id;
    const total = state.rightPlaylistMeta?.track_count ?? 0;
    if (!id || state.rightPlaylistLoadingMore) return;
    const start = state.rightPlaylistTracks.length;
    if (start >= total) return;
    set({ rightPlaylistLoadingMore: true });
    try {
      const provider = get().playbackSource;
      const cmd = provider === "kugou" ? "kugou_playlist_tracks_range"
        : provider === "qqmusic" ? "qq_playlist_tracks_range"
        : provider === "migu" ? "migu_playlist_tracks_range"
        : "music_playlist_tracks_range";
      const songs = await invoke<Song[]>(cmd, { id, start, count: 50 });
      set((s) => {
        const shouldSync = s.playQueue.length > 0
          && s.playQueue[s.currentIndex]?.id === s.currentSong?.id
          && s.rightPlaylistTracks.length > 0
          && s.rightPlaylistTracks[0]?.id === s.playQueue[0]?.id;
        if (shouldSync) {
          const queueIds = new Set(s.playQueue.map((q) => q.id));
          const unique = songs.filter((song) => !queueIds.has(song.id));
          return {
            rightPlaylistTracks: [...s.rightPlaylistTracks, ...songs],
            playQueue: unique.length > 0 ? [...s.playQueue, ...unique] : s.playQueue,
          };
        }
        return {
          rightPlaylistTracks: [...s.rightPlaylistTracks, ...songs],
        };
      });
    } catch (e) {
      console.error("loadMore right failed:", e);
    } finally {
      set({ rightPlaylistLoadingMore: false });
    }
  },

  loadLikedList: async () => {
    try {
      const provider = get().playbackSource;
      if (provider === "kugou") {
        // 酷狗: 从"我喜欢"歌单获取已喜欢的歌曲 hash 列表
        // 不吞失败：拉取失败时保留当前红心集合，避免「点完赞后刷新失败 → 红心被清空」的错状态。
        // 仅在接口成功返回（含空数组）时覆盖。
        const hashes = await invoke<string[]>("kugou_liked_hashes");
        console.log("[Music] kugou liked songs loaded:", hashes.length);
        set({ likedSongIds: new Set(hashes) });
      } else if (provider === "qqmusic") {
        // QQ 音乐: 从"我喜欢"歌单获取已喜欢的歌曲 mid 列表
        // 同上：失败保留当前集合，不覆盖成空
        const mids = await invoke<string[]>("qq_liked_hashes");
        console.log("[Music] qq liked songs loaded:", mids.length);
        set({ likedSongIds: new Set(mids) });
      } else if (provider === "migu") {
        // 咪咕暂不支持红心读取
        set({ likedSongIds: new Set() });
      } else if (provider === "qishui") {
        // 汽水暂不支持红心读取
        set({ likedSongIds: new Set() });
      } else {
        const ids = await invoke<string[]>("music_likelist");
        console.log("[Music] liked songs loaded:", ids.length);
        set({ likedSongIds: new Set(ids) });
      }
    } catch (e) {
      console.error("[Music] loadLikedList failed:", e);
    }
  },

  toggleLike: async (songId) => {
    const provider = get().playbackSource;
    // QQ 音乐暂不支持写回红心
    if (provider === "qqmusic") {
      set({ musicToast: { type: "warning", message: "QQ 音乐当前仅支持读取账号收藏，暂不支持写回" } });
      return;
    }
    // 咪咕暂不支持红心
    if (provider === "migu") {
      set({ musicToast: { type: "warning", message: "咪咕音乐暂不支持红心收藏" } });
      return;
    }
    // 汽水暂不支持红心
    if (provider === "qishui") {
      set({ musicToast: { type: "warning", message: "汽水音乐暂不支持红心收藏" } });
      return;
    }
    const liked = get().likedSongIds.has(songId);
    console.log("[Music] toggleLike: provider=", provider, "songId=", songId, "liked=", liked);
    // 乐观更新：先改 UI，API 在后台执行
    const newSet = new Set(get().likedSongIds);
    if (liked) {
      newSet.delete(songId);
    } else {
      newSet.add(songId);
    }
    set({ likedSongIds: newSet });
    try {
      if (provider === "kugou") {
        // 酷狗: 需要完整的歌曲对象来执行喜欢/取消喜欢
        // 从多个来源查找完整歌曲对象 (currentSong → playQueue → searchResults → 歌单列表 → 推荐)
        let song = get().currentSong;
        if (!song || song.id !== songId) {
          song = get().playQueue.find((s) => s.id === songId) || null;
        }
        if (!song) {
          song = get().searchResults.find((s) => s.id === songId) || null;
        }
        if (!song) {
          song = get().leftPlaylistTracks.find((s) => s.id === songId) || null;
        }
        if (!song) {
          song = get().rightPlaylistTracks.find((s) => s.id === songId) || null;
        }
        if (!song) {
          song = get().recommendSongs.find((s) => s.id === songId) || null;
        }
        if (!song) {
          song = get().artistSongs.find((s) => s.id === songId) || null;
        }
        if (!song) {
          console.warn("[Music] toggleLike: song not found in any list, using minimal object");
          // 构造最小歌曲对象，QQ音乐需要 mid，酷狗需要 hash
          song = { provider, id: songId, hash: songId, mid: songId, name: "", artist: "", artists: [], album: "", cover: "", duration: 0, fee: 0, playable: true, language: 0 };
        }
        const likeCmd = provider === "kugou" ? "kugou_like_toggle" : "qq_like_toggle";
        await invoke(likeCmd, { song, like: !liked });
        // 刷新喜欢列表, 确保与服务器同步
        await get().loadLikedList();
        // 后台异步刷新歌单列表，更新"我喜欢"的歌单曲目数量
        get().loadUserPlaylists();
      } else {
        await invoke("music_like", { id: songId, like: !liked });
        // 刷新喜欢列表和歌单列表, 确保与服务器同步
        await get().loadLikedList();
        get().loadUserPlaylists();
      }
    } catch (e) {
      // 回滚
      console.error("Toggle like failed:", e, "provider:", provider, "songId:", songId, "like:", !liked);
      const rollback = new Set(get().likedSongIds);
      if (liked) {
        rollback.add(songId);
      } else {
        rollback.delete(songId);
      }
      set({ likedSongIds: rollback });
    }
  },
  loadRecommendations: async () => {
    try {
      const provider = get().playbackSource;
      if (provider === "kugou" || provider === "qqmusic") {
        // 酷狗/QQ 不显示推荐歌单 (QQ 推荐歌单接口受限, 与酷狗一致只显示榜单)
        set({ recommendations: [], recommendSongs: [], dailyRecommendPlaylists: [] });
      } else if (provider === "qishui") {
        // 汽水无推荐歌单接口：右侧面板改由「听歌模式」承担
        set({ recommendations: [], recommendSongs: [], dailyRecommendPlaylists: [] });
      } else if (provider === "migu") {
        // 咪咕: 歌单广场推荐 (填入 dailyRecommendPlaylists 由推荐区渲染)
        const playlists = await invoke<Playlist[]>("migu_recommend_playlists").catch(() => []);
        set({ recommendations: [], recommendSongs: [], dailyRecommendPlaylists: playlists });
      } else {
        const [songs, dailyPlaylists] = await Promise.all([
          invoke<Song[]>("music_recommend_songs").catch(() => []),
          invoke<Playlist[]>("music_recommend_resource").catch(() => []),
        ]);
        set({ recommendations: [], recommendSongs: songs, dailyRecommendPlaylists: dailyPlaylists });
      }
    } catch {
      // ignore
    }
  },

  loadOfficialCharts: async () => {
    // 酷狗平台: 加载酷狗官方排行榜
    if (get().playbackSource === "kugou") {
      try {
        const charts = await invoke<Playlist[]>("kugou_rank_list").catch(() => []);
        set({ officialCharts: charts });
        // 持久化缓存
        try {
          const s = await getStore();
          await s.set("officialCharts", charts);
          await s.save();
        } catch {}
      } catch {
        set({ officialCharts: [] });
      }
      return;
    }
    // QQ 音乐: 使用预设榜单 (榜单列表接口已失效, 后端返回实测可用的 topid)
    if (get().playbackSource === "qqmusic") {
      try {
        const charts = await invoke<Playlist[]>("qq_rank_list").catch(() => []);
        set({ officialCharts: charts });
        // 持久化缓存
        try {
          const s = await getStore();
          await s.set("officialCharts", charts);
          await s.save();
        } catch {}
      } catch {
        set({ officialCharts: [] });
      }
      return;
    }
    // 咪咕: 三个内置榜单 (热歌/新歌/原创)
    if (get().playbackSource === "migu") {
      try {
        const charts = await invoke<Playlist[]>("migu_rank_list").catch(() => []);
        set({ officialCharts: charts });
        try {
          const s = await getStore();
          await s.set("officialCharts", charts);
          await s.save();
        } catch {}
      } catch {
        set({ officialCharts: [] });
      }
      return;
    }
    const chartIds = [
      "3778678",      // 热歌榜
      "19723756",     // 飙升榜
      "3779629",      // 新歌榜
      "2884035",      // 原创榜
      "112504",       // 抖音排行榜
      "6723173524",   // 网络热歌榜
      "5453912201",   // VIP热歌榜
      "6886768100",   // 中文DJ榜
      "1978921795",   // 电音榜
      "2809513713",   // 说唱榜
      "71384707",     // 古典榜
    ];
    const chartNames = [
      "热歌榜", "飙升榜", "新歌榜", "原创榜",
      "抖音排行榜", "网络热歌榜", "VIP热歌榜", "中文DJ榜",
      "电音榜", "说唱榜", "古典榜",
    ];
    try {
      const results = await Promise.all(
        chartIds.map((id) =>
          invoke<Playlist>("music_playlist_detail", { id })
            .catch(() => ({
              provider: "netease" as const,
              id,
              name: chartNames[chartIds.indexOf(id)] || "",
              cover: "",
              track_count: 0,
              creator: "网易云音乐",
              subscribed: false,
            }))
        )
      );
      set({ officialCharts: results });
      // 持久化缓存
      try {
        const s = await getStore();
        await s.set("officialCharts", results);
        await s.save();
      } catch {}
    } catch {}
  },

  togglePlaylistSubscribe: async (playlistId, currentSubscribed) => {
    const newSubscribed = !currentSubscribed;
    try {
      await invoke("music_playlist_subscribe", { id: playlistId, subscribe: newSubscribed });
      // 刷新我的歌单列表
      await get().loadUserPlaylists();
      // 获取已收藏的歌单 ID 集合，同步到所有列表
      const subscribedIds = new Set(get().userPlaylists.filter((pl) => pl.subscribed).map((pl) => pl.id));
      set((state) => ({
        playlistSearchResults: state.playlistSearchResults.map((pl) =>
          ({ ...pl, subscribed: subscribedIds.has(pl.id) })
        ),
        recommendations: state.recommendations.map((pl) =>
          ({ ...pl, subscribed: subscribedIds.has(pl.id) })
        ),
        dailyRecommendPlaylists: state.dailyRecommendPlaylists.map((pl) =>
          ({ ...pl, subscribed: subscribedIds.has(pl.id) })
        ),
        officialCharts: state.officialCharts.map((pl) =>
          ({ ...pl, subscribed: subscribedIds.has(pl.id) })
        ),
        leftPlaylistMeta: state.leftPlaylistMeta?.id === playlistId
          ? { ...state.leftPlaylistMeta, subscribed: newSubscribed } : state.leftPlaylistMeta,
        rightPlaylistMeta: state.rightPlaylistMeta?.id === playlistId
          ? { ...state.rightPlaylistMeta, subscribed: newSubscribed } : state.rightPlaylistMeta,
      }));
    } catch (e) {
      console.error("Playlist subscribe failed:", e);
    }
  },
} satisfies Partial<MusicState>);
