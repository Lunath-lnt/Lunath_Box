"use client";

// 站点基址与拉取状态。
//
// 全部连接统一走 box.lunath.cn（HTTPS）。
// 界面只展示来源与成败，不暴露任何内部连接细节。
//
// 性能设计（v12.8.0）：
// - 单端口直连，不再做竞速兜底，行为可预期
// - 每个请求带 AbortController 超时（8s），不会因为一个慢请求卡住界面
//
// 健壮性设计（v13.2.0）：
// - 每个基址失败后自动重试（指数退避），再按顺序兜底到备用端口，减少瞬时抖动导致的失败
//
// 端口设计（v13.2.0 实测校正）：
// - 443 是标准 HTTPS 口，也是实测最快的口（无需额外跳转、证书正常），作为主口；
// - 1314 是服务器的「主公开端口」（nginx 经回环转发），与 443 同站同内容，作为同机备用口；
// - 8445 已降级为旧兼容口（301 跳转到 :1314），客户端不再使用，避免每次请求多一跳；
// - 2053 从未在服务器防火墙放行，实测 ECONNREFUSED，已从清单移除（旧版把它当兜底口，
//   每次失败都要白白等一轮超时+重试，是「请求慢/易失败」的元凶之一）。

/**
 * 服务器基址清单（顺序即优先级），与 Rust 侧 site.rs BASES 保持一致。
 * 全部走 HTTPS；443 为主口（不带端口号），1314 为同机备用口。
 * 域名切换指南：box.lunath.cn 为主域名；换主域名时把新域名
 * 放第一位、旧域名挪后面当兜底，改这一处即可（fetchBox 顺序兜底、boxUrl 取第一项）。
 */
export const BOX_BASES = ["https://box.lunath.cn", "https://box.lunath.cn:1314"];

/**
 * 界面上永远只出现短中文状态，原始错误（URL / DNS / os error / 堆栈）只进 console.debug。
 * 界面里出现 "error sending request for url ... dns error ... os error 11001" 这种串，
 * 既不解决问题又让用户以为软件坏了；细节留给需要排查的人在控制台看。
 */
function debugRaw(context: string, raw: unknown) {
  if (raw === undefined || raw === null || raw === "") return;
  console.debug("[site]", context, raw);
}

/** 单请求总超时（毫秒） */
const REQUEST_TIMEOUT_MS = 8000;

/** 单基址失败后的自动重试次数（不含首次请求）。瞬时抖动不应直接判死。 */
const REQUEST_RETRIES = 2;
/** 重试间隔基数（毫秒），逐次递增：350ms、700ms … */
const RETRY_BACKOFF_MS = 350;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

import { IS_DEMO_BUILD } from "@/lib/build-flags";
import { demoHttpResponse, fetchDemoJson } from "@/lib/demo-mock";
import i18n from "i18next";
/** 界面文案：i18next 就绪后走语言包；未就绪（模块单测）回退中文原文并做 {{var}} 插值 */
const tSafe = (key: string, zh: string, opts?: Record<string, string>): string => {
  if (i18n.isInitialized) return i18n.t(key, { ...opts, defaultValue: zh });
  return zh
    .split("{{")
    .map((seg, i) => {
      if (i === 0) return seg;
      const end = seg.indexOf("}}");
      if (end < 0) return "{{" + seg;
      return String(opts?.[seg.slice(0, end)] ?? "") + seg.slice(end + 2);
    })
    .join("");
};

/** 演示站里"官方来源"的主机名：同源拉的是站点根，来源行显示它而不是本地端口 */
const DEMO_HOST = "box.lunath.cn";

/**
 * 演示构建专用：同源拉站点根的一个 /config/*.json。
 *
 * 复用 demo-mock 的同源拉取实现（那边还有 60 秒会话缓存），
 * 把解析后的 JSON 再包成一个只读一次的 Response。
 */
async function fetchDemoConfig(file: string, init?: RequestInit): Promise<Response | null> {
  const data = await fetchDemoJson<unknown>(file, init);
  if (data === null) return null;
  const body = JSON.stringify(data);
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => JSON.parse(body),
    text: async () => body,
  } as unknown as Response;
}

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

/** 桌面端用 Tauri 原生 HTTP，绕开 WebView CORS；浏览器/测试环境仍用 fetch。 */
async function requestWithTimeout(
  base: string,
  path: string,
  init: RequestInit | undefined,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = base + path;
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
      return await tauriFetch(url, { ...init, signal: controller.signal });
    }
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 只请求主域一次，不重试、不切换备用口。
 *
 * 用于反馈提交这类非幂等 POST：超时后自动重试可能让同一条反馈写入两次，
 * 因此由调用方决定失败后是否让用户手动重试。桌面端仍复用 Tauri HTTP 能力。
 */
export async function requestBoxOnce(
  path: string,
  init?: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> {
  if (IS_DEMO_BUILD) {
    const res = await demoFetchBox("request-once", path, init);
    if (!res) throw new Error(tSafe("site.status.demoMode", "演示模式"));
    return res;
  }
  return requestWithTimeout(BOX_BASES[0], path, init, timeoutMs);
}

/** 带超时的单基址请求 */
async function tryBase(
  base: string,
  path: string,
  init: RequestInit | undefined,
  timeoutMs: number
): Promise<Response> {
  return requestWithTimeout(base, path, init, timeoutMs);
}

/**
 * 演示构建的站点请求：同源拉 /config/*.json。
 *
 * 路径映射（演示站挂在 /demo/ 下，必须显式回到站点根）：
 *   - path 以 "/config/" 开头 → 去掉 "/demo" 前缀后按站点根的绝对路径请求，
 *     即 "/config/notice.json"。用站点根而不是 "../config/notice.json"：
 *     浏览器会把 "../" 折叠掉，../config/notice.json 最终仍落在 /demo/config/notice.json，
 *     而那条路径被 nginx 的 try_files 回退成 index.html（200 + HTML），解析 JSON 必失败。
 *   - "/api/*" → 一律走云更新关闭策略（见 demoHttpResponse），不联网。
 *
 * 拉不到时返回 null，调用方继续走各自的内置兜底（内置推荐列表 / 内置提示词库 / 内置收款码…），
 * 界面不出现任何报错。
 */
async function demoFetchBox(key: string, path: string, init?: RequestInit): Promise<Response | null> {
  const route = path.split("?")[0];

  // 云更新在演示站彻底关闭：不联网，接口固定返回"当前版本"。
  if (route.startsWith("/api/releases")) {
    const mock = demoHttpResponse(route);
    if (mock) {
      note(key, true, DEMO_HOST, "");
      return mock;
    }
    note(key, false, "", tSafe("site.status.demoMode", "演示模式"));
    return null;
  }

  // 官方配置：同源拉站点根的同名文件
  if (route.startsWith("/config/")) {
    const res = await fetchDemoConfig(route.slice("/config/".length), init);
    if (res) {
      note(key, true, DEMO_HOST, "");
      return res;
    }
    note(key, false, "", tSafe("site.status.offline", "暂时没连上服务器"));
    return null;
  }

  // 其余路径（改枪码等业务接口）：演示环境不连后端，走本地固定数据。
  const mock = demoHttpResponse(route);
  if (mock) {
    note(key, true, DEMO_HOST, "");
    return mock;
  }
  note(key, false, "", tSafe("site.status.demoMode", "演示模式"));
  return null;
}

/**
 * 顺序兜底拉取：先打主口（443），失败重试后再兜底备用口（1314），单请求超时 8s，失败只进日志。
 * 哪个先成功用哪个。全失败返回 null，调用方保留自己的回退逻辑。
 * key 用来给界面显示来源（同 key 覆盖，只记最近一次）。
 */
export async function fetchBox(key: string, path: string, init?: RequestInit): Promise<Response | null> {
  // 演示构建（官网在线体验）：不发跨域请求，改为同源拉站点根的 /config/*.json。
  //
  // 为什么改：演示站与官网同源（https://box.lunath.cn/demo/），同源 fetch 不会被 CORS 拦，
  // 也不会在控制台刷一屏红字。这样公告、官方推荐、赞助码就能和官网保持一致，
  // 而不是一份写死的演示数据。
  //
  // 云更新（/api/releases*）例外：演示站彻底关掉云更新，
  // 永远返回"当前版本"，界面上不会出现"发现新版本"提示或下载按钮。
  if (IS_DEMO_BUILD) {
    return demoFetchBox(key, path, init);
  }

  let winner: Response | null = null;
  let lastError = tSafe("site.status.noRequest", "没发起请求");
  // 顺序兜底 + 自动重试：主口失败（网络/超时/HTTP 错误）先在本口重试，
  // 仍失败再依次试备用基址。重试间隔逐次递增，避免瞬时抖动直接判死。
  // 失败原因只进日志，界面显示友好文案。
  for (const base of BOX_BASES) {
    for (let attempt = 0; attempt <= REQUEST_RETRIES; attempt++) {
      try {
        const res = await tryBase(base, path, init, REQUEST_TIMEOUT_MS);
        if (res && res.ok) {
          winner = res;
          note(key, true, base, "");
          break;
        }
        lastError = res ? "HTTP " + res.status : lastError;
      } catch (e) {
        const err = e as { name?: string; message?: string };
        lastError = err?.name === "AbortError" ? tSafe("site.status.timeout", "请求超时") : tSafe("site.status.networkUnavailable", "网络不可用");
        debugRaw(`fetchBox(${key}) ${base}${path}`, err?.message || e);
      }
      if (winner) break;
      if (attempt < REQUEST_RETRIES) {
        debugRaw(`fetchBox(${key}) 第 ${attempt + 1} 次重试 ${base}${path}`, lastError);
        await sleep(RETRY_BACKOFF_MS * (attempt + 1));
      }
    }
    if (winner) break;
  }

  if (winner) return winner;
  note(key, false, "", lastError);
  return null;
}

/// Rust 侧配置拉取状态（公告、官方推荐这些走 invoke，不在本文件里 fetch）
export interface RemoteSourceState {
  name: string;
  ok: boolean;
  host: string;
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

/**
 * 一行来源说明：连上用"来自 域名 · 时间"，连不上只说"没连上服务器"。
 *
 * 刻意不带 s.error：这个字段上游是 Rust reqwest / 浏览器 fetch 的原始报错
 * （"error sending request for url ... dns error ... os error 11001"），
 * 直接拼进界面就是用户截图里那种"报错显示在界面外"。
 * 原始细节退到 console.debug，界面只留一句短中文。
 */
export function sourceLine(s: { ok: boolean; base?: string; host?: string; at?: number; last_ok_ms?: number; error?: string }): string {
  const host = s.base || s.host || "";
  const time = hhmm(s.at ?? s.last_ok_ms ?? 0);
  if (s.ok) {
    // 连上了却不知道来源：宁可整行不显示，也不要渲染出一个孤零零的"来自 "
    if (!host) return "";
    return tSafe("site.sourceLine.from", "来自 {{host}}{{time}}", { host, time: time ? " · " + time : "" });
  }
  debugRaw("sourceLine", s.error);
  return tSafe("site.status.notConnected", "没连上服务器");
}

export interface AnnouncementSource {
  source: string;
  stale: boolean;
  host: string;
  fetched_at_ms: number;
  error: string;
}

/** 公告来源说明：缓存兜底只标缓存时间，任何原始错误串都不进界面（细节进 console.debug） */
export function announcementSourceLine(s: AnnouncementSource): string {
  const source = (s.source || "").toLowerCase();
  if (s.error) debugRaw(`announcementSourceLine(${source || "unknown"})`, s.error);
  if (source === "cache" || s.stale) {
    const when = ymdhm(s.fetched_at_ms);
    return tSafe("site.announcement.cachedNote", "显示{{when}}的缓存内容（暂时没连上服务器）", { when: when ? " " + when : "" });
  }
  if (source === "none") {
    return tSafe("site.status.offline", "暂时没连上服务器");
  }
  return sourceLine({
    ok: true,
    host: s.host,
    last_ok_ms: s.fetched_at_ms,
  });
}
