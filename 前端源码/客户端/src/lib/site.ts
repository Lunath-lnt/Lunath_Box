"use client";

// 站点基址与拉取状态。
//
// 面向用户的域名是 box.lunath.cn；box.lunath.top 是同机并存的旧后缀。大陆递归解析 .top 偶发失败，
// .cn 也可能被个别网络掐一次，所以两边都试：先 .cn，失败再 .top。
// 更关键的是把成败记下来给界面看 —— 以前拉不到就静默用内置列表或旧缓存，
// 玩家和管理端都分不清"服务器本来就没内容"和"客户端根本没连上"，公告与官方推荐"加了不显示"就是这么来的。

export const BOX_BASES = ["https://box.lunath.cn", "https://box.lunath.top"];

export interface BoxStatus {
  key: string;
  ok: boolean;
  base: string;
  at: number;
  error: string;
}

const statuses = new Map<string, BoxStatus>();

export function boxStatus(key: string): BoxStatus | undefined {
  return statuses.get(key);
}

function note(key: string, ok: boolean, base: string, error: string) {
  const prev = statuses.get(key);
  statuses.set(key, {
    key,
    ok,
    base: ok ? base : "",
    at: ok ? Date.now() : prev?.at ?? 0,
    error,
  });
}

/** 指向主域名的绝对地址（页面入口、下载直链这类只需要一个地方的场合） */
export function boxUrl(path: string): string {
  return BOX_BASES[0] + path;
}

/**
 * 按基址顺序拉一个接口；全失败返回 null，调用方保留自己的回退逻辑。
 * key 用来给界面显示来源（同 key 覆盖，只记最近一次）。
 */
export async function fetchBox(key: string, path: string, init?: RequestInit): Promise<Response | null> {
  let lastError = "没发起请求";
  for (const base of BOX_BASES) {
    try {
      const res = await fetch(base + path, init);
      if (!res.ok) {
        lastError = "HTTP " + res.status;
        continue;
      }
      note(key, true, base, "");
      return res;
    } catch (e) {
      const err = e as { name?: string; message?: string };
      lastError = err?.name === "AbortError" ? "请求超时" : String(err?.message || e);
    }
  }
  note(key, false, "", lastError);
  return null;
}

/// Rust 侧配置拉取状态（公告、官方推荐这些走 invoke，不在本文件里 fetch）
export interface RemoteSourceState {
  name: string;
  ok: boolean;
  host: string;
  fallback_used: boolean;
  last_ok_ms: number;
  error: string;
}

let rustCache: { at: number; list: RemoteSourceState[] } | null = null;

export async function remoteSource(name: string): Promise<RemoteSourceState | null> {
  if (!rustCache || Date.now() - rustCache.at > 10_000) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const list = await invoke<RemoteSourceState[]>("remote_sources");
      rustCache = { at: Date.now(), list: Array.isArray(list) ? list : [] };
    } catch {
      return null;
    }
  }
  return rustCache.list.find((s) => s.name === name) ?? null;
}

function hhmm(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes());
}

function ymdhm(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 一行来源说明：连上用"来自 域名 · 时间"，连不上直说没连上并给原因 */
export function sourceLine(s: { ok: boolean; base?: string; host?: string; at?: number; last_ok_ms?: number; error?: string; fallback_used?: boolean }): string {
  const host = s.base || s.host || "";
  const time = hhmm(s.at ?? s.last_ok_ms ?? 0);
  if (s.ok) return `来自 ${host}${time ? " · " + time : ""}${s.fallback_used ? "（旧域名兜底）" : ""}`;
  return `没连上服务器${s.error ? "：" + s.error : ""}`;
}

export interface AnnouncementSource {
  source: string;
  stale: boolean;
  host: string;
  fallback_used: boolean;
  fetched_at_ms: number;
  error: string;
}

/** 公告来源说明：缓存兜底要明确标出缓存时间和网络失败原因 */
export function announcementSourceLine(s: AnnouncementSource): string {
  const source = (s.source || "").toLowerCase();
  if (source === "cache" || s.stale) {
    const when = ymdhm(s.fetched_at_ms);
    return `显示${when ? " " + when : ""}的缓存内容，没连上服务器${s.error ? "：" + s.error : ""}`;
  }
  if (source === "none") {
    return `没有缓存，没连上服务器${s.error ? "：" + s.error : ""}`;
  }
  return sourceLine({
    ok: true,
    host: s.host,
    last_ok_ms: s.fetched_at_ms,
    fallback_used: s.fallback_used,
  });
}
