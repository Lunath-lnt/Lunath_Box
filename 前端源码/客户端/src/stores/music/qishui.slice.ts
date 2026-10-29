// 自 music-store.ts 拆出：汽水音乐切片（扫码登录/签名依赖/听歌模式）
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LoginInfo, Song } from "@/types/music";
import { useMusicStore } from "../music-store";
import { QishuiDepsStatusPayload, notifyQishuiDepsMissing, getStore } from "./internals";
import { MusicState, MusicStoreSet, MusicStoreGet } from "./state";

// 汽水扫码登录轮询进行中标记
export let qishuiQrPolling = false;

export const createQishuiSlice = (set: MusicStoreSet, get: MusicStoreGet) => ({
  qishuiFeedSession: null,
  qishuiQrOpen: false,
  qishuiQrUrl: "",
  qishuiQrKey: "",
  qishuiQrLoading: false,
  qishuiQrStatus: "",

  qishuiDeps: {
    checked: false,
    ready: false,
    nodeReady: false,
    bdmsReady: false,
    nodeSource: "",
    bdmsSource: "",
    downloading: false,
    progress: 0,
    error: "",
  },
  // ===== 汽水音乐扫码登录 + 签名依赖（全局弹窗状态） =====
  openQishuiQr: async () => {
    set({ qishuiQrOpen: true, qishuiQrLoading: true, qishuiQrStatus: "", qishuiQrKey: "", qishuiQrUrl: "" });
    try {
      const r = await invoke<{ token: string; qrcode_url: string; expire_time?: number }>("qishui_qr_get");
      set({ qishuiQrKey: r.token, qishuiQrUrl: r.qrcode_url, qishuiQrStatus: "请用 汽水音乐App 扫码并确认登录" });
    } catch (e) {
      console.error("qishui_qr_get failed:", e);
      // 保持弹窗并写明原因：直接收起弹窗会让「点汽水没反应」变成静默失败
      set({ qishuiQrLoading: false, qishuiQrStatus: `二维码获取失败：${String(e)}` });
      return;
    }
    set({ qishuiQrLoading: false });

    if (qishuiQrPolling) return;
    qishuiQrPolling = true;
    void (async () => {
      while (useMusicStore.getState().qishuiQrOpen) {
        const key = useMusicStore.getState().qishuiQrKey;
        if (!key) {
          await new Promise((res) => setTimeout(res, 1000));
          continue;
        }
        try {
          const r = await invoke<{ status: string; logged_in?: boolean; ok?: boolean; error_code?: number; message?: string; login_info?: LoginInfo }>("qishui_qr_check", { token: key });
          if (!useMusicStore.getState().qishuiQrOpen) break;
          if (r.ok || r.logged_in || r.status === "confirmed") {
            useMusicStore.setState({ qishuiQrStatus: "登录成功！" });
            try {
              const info = r.login_info || (await invoke<LoginInfo>("qishui_status"));
              if (info?.logged_in) {
                useMusicStore.setState((s) => ({
                  loginInfos: { ...s.loginInfos, qishui: info },
                  loginInfo: s.playbackSource === "qishui" ? info : s.loginInfo,
                }));
                const currentInfo = useMusicStore.getState().loginInfos[useMusicStore.getState().playbackSource];
                const shouldSwitch = !currentInfo?.logged_in;
                if (shouldSwitch) {
                  useMusicStore.setState({ playbackSource: "qishui" });
                  try { await invoke("music_switch_provider", { provider: "qishui" }); } catch {}
                }
                useMusicStore.getState().loadUserPlaylists();
                void useMusicStore.getState().checkQishuiDeps(true);
              }
            } catch {}
            useMusicStore.setState({ qishuiQrOpen: false, qishuiQrKey: "" });
            break;
          }
          if (r.status === "scanned") {
            useMusicStore.setState({ qishuiQrStatus: "已扫码，请在手机上确认登录" });
          } else if (r.status === "expired") {
            useMusicStore.setState({ qishuiQrStatus: "二维码已过期，点击重新获取" });
          } else if (r.status === "rate_limited") {
            useMusicStore.setState({ qishuiQrStatus: "登录频率过高，请稍后再试" });
          } else if (r.status === "mfa" || r.status === "mfa_cancelled") {
            useMusicStore.setState({ qishuiQrStatus: "需要二次验证，请在弹出窗口完成验证" });
          } else {
            useMusicStore.setState({ qishuiQrStatus: "请用 汽水音乐App 扫码并确认登录" });
          }
        } catch (e) {
          if (!useMusicStore.getState().qishuiQrOpen) break;
          useMusicStore.setState({ qishuiQrStatus: "二维码检测失败，重试中…" });
        }
        await new Promise((res) => setTimeout(res, 2500));
      }
      qishuiQrPolling = false;
    })();
  },

  closeQishuiQr: () => {
    set({ qishuiQrOpen: false, qishuiQrKey: "" });
  },

  // 汽水签名依赖：只读探测（不触发下载）
  checkQishuiDeps: async (force) => {
    const current = get().qishuiDeps;
    if (current.checked && !force) return;
    try {
      const r = await invoke<QishuiDepsStatusPayload>("qishui_deps_status");
      set({
        qishuiDeps: {
          ...get().qishuiDeps,
          checked: true,
          ready: r.ready,
          nodeReady: r.node_ready,
          bdmsReady: r.bdms_ready,
          nodeSource: r.node_source,
          bdmsSource: r.bdms_source,
        },
      });
    } catch (e) {
      console.error("qishui_deps_status failed:", e);
      set({ qishuiDeps: { ...get().qishuiDeps, checked: true } });
    }
  },

  // 汽水签名依赖：手动下载（带进度）
  downloadQishuiDeps: async () => {
    if (get().qishuiDeps.downloading) return;
    set({ qishuiDeps: { ...get().qishuiDeps, downloading: true, progress: 0, error: "" } });
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<{ received: number; total: number }>("qishui-deps-progress", (event) => {
        const received = Number(event.payload?.received) || 0;
        const total = Number(event.payload?.total) || 0;
        const progress = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
        set({ qishuiDeps: { ...get().qishuiDeps, progress } });
      });
    } catch {
      // 进度事件订阅失败不影响下载本身
    }
    try {
      const r = await invoke<QishuiDepsStatusPayload>("qishui_deps_download");
      set({
        qishuiDeps: {
          ...get().qishuiDeps,
          checked: true,
          downloading: false,
          progress: 100,
          error: "",
          ready: r.ready,
          nodeReady: r.node_ready,
          bdmsReady: r.bdms_ready,
          nodeSource: r.node_source,
          bdmsSource: r.bdms_source,
        },
        // 下载包里只有 node.exe；签名模块可能仍缺（专有二进制不入库），据实提示别说"已就绪"
        musicToast: r.ready
          ? { type: "success", message: "Node 包已就绪，可播放推荐流与 VIP 全曲" }
          : {
              type: "warning",
              message: r.node_ready
                ? "Node 已装好，但缺少签名模块 bdms.node（该文件应随安装包一起分发）"
                : "Node 包已下载但未生效，请重试",
            },
      });
    } catch (e) {
      console.error("qishui_deps_download failed:", e);
      set({
        qishuiDeps: { ...get().qishuiDeps, downloading: false, progress: 0, error: String(e) },
        musicToast: { type: "warning", message: "Node 包下载失败，请稍后重试" },
      });
    } finally {
      if (unlisten) unlisten();
    }
  },
  // 汽水「听歌模式」：拉取指定模式推荐流并自动播放
  playQishuiFeed: async (sceneModeId, subQueueType) => {
    try {
      const songs = await invoke<Song[]>("qishui_feed", {
        limit: 40,
        sceneModeId: sceneModeId ?? null,
        subQueueType: subQueueType ?? null,
        playedIds: [],
      });
      if (!songs.length) {
        set({ musicToast: { type: "warning", message: "汽水听歌模式暂无歌曲" } });
        return;
      }
      if (get().playbackSource !== "qishui") {
        set({ playbackSource: "qishui" });
        try { await invoke("music_switch_provider", { provider: "qishui" }); } catch {}
      }
      // 听歌模式按推荐流顺序播放，避免随机打乱
      if (get().playMode !== "list") {
        set({ playMode: "list" });
        getStore().then((s) => s.set("playMode", "list").then(() => s.save()));
      }
      set({ playQueue: songs, currentIndex: 0 });
      await get().playSong(songs[0], songs);
      // playSong 传入 queue 会清空会话，播放开始后重新登记
      set({
        qishuiFeedSession: {
          sceneModeId: sceneModeId ?? null,
          subQueueType: subQueueType ?? null,
          playedIds: songs.map((s) => s.id),
        },
      });
    } catch (e) {
      console.error("playQishuiFeed failed:", e);
      if (!notifyQishuiDepsMissing(e)) {
        set({ musicToast: { type: "warning", message: "汽水听歌模式加载失败" } });
      }
    }
  },

  // 汽水听歌模式续播：回传已播放曲目拉取下一批
  loadMoreQishuiFeed: async () => {
    const session = get().qishuiFeedSession;
    if (!session) return null;
    try {
      const songs = await invoke<Song[]>("qishui_feed", {
        limit: 40,
        sceneModeId: session.sceneModeId,
        subQueueType: session.subQueueType,
        playedIds: session.playedIds,
      });
      const existing = new Set(get().playQueue.map((s) => s.id));
      const fresh = songs.filter((s) => !existing.has(s.id));
      if (!fresh.length) {
        return null;
      }
      const playedIds = Array.from(new Set([...session.playedIds, ...songs.map((s) => s.id)]));
      set({
        playQueue: [...get().playQueue, ...fresh],
        qishuiFeedSession: { ...session, playedIds },
      });
      return fresh[0];
    } catch (e) {
      console.error("loadMoreQishuiFeed failed:", e);
      return null;
    }
  },
} satisfies Partial<MusicState>);
