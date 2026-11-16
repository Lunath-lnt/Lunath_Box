// 自 music-store.ts 拆出：多平台登录与播放源切换切片
import { invoke } from "@tauri-apps/api/core";
import type { LoginInfo, MusicProvider } from "@/types/music";
import i18n from "@/lib/i18n";
import { getStore } from "./internals";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";

/** 后端 music_get_login_statuses 在联网失败时会用本地缓存兜底，并回报 offline 标记 */
type LoginInfoWithOffline = LoginInfo & { offline?: boolean };

/**
 * 离线登录态文案：断网冷启动时后端返回缓存的昵称/头像，这里补一个「（离线）」标记，
 * 让用户知道当前看到的是本地缓存而不是刚拉到的真实状态。
 * 用 defaultValue 兜底：locales 里的键由维护者补齐，缺键时也不能把 "music.loginOffline" 原样显示出来。
 */
const withOfflineSuffix = (nickname: string): string => {
  const suffix = i18n.t("music.loginOffline", { defaultValue: "（离线）" });
  if (!nickname || nickname.endsWith(suffix)) return nickname;
  return `${nickname}${suffix}`;
};


export const createLoginSlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  loginInfo: null,
  loginInfos: { netease: null, kugou: null, qqmusic: null, migu: null, qishui: null },
  playbackSource: "netease",
  loginStatus: async () => {
    await get().loginStatusFor(get().playbackSource);
  },

  loginStatusFor: async (provider) => {
    try {
      const cmd = provider === "kugou" ? "kugou_login_status"
        : provider === "qqmusic" ? "qq_login_status"
        : provider === "migu" ? "migu_login_status"
        : provider === "qishui" ? "qishui_status"
        : "music_login_status";
      const info = await invoke<LoginInfo>(cmd);
      set((s) => ({
        loginInfos: { ...s.loginInfos, [provider]: info },
        loginInfo: s.playbackSource === provider ? info : s.loginInfo,
      }));
    } catch (e) {
      // 断网/接口失败时不能把上一次的登录态清成未登录：否则冷启动网络没就绪时
      // 界面上已登录的用户会瞬间"掉线"。保留原值，等下一次查询成功再覆盖。
      console.warn(`[music] ${provider} 登录状态查询失败，保留上次登录态:`, e);
    }
  },

  loadAllLoginStatuses: async () => {
    try {
      const statuses = await invoke<Record<string, LoginInfoWithOffline>>("music_get_login_statuses");
      const currentSource = get().playbackSource;
      const prev = get().loginInfos;
      // 后端只返回"查到/有缓存"的平台（cookie 为空或既没网也没缓存的平台会被省略）。
      // 这里按平台逐个合并：查不到就沿用上一次结果，避免一次失败的查询把已登录用户整体抹掉。
      const pick = (provider: MusicProvider): LoginInfo | null => {
        const info = statuses[provider];
        if (!info) return prev[provider] ?? null;
        // offline=true 表示这次是本地缓存兜底（断网冷启动）：昵称上标出来，联网成功后会被真实结果覆盖
        return info.offline ? { ...info, nickname: withOfflineSuffix(info.nickname) } : info;
      };
      const loginInfos: Record<MusicProvider, LoginInfo | null> = {
        netease: pick("netease"),
        kugou: pick("kugou"),
        qqmusic: pick("qqmusic"),
        migu: pick("migu"),
        qishui: pick("qishui"),
      };
      set({
        loginInfos,
        loginInfo: loginInfos[currentSource],
      });
    } catch {
      // 整体接口失败：逐个补查（各自的 catch 同样会保留已有登录态）
      await get().loginStatusFor("netease");
      await get().loginStatusFor("kugou");
      await get().loginStatusFor("qishui");
    }
  },

  loginWithCookie: async (cookie) => {
    try {
      const info = await invoke<LoginInfo>("music_login_cookie", { cookie });
      set((s) => ({
        loginInfos: { ...s.loginInfos, netease: info },
        loginInfo: s.playbackSource === "netease" ? info : s.loginInfo,
      }));
      if (info.logged_in) {
        get().loadUserPlaylists();
        get().loadLikedList();
      }
      return info.logged_in;
    } catch {
      return false;
    }
  },

  logout: async () => {
    await get().logoutFor(get().playbackSource);
  },

  logoutFor: async (provider) => {
    try {
    const cmd = provider === "kugou" ? "kugou_logout"
      : provider === "qqmusic" ? "qq_logout"
      : provider === "migu" ? "migu_logout"
      : provider === "qishui" ? "qishui_logout"
      : "music_logout";
    await invoke(cmd);
      set((s) => ({
        loginInfos: { ...s.loginInfos, [provider]: null },
        loginInfo: s.playbackSource === provider ? null : s.loginInfo,
        userPlaylists: s.playbackSource === provider ? [] : s.userPlaylists,
        likedSongIds: s.playbackSource === provider ? new Set() : s.likedSongIds,
      }));
    } catch {
      // ignore
    }
  },

  openLoginWindow: async (provider?) => {
    const target = provider || get().playbackSource;
    // 汽水音乐走扫码登录（无内嵌登录窗口）
    if (target === "qishui") {
      await get().openQishuiQr();
      return;
    }
    // 如果已登录该平台，先退出
    if (get().loginInfos[target]?.logged_in) {
      await get().logoutFor(target);
    }
    try {
      await invoke("music_open_login_window", { provider: target });
    } catch (e) {
      // 改：原先只 console.error，用户点「登录」后完全没反应也不知道原因。
      // 这里同时派发全局事件，由 MusicLoginSection 转成灵动岛 toast 展示。
      console.error(`Failed to open ${target} login window:`, e);
      try {
        window.dispatchEvent(
          new CustomEvent("lunathbox:music-login-error", {
            detail: { provider: target, message: String(e) },
          }),
        );
      } catch {
        // 事件派发失败不影响主流程
      }
    }
  },
  switchPlaybackSource: async (provider) => {
    set({ playbackSource: provider });
    try {
      await invoke("music_switch_provider", { provider });
    } catch {}
    // 心动模式仅支持网易云：切换到其他平台时自动降级为随机播放
    if (provider !== "netease" && get().playMode === "heartbeat") {
      set({ playMode: "shuffle", heartbeatQueue: [] });
      getStore().then((s) => s.set("playMode", "shuffle").then(() => s.save()));
    }
    // 更新 loginInfo 为当前平台的登录状态
    const info = get().loginInfos[provider];
    // 切换平台时立即清空榜单/推荐，避免旧平台数据残留闪烁
    set({ loginInfo: info, userPlaylists: [], userPlaylistsError: "", officialCharts: [], recommendations: [], recommendSongs: [], dailyRecommendPlaylists: [], qishuiFeedSession: null });
    // 重新加载当前平台的歌单
    if (info?.logged_in) {
      get().loadUserPlaylists();
      if (provider === "netease") {
        await get().loadLikedList();
        get().loadOfficialCharts();
        get().loadRecommendations();
      } else if (provider === "kugou") {
        await get().loadLikedList();
        get().loadRecommendations();
        get().loadOfficialCharts();
      } else if (provider === "qqmusic") {
        await get().loadLikedList();
        get().loadOfficialCharts();
      } else if (provider === "migu") {
        get().loadOfficialCharts();
        get().loadRecommendations();
      }
    }
  },
} satisfies Partial<MusicState>);
