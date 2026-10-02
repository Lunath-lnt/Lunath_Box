"use client";

// 更新日志：与官网 changelog.html 读取同一份 /config/changelog.json，
// 保证客户端「当前版本更新内容」和网页三段分组（修复 / 整理 / 开源）永远一致。
// 不再走 /api/releases 的 body 拼接结果 —— 那个接口把分组压成一整段文字，在界面上糊成一片。

const CHANGELOG_URL = "https://box.lunath.top/config/changelog.json";
const CACHE_TTL = 5 * 60 * 1000;

export interface ChangelogGroup {
  label: string;
  items: string[];
}

export interface ChangelogEntry {
  version: string;
  date: string;
  badge?: string;
  latest?: boolean;
  groups?: ChangelogGroup[];
  /** 旧条目或服务器降级时的纯文本兜底 */
  body?: string;
  description?: string;
  asset?: { name?: string; url?: string; size?: number };
}

let cache: { at: number; data: ChangelogEntry[] } | null = null;
let pending: Promise<ChangelogEntry[]> | null = null;

/** 拉取全量更新日志（带 5 分钟内存缓存，多个界面共用一次请求） */
export async function fetchChangelog(force = false): Promise<ChangelogEntry[]> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL) return cache.data;
  if (pending) return pending;
  pending = (async () => {
    try {
      const response = await fetch(CHANGELOG_URL, { cache: "no-store" });
      if (!response.ok) return cache?.data ?? [];
      const data = await response.json();
      const list = Array.isArray(data) ? (data as ChangelogEntry[]) : [];
      if (list.length) cache = { at: Date.now(), data: list };
      return list.length ? list : (cache?.data ?? []);
    } catch {
      return cache?.data ?? [];
    } finally {
      pending = null;
    }
  })();
  return pending;
}

/** 取指定版本的日志条目；版本号大小写与 v 前缀都不敏感，取不到时回退最新一条 */
export async function fetchChangelogForVersion(version: string): Promise<ChangelogEntry | null> {
  const list = await fetchChangelog();
  if (!list.length) return null;
  const want = String(version || "").replace(/^v/i, "");
  const hit = list.find((e) => String(e.version || "").replace(/^v/i, "") === want);
  return hit || list[0];
}

/** 归一化分组：过滤空组，保证渲染端拿到的一定是可展示的条目 */
export function normalizeGroups(entry?: ChangelogEntry | null): ChangelogGroup[] {
  if (!entry || !Array.isArray(entry.groups)) return [];
  return entry.groups
    .map((g) => ({ label: String(g?.label || "").trim(), items: (g?.items || []).map((i) => String(i)).filter(Boolean) }))
    .filter((g) => g.items.length > 0);
}

/** 没有分组结构时的兜底正文 */
export function fallbackBody(entry?: ChangelogEntry | null): string {
  return String(entry?.body || entry?.description || "").trim();
}
