// 自 music-store.ts 拆出：搜索切片（歌曲/歌手/歌单搜索与歌手详情）
import { invoke } from "@tauri-apps/api/core";
import type { Album, Artist, ArtistDetail, MusicProvider, Mv, Playlist, Song } from "@/types/music";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";


export const createSearchSlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  searchProvider: "netease",
  searchResults: [],
  artistSearchResults: [],
  artistSongs: [],
  selectedArtist: null,
  searchingArtists: false,
  loadingArtistSongs: false,
  artistDetail: null,
  artistAlbums: [],
  artistMvs: [],
  albumDetailSongs: [],
  albumDetailMeta: null,
  loadingArtistDetail: false,
  loadingArtistAlbums: false,
  loadingArtistMvs: false,
  loadingAlbumDetail: false,

  playlistSearchResults: [],
  searchingPlaylists: false,
  searching: false,
  search: async (keywords) => {
    if (!keywords.trim()) return;
    set({ searching: true });
    try {
      const provider = get().searchProvider;
      const cmd = provider === "kugou" ? "kugou_search"
        : provider === "qqmusic" ? "qq_search"
        : provider === "migu" ? "migu_search"
        : provider === "qishui" ? "qishui_search"
        : "music_search";
      const results = await invoke<Song[]>(cmd, { keywords, limit: 30 });
      // 仅当仍处于同一搜索平台时应用结果，避免切换平台后旧结果覆盖新结果
      if (get().searchProvider !== provider) return;
      set({ searchResults: results });
    } catch (e) {
      console.error("Search failed:", e);
    } finally {
      set({ searching: false });
    }
  },

  searchArtists: async (keywords) => {
    if (!keywords.trim()) return;
    set({ searchingArtists: true, artistSearchResults: [], selectedArtist: null, artistSongs: [] });
    try {
            const provider = get().searchProvider;
      if (provider === "qishui") {
        // 汽水歌手搜索：/luna/pc/search/artist
        const results = await invoke<Artist[]>("qishui_search_artists", { keywords, limit: 30 });
        // 仅当仍处于同一搜索平台时应用结果，避免切换平台后旧结果覆盖新结果
        if (get().searchProvider !== provider) return;
        // 回填搜索来源，供点击歌手后按来源加载歌曲
        set({ artistSearchResults: results.map((a) => ({ ...a, provider })) });
        return;
      }
      if (provider === "migu") {
        // 咪咕歌手搜索 (search_all.do singerResultData，无头像)
        const results = await invoke<Artist[]>("migu_artist_search", { keywords, limit: 30 });
        // 仅当仍处于同一搜索平台时应用结果，避免切换平台后旧结果覆盖新结果
        if (get().searchProvider !== provider) return;
        // 回填搜索来源，供点击歌手后按来源加载歌曲
        set({ artistSearchResults: results.map((a) => ({ ...a, provider })) });
        return;
      }
      const cmd = provider === "kugou" ? "kugou_artist_search"
        : provider === "qqmusic" ? "qq_artist_search"
        : "music_artist_search";
      const results = await invoke<Artist[]>(cmd, { keywords, limit: 30 });
      // 仅当仍处于同一搜索平台时应用结果，避免切换平台后旧结果覆盖新结果
      if (get().searchProvider !== provider) return;
      // 回填搜索来源，供点击歌手后按来源加载歌曲
      set({ artistSearchResults: results.map((a) => ({ ...a, provider })) });
    } catch (e) {
      console.error("Artist search failed:", e);
      set({ artistSearchResults: [] });
    } finally {
      set({ searchingArtists: false });
    }
  },

  loadArtistSongs: async (artistId, offset = 0) => {
    set({ loadingArtistSongs: true });
    try {
      // 优先按歌手来源加载，跨平台搜索时保证点击歌手歌曲来自同一平台
      const provider = (get().selectedArtist?.provider as MusicProvider) || get().searchProvider;
      if (provider === "qishui") {
        // 汽水没有「歌手名下歌曲」接口（/luna/pc/artist/* 实测全部 404），
        // 与咪咕一样退化成按歌手名搜索再过滤，只做第一页
        if (offset > 0) return;
        const name = get().selectedArtist?.name || "";
        if (!name) return;
        const songs = await invoke<Song[]>("qishui_search", { keywords: name, limit: 50 });
        const key = name.toLowerCase();
        const mine = songs.filter((s) => (s.artist || "").toLowerCase().includes(key) || s.name.toLowerCase().includes(key));
        set({ artistSongs: mine });
        return;
      }
      if (provider === "migu") {
        // 咪咕歌手歌曲接口已失效：按歌手名搜索并精确匹配过滤
        const name = get().selectedArtist?.name || "";
        const songs = await invoke<Song[]>("migu_artist_songs", { artistName: name, limit: 50, offset });
        set((state) => ({
          artistSongs: offset === 0 ? songs : [...state.artistSongs, ...songs],
        }));
        return;
      }
      const cmd = provider === "kugou" ? "kugou_artist_songs"
        : provider === "qqmusic" ? "qq_artist_songs"
        : "music_artist_songs";
      const songs = await invoke<Song[]>(cmd, { artistId, limit: 50, offset });
      set((state) => ({
        artistSongs: offset === 0 ? songs : [...state.artistSongs, ...songs],
      }));
    } catch (e) {
      console.error("Load artist songs failed:", e);
    } finally {
      set({ loadingArtistSongs: false });
    }
  },

  loadArtistDetail: async (artistId) => {
    set({ loadingArtistDetail: true });
    try {
      const detail = await invoke<ArtistDetail>("music_artist_detail", { artistId });
      set({ artistDetail: detail });
    } catch (e) {
      console.error("Load artist detail failed:", e);
      set({ artistDetail: null });
    } finally {
      set({ loadingArtistDetail: false });
    }
  },

  loadArtistAlbums: async (artistId, offset = 0) => {
    set({ loadingArtistAlbums: true });
    try {
      const albums = await invoke<Album[]>("music_artist_albums", { artistId, limit: 50, offset });
      set((state) => ({ artistAlbums: offset === 0 ? albums : [...state.artistAlbums, ...albums] }));
    } catch (e) {
      console.error("Load artist albums failed:", e);
      set({ artistAlbums: [] });
    } finally {
      set({ loadingArtistAlbums: false });
    }
  },

  loadArtistMvs: async (artistId, offset = 0) => {
    set({ loadingArtistMvs: true });
    try {
      const mvs = await invoke<Mv[]>("music_artist_mvs", { artistId, limit: 50, offset });
      set((state) => ({ artistMvs: offset === 0 ? mvs : [...state.artistMvs, ...mvs] }));
    } catch (e) {
      console.error("Load artist mvs failed:", e);
      set({ artistMvs: [] });
    } finally {
      set({ loadingArtistMvs: false });
    }
  },

  loadAlbumDetail: async (albumId) => {
    set({ loadingAlbumDetail: true });
    try {
      const [meta, songs] = await invoke<[Album, Song[]]>("music_album_detail", { albumId });
      set({ albumDetailMeta: meta, albumDetailSongs: songs });
    } catch (e) {
      console.error("Load album detail failed:", e);
      set({ albumDetailMeta: null, albumDetailSongs: [] });
    } finally {
      set({ loadingAlbumDetail: false });
    }
  },

  clearArtistState: () => {
    set({
      artistSearchResults: [],
      artistSongs: [],
      selectedArtist: null,
      artistDetail: null,
      artistAlbums: [],
      artistMvs: [],
      albumDetailSongs: [],
      albumDetailMeta: null,
    });
  },

  searchPlaylists: async (keywords) => {
    if (!keywords.trim()) return;
    set({ searchingPlaylists: true, playlistSearchResults: [] });
    try {
            const provider = get().searchProvider;
      if (provider === "qishui") {
        // 汽水歌单搜索：/luna/pc/search/playlist
        const results = await invoke<Playlist[]>("qishui_search_playlists", { keywords, limit: 30 });
        // 仅当仍处于同一搜索平台时应用结果，避免切换平台后旧结果覆盖新结果
        if (get().searchProvider !== provider) return;
        // 同步已收藏状态（汽水的 userPlaylists 已含收藏歌单）
        const subscribedIds = new Set(get().userPlaylists.filter((pl) => pl.subscribed).map((pl) => pl.id));
        set({
          playlistSearchResults: results.map((pl) =>
            ({ ...pl, subscribed: subscribedIds.has(pl.id) })
          ),
        });
        return;
      }
      const cmd = provider === "kugou" ? "kugou_playlist_search"
        : provider === "qqmusic" ? "qq_playlist_search"
        : provider === "migu" ? "migu_playlist_search"
        : "music_playlist_search";
      const results = await invoke<Playlist[]>(cmd, { keywords, limit: 30 });
      // 仅当仍处于同一搜索平台时应用结果，避免切换平台后旧结果覆盖新结果
      if (get().searchProvider !== provider) return;
      // 同步已收藏状态
      const subscribedIds = new Set(get().userPlaylists.filter((pl) => pl.subscribed).map((pl) => pl.id));
      set({
        playlistSearchResults: results.map((pl) =>
          ({ ...pl, subscribed: subscribedIds.has(pl.id) })
        ),
      });
    } catch (e) {
      console.error("Playlist search failed:", e);
      set({ playlistSearchResults: [] });
    } finally {
      set({ searchingPlaylists: false });
    }
  },
  // 搜索平台切换：仅切换搜索结果来源，不影响播放源
  setSearchProvider: (provider) => {
    set({ searchProvider: provider });
  },
} satisfies Partial<MusicState>);
