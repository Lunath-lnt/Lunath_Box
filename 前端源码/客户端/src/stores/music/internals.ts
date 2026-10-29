// 自 music-store.ts 拆出：store 内部工具（持久化/本地歌曲合并与封面自愈/代理地址/SMTC 推送/汽水依赖提示）
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { Store } from "@tauri-apps/plugin-store";
import type { SmtcState, Song } from "@/types/music";
import { store } from "@/lib/store";
import { useMusicStore } from "../music-store";

/** 汽水签名依赖探测/下载接口（对应 Rust 端 QishuiDepsStatus） */
export interface QishuiDepsStatusPayload {
  ready: boolean;
  node_ready: boolean;
  bdms_ready: boolean;
  node_source: string;
  bdms_source: string;
  downloading: boolean;
}
/**
 * 汽水签名依赖缺失（后端 QISHUI_DEPS_MISSING 标记）的统一处理：
 * 取不到 Node 包时 qishui_song_url 会直接抛错，若只写控制台就成了「点了没反应」，
 * 这里把它转成可见提示并把 qishuiDeps 标成未就绪，让界面出现「下载 Node 包」引导。
 * 返回是否命中该错误，调用方据此决定是否再发通用失败提示。
 */
export function notifyQishuiDepsMissing(e: unknown): boolean {
  if (!String(e).includes("QISHUI_DEPS_MISSING")) return false;
  useMusicStore.setState((s) => ({
    qishuiDeps: { ...s.qishuiDeps, checked: true, ready: false, downloading: false },
    musicToast: { type: "warning", message: "汽水音乐需下载 Node 包后才能播放「听歌模式」与 VIP 全曲" },
  }));
  void useMusicStore.getState().checkQishuiDeps(true);
  return true;
}

/**
 * 各平台返回的音质 token 命名不统一（汽水 hi_res / highest，酷狗 exhigh，QQ master…），
 * 直接显示会在界面上露出英文。这里归一成中文档位名，认不出的原样显示，不猜。
 */
export const QUALITY_LABELS: Record<string, string> = {
  jymaster: "超清母带",
  master: "超清母带",
  hi_res: "高清臻音",
  hires: "高清臻音",
  lossless: "无损",
  flac: "无损",
  exhigh: "极高",
  highest: "极高",
  higher: "较高",
  high: "较高",
  hq: "较高",
  standard: "标准",
  normal: "标准",
  medium: "标准",
};

export function qualityLabel(raw: string): string {
  if (!raw) return "";
  return QUALITY_LABELS[raw.trim().toLowerCase()] ?? raw;
}
export let storeInstance: Store | null = null;
export const getStore = async (): Promise<Store> => {
  if (!storeInstance) {
    storeInstance = await Store.load("music-player-settings.json");
  }
  return storeInstance;
};

// 序列化本地歌曲对象用于持久化，确保字段完整
export function serializeLocalSong(song: Song): Record<string, unknown> {
  return {
    provider: "local",
    id: song.id,
    name: song.name,
    artist: song.artist,
    artists: song.artists || [],
    album: song.album,
    cover: song.cover || "",
    duration: song.duration,
    fee: song.fee ?? 0,
    playable: song.playable ?? true,
    language: song.language ?? 0,
    hash: song.hash,
    _localPath: song._localPath,
    _localCoverPath: song._localCoverPath,
    _localHasLyric: song._localHasLyric,
  };
}

// ============================================================
//  持久化播放历史（跨平台：网易云/酷狗/QQ/咪咕/汽水/本地导入）
//  区别于会话级 playHistory（「上一首」回溯栈），这里存的是完整时间线
// ============================================================

/** 持久化播放历史上限：每条含完整 Song，300 条约 100KB JSON */
export const MAX_PERSIST_HISTORY = 300;

/**
 * 序列化历史条目里的歌曲：白名单输出所有播放必需字段（跨平台 mid/hash/content_id 等），
 * 封面为 data URI 时不写入（单张封面就能上几百 KB，会把 store 文件撑爆），
 * 本地歌曲重启后靠 _localCoverPath 还原。
 */
export function serializeHistorySong(song: Song): Record<string, unknown> {
  return {
    provider: song.provider,
    id: song.id,
    mid: song.mid,
    media_mid: song.media_mid,
    name: song.name,
    artist: song.artist,
    artists: song.artists || [],
    album: song.album,
    cover: (song.cover || "").startsWith("data:") ? "" : song.cover || "",
    duration: song.duration,
    fee: song.fee ?? 0,
    playable: song.playable ?? true,
    language: song.language ?? 0,
    hash: song.hash,
    album_id: song.album_id,
    album_audio_id: song.album_audio_id,
    hq_hash: song.hq_hash,
    sq_hash: song.sq_hash,
    res_hash: song.res_hash,
    qq_song_id: song.qq_song_id,
    content_id: song.content_id,
    _localPath: song._localPath,
    _localCoverPath: song._localCoverPath,
    _localHasLyric: song._localHasLyric,
  };
}

// 防抖落盘：每首歌播放时写一次文件太重，合并到 1.2s 窗口
export let historySaveTimer: ReturnType<typeof setTimeout> | null = null;

export async function writeHistoryList(): Promise<void> {
  try {
    const s = await getStore();
    await s.set(
      "playHistoryList",
      useMusicStore.getState().playHistoryList.map((e) => ({
        song: serializeHistorySong(e.song),
        playedAt: e.playedAt,
      })),
    );
    await s.save();
  } catch (e) {
    console.error("[Music] persist play history failed:", e);
  }
}

/** 防抖写入播放历史 */
export function schedulePersistHistory(): void {
  if (historySaveTimer) clearTimeout(historySaveTimer);
  historySaveTimer = setTimeout(() => {
    historySaveTimer = null;
    void writeHistoryList();
  }, 1200);
}

/** 立即落盘（清空、页面卸载时用），同时取消未到期的防抖任务 */
export function flushPersistHistory(): void {
  if (historySaveTimer) {
    clearTimeout(historySaveTimer);
    historySaveTimer = null;
  }
  void writeHistoryList();
}

/**
 * 播放成功后记一条历史：同一平台同一首歌去重（旧条目删掉、新的置顶），
 * 保证列表内不重复且播完立即反映到最新位置；不同平台的同名歌各留一条（不去重）。
 */
export function appendPersistedHistory(song: Song): void {
  const now = Date.now();
  useMusicStore.setState((state) => {
    // 仅按 provider+id 去掉本平台已有的旧记录，跨平台不受影响
    const deduped = state.playHistoryList.filter(
      (e) => !(e.song.provider === song.provider && e.song.id === song.id)
    );
    const next = [{ song, playedAt: now }, ...deduped];
    return {
      playHistoryList: next.length > MAX_PERSIST_HISTORY ? next.slice(0, MAX_PERSIST_HISTORY) : next,
    };
  });
  schedulePersistHistory();
}

/// 后端 import_local_music / import_local_music_folder 返回的单首歌曲元信息
export interface LocalSongInfoPayload {
  id: string;
  name: string;
  path: string;
  size: number;
  extension: string;
  title: string;
  artist: string;
  album: string;
  duration_ms: number;
  cover_path: string;
  cover_source: string;
  /// 是否存在同目录的同名歌词文件
  has_lyric: boolean;
}

/// 把后端返回的本地歌曲元信息合并进 localSongs 并持久化（供单文件/文件夹导入复用）
export async function mergeLocalSongInfos(
  infos: LocalSongInfoPayload[],
  set: (partial: (state: unknown) => unknown) => void,
  get: () => { localSongs: Song[] }
): Promise<{ count: number; noCoverCount: number }> {
  if (infos.length === 0) return { count: 0, noCoverCount: 0 };

  const newSongs: Song[] = infos.map((info) => ({
    provider: "local",
    id: info.id,
    // 优先使用音频标签中的标题，回退到文件名
    name: info.title || info.name,
    artist: info.artist || "本地音乐",
    artists: info.artist ? [{ name: info.artist }] : [],
    album: info.album,
    // 封面：后端返回缓存文件路径，转换为 asset 协议 URL 供 <img> 加载
    cover: info.cover_path ? convertFileSrc(info.cover_path) : "",
    duration: info.duration_ms,
    fee: 0,
    playable: true,
    language: 0,
    // 本地歌曲专用：文件绝对路径，用于 convertFileSrc 播放
    // 复用 hash 字段存放绝对路径，避免修改 Song 结构
    hash: info.path,
    _localPath: info.path,
    // 封面缓存文件绝对路径，用于持久化与重启后恢复封面
    _localCoverPath: info.cover_path || undefined,
    // 是否存在同目录歌词文件，播放器据此决定是否显示歌词面板
    _localHasLyric: info.has_lyric,
  }));

  set((state) => {
    const st = state as { localSongs: Song[] };
    // 用 Map 以 id 为键做去重合并，O(n) 而非 O(n²)，避免大列表导入时卡顿
    const merged = new Map<string, Song>();
    for (const song of st.localSongs) {
      merged.set(song.id, song);
    }
    for (const song of newSongs) {
      merged.set(song.id, song);
    }
    return { localSongs: Array.from(merged.values()) };
  });

  // 持久化完整 Song 对象，确保重启后 provider 等字段不丢失
  const s = await getStore();
  const finalList = get().localSongs.map(serializeLocalSong);
  await s.set("localSongs", finalList);
  await s.save();

  return { count: newSongs.length, noCoverCount: infos.filter((info) => !info.cover_path).length };
}

export async function getProxyAudioUrl(rawUrl: string, proxyPort: number): Promise<string> {
  // 汽水解密的音频落在本机临时目录，后端给的是 file:// 直链。
  // 音频代理只接受 http(s)（file:// 会被 400 拒掉，表现为 audio error 后反复重播同一首），
  // 本地文件改走 asset 协议，与导入的本地歌曲同一条路。
  if (rawUrl.startsWith("file://")) {
    let p = rawUrl.slice("file://".length);
    // file:///C:/... 形式：去掉 asset 协议不认的前导斜杠
    if (p.startsWith("/")) p = p.slice(1);
    return convertFileSrc(p);
  }
  if (!proxyPort) {
    proxyPort = await invoke<number>("cmd_get_proxy_port");
  }
  return `http://127.0.0.1:${proxyPort}/audio?url=${encodeURIComponent(rawUrl)}`;
}

export function coverProxyUrl(url: string, proxyPort: number): string {
  if (!url) return "";
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  // asset 协议 URL（convertFileSrc 生成的本地文件直链）仅在 WebView 内可访问，
  // 无法被后端代理解析，原样返回即可
  if (url.startsWith("http://asset.localhost/") || url.startsWith("https://asset.localhost/")) return url;
  if (!proxyPort) return url;
  return `http://127.0.0.1:${proxyPort}/cover?url=${encodeURIComponent(url)}`;
}

/// 后端 verify_local_covers 返回的单条封面修复结果
export interface CoverRepairPayload {
  id: string;
  cover_path: string;
  cover_source: string;
}

/**
 * 封面缓存自愈：把持有封面路径的本地歌曲交给后端校验，
 * 缓存文件已被清理（清除缓存/存储感知/磁盘清理工具）的歌曲从音频重新提取封面。
 * 启动后后台执行，不阻塞歌库加载；缓存完好时后端返回空数组，无任何写入。
 */
export async function repairLocalCovers(
  set: (partial: (state: unknown) => unknown) => void,
  get: () => { localSongs: Song[] }
): Promise<void> {
  try {
    const candidates = get().localSongs.filter((song) => song._localCoverPath);
    if (candidates.length === 0) return;
    const repairs = await invoke<CoverRepairPayload[]>("verify_local_covers", {
      songs: candidates.map((song) => ({
        id: song.id,
        path: song._localPath ?? "",
        cover_path: song._localCoverPath ?? "",
      })),
    });
    if (repairs.length === 0) return;

    // 回填修复结果：重提取成功换新路径，彻底失败（音频也没了等）则清掉失效路径
    const repaired = new Map(repairs.map((r) => [r.id, r]));
    set((state) => {
      const st = state as { localSongs: Song[] };
      return {
        localSongs: st.localSongs.map((song) => {
          const fix = repaired.get(song.id);
          if (!fix) return song;
          return {
            ...song,
            cover: fix.cover_path ? convertFileSrc(fix.cover_path) : "",
            _localCoverPath: fix.cover_path || undefined,
          };
        }),
      };
    });

    // 持久化修复结果
    const s = await getStore();
    await s.set("localSongs", get().localSongs.map(serializeLocalSong));
    await s.save();
    console.info(
      `[Music] 封面自愈：修复 ${repairs.filter((r) => r.cover_path).length} 首`
    );
  } catch (e) {
    console.warn("[Music] 封面自愈失败:", e);
  }
}
// ── 内部播放器 SMTC（系统媒体传输控制）推送 ──────────────────────────
// 把当前播放状态推给后端注册的「Lunath Box」媒体会话，供音量浮层/锁屏显示、
// 系统媒体键（播放/暂停/上一曲/下一曲）与浮层拖动进度控制内部播放器。
export let lastSmtcPush = 0;
export let smtcCleared = true;

// SMTC 控制事件去重：物理媒体键同时触发「低层键盘钩子」和 SMTC ButtonPressed
// 两条链路，毫秒级内对同一动作各 emit 一次；窗口期内忽略相同动作的重复事件。
export let lastSmtcAction: string | null = null;
export let lastSmtcActionTime = 0;
export function shouldHandleSmtc(action: string): boolean {
  if (action === "seek") return true; // seek 来自浮层拖动，不会重复
  const now = Date.now();
  if (action === lastSmtcAction && now - lastSmtcActionTime < 150) return false;
  lastSmtcAction = action;
  lastSmtcActionTime = now;
  return true;
}

/**
 * 计算 SMTC 封面来源，交给后端下载（后端 reqwest 带防盗链 Referer，无 CORS 限制）：
 * - data URI：后端直接解码
 * - 本地歌曲：传封面缓存文件绝对路径（file:// 前缀，后端读文件）
 * - 在线歌曲：传原始封面 URL，后端带 Referer 下载（绕过防盗链）；网易云封面追加
 *   ?param=1024y1024 尺寸参数让 CDN 直接返回缩图（高清原图可达 5MB+，SMTC 只需 ~1024px）
 */
export function smtcCoverSource(song: Song): string {
  if (!song.cover) return "";
  if (song.cover.startsWith("data:")) return song.cover;
  if (song._localCoverPath) return `file://${song._localCoverPath}`;
  if (/music\.126\.net\//.test(song.cover) && !song.cover.includes("?")) {
    return `${song.cover}?param=1024y1024`;
  }
  return song.cover;
}

/**
 * 推送一次 SMTC 状态。
 * force=true 忽略 1s 节流（元数据/播放状态变化时使用）；无歌时调 smtc_clear 让会话从浮层消失。
 */
export async function pushSmtc(force = false) {
  const s = useMusicStore.getState();
  if (!s.currentSong || !s.audioRef) {
    if (!smtcCleared) {
      smtcCleared = true;
      invoke("smtc_clear").catch(() => {});
    }
    return;
  }
  smtcCleared = false;

  const now = Date.now();
  if (!force && now - lastSmtcPush < 1000) return; // 进度节流 1s
  lastSmtcPush = now;

  const posMs = Math.round((s.audioRef.currentTime || 0) * 1000);
  const durMs = Math.round((s.duration || s.audioRef.duration || s.currentSong.duration || 0) * 1000);
  const artist = s.currentSong.artist || s.currentSong.artists?.map((a) => a.name).join(" / ") || "";
  const payload: SmtcState = {
    title: s.currentSong.name,
    artist,
    album: s.currentSong.album || "",
    cover: smtcCoverSource(s.currentSong),
    playing: s.isPlaying,
    positionMs: posMs,
    durationMs: durMs,
  };
  invoke("smtc_update_state", { state: payload }).catch(() => {});
}
