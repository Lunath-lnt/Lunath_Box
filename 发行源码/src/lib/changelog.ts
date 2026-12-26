"use client";

import { fetchBox } from "@/lib/site";
import { APP_VERSION } from "@/lib/app-version";
import { IS_DEMO_BUILD } from "@/lib/build-flags";

// 更新日志：与官网 changelog.html 读取同一份 /config/changelog.json，
// 保证客户端「当前版本更新内容」和网页三段分组（修复 / 整理 / 开源）永远一致。
// 不再走 /api/releases 的 body 拼接结果 —— 那个接口把分组压成一整段文字，在界面上糊成一片。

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

/**
 * 随客户端内置的当前版本更新日志。
 *
 * 远端 `/config/changelog.json` 可能尚未同步当前版本，或在断网时不可达；
 * 这份数据是当前版本的权威兜底，任何情况下都应出现在全量日志里。
 * 各版本的具体更新条目由同目录的 `changelog-*.ts` 提供，避免把整段历史写死在运行时代码里。
 */
export const BUILTIN_CHANGELOG_MODULES: Record<string, () => Promise<{ default: ChangelogEntry[] }>> = {
  "14.4.0": () => import("./changelog-14.4.0"),
  "14.0.0": () => import("./changelog-14.0.0"),
  "14.3.2": () => import("./changelog-14.3.2"),
};

async function loadBundledEntries(): Promise<ChangelogEntry[]> {
  const groups = await Promise.all(
    Object.values(BUILTIN_CHANGELOG_MODULES).map(async (loader) => {
      const { default: entries } = await loader();
      return entries.map((entry) => {
        if (entry.groups) BUILTIN_CHANGELOG_GROUPS[entry.version] = entry.groups;
        return { ...entry, latest: entry.version === APP_VERSION };
      });
    }),
  );
  return groups.flat();
}

let builtinCache: Promise<ChangelogEntry[]> | null = null;

/** 返回随客户端内置的当前版本与基线版本更新日志，离线也可用（仅用于其它模块取内置数据）。 */
async function builtinEntries(): Promise<ChangelogEntry[]> {
  if (!builtinCache) builtinCache = loadBundledEntries();
  return builtinCache;
}

let cache: { at: number; data: ChangelogEntry[] } | null = null;
let pending: Promise<ChangelogEntry[]> | null = null;

/** 同步内置条目索引：供纯函数合并与测试使用；完整分组由 `getBuiltinChangelog()` 异步加载。 */
export const BUILTIN_CHANGELOG: ChangelogEntry[] = [
  { version: "14.4.0", date: "2026-12-25", latest: true },
  { version: "14.3.2", date: "2026-12-25" },
  { version: "14.0.0", date: "2026-12-21" },
];

/** 异步加载后回填的完整分组，供离线与远端合并复用。 */
const BUILTIN_CHANGELOG_GROUPS: Record<string, ChangelogGroup[]> = {};

/** 把版本号统一成不带 v 前缀的形式，兼容历史数据里的 v / V / vv 前缀。 */
export function normalizeChangelogVersion(version: string): string {
  return String(version || "").trim().replace(/^v+/i, "");
}

/** 展示用版本号：始终只带一个 v。 */
export function formatChangelogVersion(version: string): string {
  const normalized = normalizeChangelogVersion(version);
  return normalized ? `v${normalized}` : "";
}

/** 语义化版本比较：仅用于排序和判定“最新”，缺位按 0，预发布版排在正式版之前。 */
export function compareChangelogVersions(left: string, right: string): number {
  const parse = (value: string) => {
    const normalized = normalizeChangelogVersion(value);
    const [core, ...preParts] = normalized.split("-");
    const nums = core.split(".").map((part) => {
      const match = /^\d+/.exec(part);
      return match ? Number(match[0]) : 0;
    });
    return { nums, pre: preParts.join("-") };
  };
  const a = parse(left);
  const b = parse(right);
  for (let i = 0; i < Math.max(a.nums.length, b.nums.length); i += 1) {
    const diff = (a.nums[i] || 0) - (b.nums[i] || 0);
    if (diff !== 0) return diff;
  }
  if (!a.pre && b.pre) return 1;
  if (a.pre && !b.pre) return -1;
  return a.pre.localeCompare(b.pre, "en", { numeric: true });
}

/** 归一化条目，避免服务端写 v13.3.0 时被界面再次拼成 vv13.3.0。 */
export function normalizeChangelogEntry(entry: ChangelogEntry): ChangelogEntry {
  const version = normalizeChangelogVersion(entry.version);
  return {
    ...entry,
    version,
    date: String(entry.date || "").trim(),
  };
}

/**
 * 内置日志始终存在；远端同版本条目被内置内容替换，整体按版本号倒序，
 * “最新”只属于真正版本最高的条目，避免旧客户端把自身版本误标为最新。
 */
export function mergeChangelogEntries(remote: ChangelogEntry[] = []): ChangelogEntry[] {
  const builtin = BUILTIN_CHANGELOG.map((item) => ({
    ...normalizeChangelogEntry(item),
    ...(BUILTIN_CHANGELOG_GROUPS[item.version] ? { groups: BUILTIN_CHANGELOG_GROUPS[item.version] } : {}),
  }));
  const builtinVersions = new Set(builtin.map((item) => item.version));
  const seen = new Set(IS_DEMO_BUILD ? [] : builtinVersions);
  const remoteNorm = (Array.isArray(remote) ? remote : [])
    .filter((item): item is ChangelogEntry => Boolean(item && typeof item === "object"))
    .map(normalizeChangelogEntry);
  const history = remoteNorm
    .filter((item) => {
      if (!item.version || seen.has(item.version)) return false;
      seen.add(item.version);
      return true;
    })
    .map((item) => ({ ...item, latest: false }));
  // 网页演示版以管理端 changelog.json 为唯一准绳，同版本条目也优先采用远端内容；
  // 原生桌面客户端保持原有内置优先策略不变。
  const baseList = IS_DEMO_BUILD
    ? [
        ...history,
        ...builtin
          .filter((item) => {
            if (!item.version || seen.has(item.version)) return false;
            seen.add(item.version);
            return true;
          })
          .map((item) => ({ ...item, latest: false })),
      ]
    : [...builtin, ...history];
  const sorted = baseList.sort((a, b) =>
    compareChangelogVersions(b.version, a.version),
  );
  const newest = sorted[0]?.version;
  return sorted.map((item, index) => ({ ...item, latest: index === 0 && item.version === newest }));
}

/** 拉取全量更新日志（带 5 分钟内存缓存，多个界面共用一次请求） */
export async function fetchChangelog(force = false): Promise<ChangelogEntry[]> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL) return cache.data;
  if (pending) return pending;
  pending = (async () => {
    const fallback = cache?.data ?? mergeChangelogEntries(await builtinEntries());
    try {
      const response = await fetchBox("changelog", "/config/changelog.json", { cache: "no-store" });
      if (!response) return fallback;
      const data = await response.json();
      const list = Array.isArray(data) ? (data as ChangelogEntry[]) : [];
      if (list.length) {
        const merged = mergeChangelogEntries([
          ...list,
          ...(await builtinEntries()),
        ]);
        cache = { at: Date.now(), data: merged };
        return merged;
      }
      return fallback;
    } catch {
      return fallback;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

/** 返回随客户端内置的全部版本更新日志，离线也可用。 */
export function getBuiltinChangelog(): Promise<ChangelogEntry[]> {
  return builtinEntries();
}

/** 取指定版本的日志条目；版本号大小写与 v 前缀都不敏感，取不到时回退最新一条 */
export async function fetchChangelogForVersion(version: string): Promise<ChangelogEntry | null> {
  const hit = await findChangelogForVersion(version);
  if (hit) return hit;
  const list = await fetchChangelog();
  return list[0] || null;
}

/** 严格按版本匹配，找不到返回 null；更新弹窗据此回退到发行接口正文。 */
export async function findChangelogForVersion(version: string): Promise<ChangelogEntry | null> {
  const list = await fetchChangelog();
  if (!list.length) return null;
  const want = normalizeChangelogVersion(version);
  return list.find((e) => normalizeChangelogVersion(e.version) === want) || null;
}

/** 全量日志默认优先定位当前版本；当前版本不在列表时回退第一条 */
export function preferredChangelogVersion(
  entries: ChangelogEntry[],
  currentVersion: string,
): string {
  if (!entries.length) return "";
  const want = normalizeChangelogVersion(currentVersion);
  return entries.find((entry) => normalizeChangelogVersion(entry.version) === want)?.version
    || entries[0].version
    || "";
}

/** 归一化分组：过滤空组，保证渲染端拿到的一定是可展示的条目 */
export function normalizeGroups(entry?: ChangelogEntry | null): ChangelogGroup[] {
  if (!entry || !Array.isArray(entry.groups)) return [];
  return entry.groups
    .map((g) => {
      // items 声明是数组，但线上 changelog.json 人手维护，写错成字符串/
      // 对象时 (g.items || []).map 会直接抛 TypeError 把更新弹窗打崩
      const raw = (g as { items?: unknown } | null | undefined)?.items;
      const items = (Array.isArray(raw) ? raw : raw == null ? [] : [raw])
        .map((i) => String(i).trim())
        .filter(Boolean);
      return { label: String(g?.label || "").trim(), items };
    })
    .filter((g) => g.items.length > 0);
}

/** 没有分组结构时的兜底正文 */
export function fallbackBody(entry?: ChangelogEntry | null): string {
  return String(entry?.body || entry?.description || "").trim();
}

/**
 * 把"一堆文字"拆成和网页一样的分组。
 *
 * 为什么要它：changelog.json 拉不到时，界面只能退回发行版正文，
 * 而发行版正文是一整篇 Markdown（## 安装 / ## 修复 / ## 署名 …），
 * 直接铺出来就是用户反复圈的"更新说明糊成一片、不换行"。
 * 这里只挑真正的更新分组，安装、源码、历史版本、署名这些一律不进弹窗。
 *
 * 认两种写法：
 *   1) `## 修复` 这类小标题分节，节内 `- 条目`；
 *   2) 没有小标题时，按条目开头的"修复：xxx""新增：xxx"归类。
 * 两种都没有结果才让调用方回退到纯文本。
 */
const GROUP_LABELS = ["新增", "优化", "修复", "整理", "开源", "变更", "移除", "性能", "安全", "改进", "文档", "其他"];
const MAX_GROUPS = 6;
const MAX_ITEMS_PER_GROUP = 8;

/** 去掉 Markdown 的行内记号，界面里不需要看到星号和反引号 */
function stripInlineMarkdown(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** 标题清洗：去掉 "## "、"·"、"【】" 这类装饰，只留分组名 */
function cleanLabel(s: string): string {
  return stripInlineMarkdown(s.replace(/^[·•\-*#\s]+/, "").replace(/[【\[]([^】\]])[】\]]/g, "$1")).slice(0, 8);
}

export function groupsFromPlainText(text: string): ChangelogGroup[] {
  const body = String(text || "").replace(/\r\n?/g, "\n");
  if (!body.trim()) return [];

  const order: string[] = [];
  const buckets = new Map<string, string[]>();
  const push = (label: string, item: string) => {
    const key = label || "更新";
    if (!buckets.has(key)) {
      buckets.set(key, []);
      order.push(key);
    }
    const arr = buckets.get(key)!;
    if (arr.length < MAX_ITEMS_PER_GROUP && item && !arr.includes(item)) arr.push(item);
  };

  let section: string | null = null;
  // 整篇里只要有 ## 小标题，标题之外的散文（项目简介、署名段）就一律不进弹窗
  const hasHeading = /^#{1,6}\s+/m.test(body);
  const isBareLink = (s: string) => /^https?:\/\/\S+$/i.test(s);
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) {
      const label = cleanLabel(heading[1]);
      // 只认更新分组；安装 / 源码 / 历史版本 / 署名这些开的是另一类章节，置空当过滤器用
      section = GROUP_LABELS.some((g) => label.includes(g)) ? label : "";
      if (section) push(section, "");
      continue;
    }
    if (section === "") continue; // 落在非更新章节里，丢掉

    const bullet = line.match(/^[-*+•]\s+(.+)$/) || line.match(/^\d+[.)]\s+(.+)$/);
    if (bullet) {
      const text2 = stripInlineMarkdown(bullet[1]);
      // section 为 null = 整篇没有小标题，这类条目归进"更新"，不能丢
      if (text2.length > 3 && !isBareLink(text2)) push(section === null ? "更新" : section, text2);
      continue;
    }

    // 没有小标题也没有破折号：靠"修复：xxx"这种前缀归类
    if (!section && !hasHeading) {
      const prefixed = line.match(/^(新增|优化|修复|整理|开源|变更|移除|性能|安全|改进)\s*[：:]\s*(.+)$/);
      if (prefixed) {
        push(cleanLabel(prefixed[1]), stripInlineMarkdown(prefixed[2]));
        continue;
      }
      const plain = stripInlineMarkdown(line);
      if (plain.length > 6 && !isBareLink(plain)) push("", plain);
    }
  }

  return order
    .filter((label) => label !== "")
    .slice(0, MAX_GROUPS)
    .map((label) => ({ label, items: buckets.get(label)!.filter(Boolean) }))
    .filter((g) => g.items.length > 0);
}

/**
 * 统一取分组：优先服务器结构化数据，其次把兜底正文拆成同样的三段式。
 * 调用方（更新弹窗、关于页）只认这一个入口，两条路径的观感才不会分叉。
 */
export function resolveGroups(entry: ChangelogEntry | null | undefined, extraBody?: string): ChangelogGroup[] {
  const structured = normalizeGroups(entry);
  if (structured.length) return structured;
  return groupsFromPlainText(fallbackBody(entry) || extraBody || "");
}

/** 按版本/日期/分组条目/正文过滤全量日志，空格分词按 AND 匹配 */
export function filterChangelogEntries(
  entries: ChangelogEntry[],
  query: string,
  currentVersion: string,
  onlyCurrent = false,
): ChangelogEntry[] {
  const tokens = String(query || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const current = normalizeChangelogVersion(currentVersion);

  return entries.filter((entry) => {
    if (onlyCurrent && normalizeChangelogVersion(entry.version) !== current) return false;
    if (!tokens.length) return true;
    const groups = normalizeGroups(entry);
    const haystack = [
      entry.version,
      entry.date,
      entry.badge || "",
      fallbackBody(entry),
      ...groups.flatMap((group) => [group.label, ...group.items]),
    ]
      .join("\n")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}
