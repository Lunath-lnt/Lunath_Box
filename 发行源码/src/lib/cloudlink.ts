/**
 * 云盘直链解析 —— 客户端 API 客户端。
 *
 * 约定：解析与登录态全部在云端 `cloudlink` 完成，这里只发请求、拿直链。
 * 客户端不保存、不接收、不打印任何蓝奏云登录态（cookie），也不碰提取码以外的凭据。
 *
 * 基址：默认 https://dl.box.lunath.cn（与官网同域的独立服务），
 * 可用 VITE_CLOUDLINK_BASE 覆盖（本地联调指向 http://127.0.0.1:5217）。
 */
import { IS_DEMO_BUILD } from "./build-flags";
import i18n from "@/lib/i18n";

export type CloudProvider = "lanzou" | "youxiang";

export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export interface QuotaInfo {
  used: number;
  limit: number;
}

export type CloudLinkStatus = "active" | "trashed";
export type CloudLinkDeletedBy = "user" | "admin" | "system" | "legacy";

export interface CloudLinkItem {
  id: string;
  provider: CloudProvider;
  fileName: string;
  fileSize: number;
  shareUrl: string;
  createdAt: number;
  accessCount: number;
  /** active = 可用；trashed = 在回收站中，到期后由服务端永久清理 */
  status?: CloudLinkStatus;
  /** 进入回收站的时间（毫秒）；旧版 deleted 记录可能没有该字段 */
  deletedAt?: number | null;
  /** 服务端永久清理时间（毫秒）；旧版记录可能没有该字段 */
  purgeAt?: number | null;
  /** 关闭类型标签（如「违规封禁」「用户删除」）；未关闭为 null */
  deletedType?: string | null;
  /** 管理端自主选择的封禁原因 */
  banReason?: string | null;
  /** 谁将直链移入回收站 */
  deletedBy?: CloudLinkDeletedBy | null;
}

export interface ResolvedLink {
  id: string;
  provider: CloudProvider;
  fileName: string;
  fileSize: number;
  directUrl: string;
  shareUrl: string;
}

export interface CloudSession {
  username: string;
  quota: QuotaInfo;
}

export interface CloudServerCapabilities {
  serverStatus: boolean;
  recycleBin: boolean;
  permanentDelete: boolean;
  autoCleanup: boolean;
  adminManagement: boolean;
  userQuota: boolean;
}

export interface CloudServerStorageStatus {
  ready: boolean;
  stats: {
    total: number;
    active: number;
    trashed: number;
    expiredDue: number;
    earliestPurgeAt: number | null;
    retentionDays: number;
    serverTime: number;
  } | null;
}

export interface CloudServerStatus {
  service: string;
  version: string;
  serverTime: number;
  uptimeSec: number;
  retentionDays: number;
  storage: CloudServerStorageStatus;
  capabilities: CloudServerCapabilities;
  latencyMs?: number;
}

export interface CloudLinkListResult {
  items: CloudLinkItem[];
  quota: QuotaInfo;
  retentionDays?: number;
  serverTime?: number;
}

export interface LinkPartition {
  active: CloudLinkItem[];
  trash: CloudLinkItem[];
}

export interface DeleteLinkResult {
  deleted: boolean;
  movedToTrash?: boolean;
  item?: CloudLinkItem;
}

export interface PurgeLinkResult {
  deleted: boolean;
  permanent: boolean;
  id?: string;
}

export interface TrashCountdown {
  unit: "days" | "hours" | "minutes";
  count: number;
}

export type CloudLinkSort = "newest" | "oldest" | "name" | "size" | "access";

export interface CloudLinkQuery {
  query?: string;
  provider?: CloudProvider | "all";
  sort?: CloudLinkSort;
}

export interface SequentialBatchResult {
  succeeded: string[];
  failed: Array<{ id: string; message: string }>;
}

export type CloudErrorCode =
  | "INVALID_LINK"
  | "MODE_MISMATCH"
  | "PWD_REQUIRED"
  | "PWD_WRONG"
  | "PARSE_FAILED"
  | "PROVIDER_NOT_CONFIGURED"
  | "QUOTA_EXCEEDED"
  | "UNAUTHENTICATED"
  | "ACCOUNT_BANNED"
  | "INVALID_CREDENTIALS"
  | "LOGIN_LOCKED"
  | "USERNAME_TAKEN"
  | "PASSWORD_WEAK"
  | "USERNAME_INVALID"
  | "REGISTER_RATE_BANNED"
  | "REGISTER_RATE_LIMITED"
  | "PURGE_UNSUPPORTED"
  | "NETWORK"
  | "UNKNOWN";

export class CloudlinkError extends Error {
  code: CloudErrorCode;
  /** 服务端给的原始 code（可能比联合类型更细，保留用于日志与文案兜底） */
  rawCode: string;
  quota?: QuotaInfo;
  /** 本次请求的完整 X-Request-Id；展示只取后 8 位 */
  requestId?: string;

  constructor(code: CloudErrorCode, message: string, rawCode = "", quota?: QuotaInfo, requestId?: string) {
    super(message);
    this.code = code;
    this.rawCode = rawCode || code;
    this.quota = quota;
    this.requestId = requestId;
  }
}

const RAW_BASE = (import.meta.env.VITE_CLOUDLINK_BASE as string | undefined) || "https://dl.box.lunath.cn";
export const CLOUDLINK_BASE = RAW_BASE.replace(/\/+$/, "");

/** 构造当前部署基址下的直链地址；所有界面复制入口都走这里，避免自托管时误复制生产域名。 */
export function buildDirectLinkUrl(id: string): string {
  return `${CLOUDLINK_BASE}/d/${encodeURIComponent(String(id || ""))}`;
}

/** demo 构建没有后端：用内存假数据把界面填满，便于官网在线体验。 */
const demo = {
  session: null as CloudSession | null,
  links: [] as CloudLinkItem[],
};

const DEMO_NOW = Date.now();

const DEMO_SEED: CloudLinkItem[] = [
  {
    id: "demo-1",
    provider: "lanzou",
    fileName: "Lunath_Box_13.3.0.exe",
    fileSize: 190842880,
    shareUrl: "https://wws.lanzoui.com/tp/iDUSepvqibg",
    createdAt: DEMO_NOW - 36e5,
    accessCount: 12,
    status: "active",
  },
  {
    id: "demo-2",
    provider: "youxiang",
    fileName: "驱动备份_2026-12.zip",
    fileSize: 483183820,
    shareUrl: "https://www.ilanzou.com/s/03hHnel",
    createdAt: DEMO_NOW - 864e5,
    accessCount: 3,
    status: "active",
  },
  {
    // 演示回收站：保留服务端封禁原因、移入时间与 30 天清理期限。
    id: "demo-3",
    provider: "lanzou",
    fileName: "素材包_已下架.zip",
    fileSize: 24 * 1024 * 1024,
    shareUrl: "https://wws.lanzoui.com/tp/demoDeleted",
    createdAt: DEMO_NOW - 1728e5,
    accessCount: 41,
    status: "trashed",
    deletedAt: DEMO_NOW - 2 * 864e5,
    purgeAt: DEMO_NOW + (TRASH_RETENTION_DAYS - 2) * 864e5,
    deletedType: "违规封禁",
    banReason: "违规封禁",
    deletedBy: "admin",
  },
];

function nextDemoId() {
  return "demo-" + Math.random().toString(36).slice(2, 8);
}

/** 生成请求标识：优先 crypto.randomUUID()，不可用时退化为时间戳+随机数。 */
function generateRequestId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* 走退化分支 */
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 展示用短 id：取完整 id 的后 8 位。 */
function shortRequestId(id: string): string {
  return id.slice(-8);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (IS_DEMO_BUILD) return demoRequest<T>(path, init);
  const requestId = generateRequestId();
  const method = String(init?.method || "GET").toUpperCase();
  const headers = {
    ...(init?.body != null ? { "Content-Type": "application/json" } : {}),
    ...(init?.headers || {}),
  };
  let res: Response;
  try {
    res = await fetch(CLOUDLINK_BASE + path, {
      ...init,
      credentials: "include",
      headers,
    });
  } catch {
    throw new CloudlinkError(
      "NETWORK",
      i18n.t("cloudLink.connectFailedTpl", { id: shortRequestId(requestId) }),
      "NETWORK",
      undefined,
      requestId,
    );
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const payload = (body || {}) as { ok?: boolean; data?: unknown; code?: string; message?: string; quota?: QuotaInfo };
  if (res.ok && payload.ok) return payload.data as T;
  // 兼容旧版删除接口的 204 / 空响应：HTTP 成功即视为删除请求已受理。
  if (res.ok && body === null && method === "DELETE") return undefined as T;
  const code = (payload.code || "UNKNOWN") as CloudErrorCode;
  throw new CloudlinkError(
    code,
    i18n.t("cloudLink.errorMessageTpl", { message: payload.message || i18n.t("cloudLink.requestFailed"), id: shortRequestId(requestId) }),
    payload.code,
    payload.quota,
    requestId,
  );
}

/** demo 模式：本地内存模拟，不触网。 */
async function demoRequest<T>(path: string, init?: RequestInit): Promise<T> {
  await new Promise((r) => setTimeout(r, 220));
  const method = (init?.method || "GET").toUpperCase();
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  const [pathname, rawQuery = ""] = path.split("?");
  const query = new URLSearchParams(rawQuery);
  if (IS_DEMO_BUILD && demo.links.length === 0 && pathname.startsWith("/api/links") && method === "GET") {
    demo.links = DEMO_SEED.map((x) => ({ ...x }));
  }
  if (pathname === "/api/auth/me") {
    if (!demo.session) throw new CloudlinkError("UNAUTHENTICATED", i18n.t("cloudLink.needLogin"));
    return { ...demo.session } as unknown as T;
  }
  if (pathname === "/api/auth/login" || pathname === "/api/auth/register") {
    const username = String(body.username || "demo");
    const used = demo.links.filter((x) => (x.status || "active") === "active").length;
    demo.session = { username, quota: { used, limit: 30 } };
    return { ...demo.session } as unknown as T;
  }
  if (pathname === "/api/auth/logout") {
    demo.session = null;
    return {} as T;
  }
  if (pathname === "/api/status" || pathname === "/api/health") {
    const source = demo.links.length > 0 ? demo.links : DEMO_SEED;
    const active = source.filter((x) => (x.status || "active") === "active").length;
    const trashed = source.length - active;
    const purgeTimes = source
      .map((x) => x.purgeAt)
      .filter((x): x is number => typeof x === "number" && Number.isFinite(x));
    return {
      service: "lunath-cloudlink",
      version: "14.3.2",
      serverTime: Date.now(),
      uptimeSec: 86400,
      retentionDays: TRASH_RETENTION_DAYS,
      storage: {
        ready: true,
        stats: {
          total: source.length,
          active,
          trashed,
          expiredDue: 0,
          earliestPurgeAt: purgeTimes.length > 0 ? Math.min(...purgeTimes) : null,
          retentionDays: TRASH_RETENTION_DAYS,
          serverTime: Date.now(),
        },
      },
      capabilities: {
        serverStatus: true,
        recycleBin: true,
        permanentDelete: true,
        autoCleanup: true,
        adminManagement: true,
        userQuota: true,
      },
    } as unknown as T;
  }
  if (pathname === "/api/links" && method === "GET") {
    if (!demo.session) throw new CloudlinkError("UNAUTHENTICATED", i18n.t("cloudLink.needLogin"));
    const active = demo.links.filter((x) => (x.status || "active") === "active").length;
    return {
      items: demo.links.map((x) => normalizeCloudLinkItem(x)),
      quota: { used: active, limit: 30 },
      retentionDays: TRASH_RETENTION_DAYS,
      serverTime: Date.now(),
    } as unknown as T;
  }
  if (pathname === "/api/links/resolve") {
    if (!demo.session) throw new CloudlinkError("UNAUTHENTICATED", i18n.t("cloudLink.needLogin"));
    const provider = body.provider as CloudProvider;
    const shareUrl = String(body.shareUrl || "");
    if (!shareUrl) throw new CloudlinkError("INVALID_LINK", i18n.t("cloudLink.pasteLink"));
    if (provider === "lanzou" && /ilanzou\.com\/s\//.test(shareUrl)) {
      throw new CloudlinkError("MODE_MISMATCH", i18n.t("cloudLink.needYunTip"));
    }
    if (provider === "youxiang" && !/ilanzou\.com\/s\//.test(shareUrl)) {
      throw new CloudlinkError("MODE_MISMATCH", i18n.t("cloudLink.needLanzouTip"));
    }
    const item: CloudLinkItem = {
      id: nextDemoId(),
      provider,
      fileName: provider === "lanzou" ? "示例文件.zip" : "示例文件_优享.zip",
      fileSize: 1024 * 1024 * 18,
      shareUrl,
      createdAt: Date.now(),
      accessCount: 0,
      status: "active",
      deletedAt: null,
      purgeAt: null,
      deletedType: null,
      banReason: null,
      deletedBy: null,
    };
    demo.links = [item, ...demo.links];
    return {
      ...item,
      directUrl: "https://dl.box.lunath.cn/d/" + item.id,
    } as unknown as T;
  }
  if (pathname.startsWith("/api/links/") && method === "DELETE") {
    const id = decodeURIComponent(pathname.split("/").pop()!);
    const permanent = query.get("permanent") === "1" || query.get("permanent") === "true";
    const current = demo.links.find((x) => x.id === id);
    if (!current) throw new CloudlinkError("INVALID_LINK", i18n.t("cloudLink.requestFailed"));
    if (permanent) {
      if (current.status !== "trashed") {
        throw new CloudlinkError("PURGE_UNSUPPORTED", i18n.t("cloudDrive.purgeOnlyTrashed"));
      }
      demo.links = demo.links.filter((x) => x.id !== id);
      return { deleted: true, permanent: true, id } as unknown as T;
    }
    if (current.status === "trashed") {
      return { deleted: true, movedToTrash: true, item: current } as unknown as T;
    }
    const deletedAt = Date.now();
    const item = normalizeCloudLinkItem({
      ...current,
      status: "trashed",
      deletedAt,
      purgeAt: deletedAt + TRASH_RETENTION_MS,
      deletedType: "用户删除",
      banReason: null,
      deletedBy: "user",
    });
    demo.links = demo.links.map((x) => (x.id === id ? item : x));
    return { deleted: true, movedToTrash: true, item } as unknown as T;
  }
  throw new CloudlinkError("UNKNOWN", i18n.t("cloudLink.demoNotSupported"));
}

export function isDemoCloudDrive() {
  return IS_DEMO_BUILD;
}

export async function me(): Promise<CloudSession> {
  return request<CloudSession>("/api/auth/me");
}

/** 读取服务端版本、回收站/永久删除能力与聚合状态（不携带任何用户数据）。 */
export async function getServerStatus(): Promise<CloudServerStatus> {
  const clock = typeof performance !== "undefined" && typeof performance.now === "function"
    ? () => performance.now()
    : () => Date.now();
  const startedAt = clock();
  const data = await request<CloudServerStatus>("/api/status");
  return {
    ...data,
    latencyMs: Math.max(0, Math.round(clock() - startedAt)),
  };
}

export async function register(username: string, password: string): Promise<CloudSession> {
  return request<CloudSession>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export async function login(username: string, password: string): Promise<CloudSession> {
  return request<CloudSession>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export async function logout(): Promise<void> {
  await request<unknown>("/api/auth/logout", { method: "POST", body: "{}" });
}

/** 统一修正旧版 deleted 状态、秒级时间戳与缺失的 30 天期限。 */
export function normalizeCloudLinkItem(raw: CloudLinkItem & { expiresAt?: number | null }, now = Date.now()): CloudLinkItem {
  const rawStatus = String((raw as { status?: string }).status || "active").toLowerCase();
  const trashed = rawStatus !== "active";
  const deletedAt = toEpochMs(raw.deletedAt);
  const explicitPurgeAt = toEpochMs(raw.purgeAt ?? raw.expiresAt);
  const purgeAt = trashed ? explicitPurgeAt ?? (deletedAt === null ? null : deletedAt + TRASH_RETENTION_MS) : null;
  const rawDeletedBy = raw.deletedBy;
  const deletedBy: CloudLinkDeletedBy | null = !trashed
    ? null
    : rawDeletedBy === "user" || rawDeletedBy === "admin" || rawDeletedBy === "system"
      ? rawDeletedBy
      : rawStatus === "deleted"
        ? "legacy"
        : null;

  return {
    ...raw,
    status: trashed ? "trashed" : "active",
    createdAt: toEpochMs(raw.createdAt) ?? now,
    deletedAt: trashed ? deletedAt : null,
    purgeAt,
    deletedType: trashed ? cleanOptionalText(raw.deletedType) : null,
    banReason: trashed ? cleanOptionalText(raw.banReason) : null,
    deletedBy,
  };
}

function toEpochMs(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  // 兼容部分旧服务端把时间存成秒级 Unix 时间戳。
  return n < 10_000_000_000 ? Math.round(n * 1000) : Math.round(n);
}

function cleanOptionalText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || null;
}

export function partitionCloudLinks(items: CloudLinkItem[]): LinkPartition {
  const active: CloudLinkItem[] = [];
  const trash: CloudLinkItem[] = [];
  for (const raw of items) {
    const item = normalizeCloudLinkItem(raw);
    (item.status === "trashed" ? trash : active).push(item);
  }
  active.sort((a, b) => b.createdAt - a.createdAt);
  trash.sort((a, b) => {
    if (a.purgeAt === null && b.purgeAt === null) return b.createdAt - a.createdAt;
    if (a.purgeAt === null) return 1;
    if (b.purgeAt === null) return -1;
    return a.purgeAt - b.purgeAt;
  });
  return { active, trash };
}

/** 直链库检索与排序：匹配文件名、ID、分享地址、删除原因，所有排序都有稳定兜底。 */
export function filterAndSortCloudLinks(
  items: CloudLinkItem[],
  { query = "", provider = "all", sort = "newest" }: CloudLinkQuery = {},
): CloudLinkItem[] {
  const tokens = String(query || "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const filtered = items.filter((item) => {
    if (provider !== "all" && item.provider !== provider) return false;
    if (tokens.length === 0) return true;
    const haystack = [
      item.id,
      item.fileName,
      item.shareUrl,
      item.deletedType || "",
      item.banReason || "",
    ]
      .join("\n")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
  const byNewest = (a: CloudLinkItem, b: CloudLinkItem) => b.createdAt - a.createdAt;
  return [...filtered].sort((a, b) => {
    let primary = 0;
    if (sort === "oldest") primary = a.createdAt - b.createdAt;
    else if (sort === "name") {
      primary = a.fileName.localeCompare(b.fileName, "zh-CN", {
        numeric: true,
        sensitivity: "base",
      });
    } else if (sort === "size") primary = b.fileSize - a.fileSize;
    else if (sort === "access") primary = b.accessCount - a.accessCount;
    return primary || byNewest(a, b);
  });
}

/**
 * 批量操作按输入顺序串行提交，单个失败不阻断其余记录；
 * 调用方据此准确提示部分成功，而不是把整批结果伪装成全部成功或全部失败。
 */
export async function runSequentialLinkBatch(
  ids: readonly string[],
  action: (id: string) => Promise<unknown>,
): Promise<SequentialBatchResult> {
  const result: SequentialBatchResult = { succeeded: [], failed: [] };
  for (const id of ids) {
    try {
      await action(id);
      result.succeeded.push(id);
    } catch (error) {
      result.failed.push({
        id,
        message: error instanceof Error ? error.message : String(error || "操作失败"),
      });
    }
  }
  return result;
}

export function trashCountdown(item: Pick<CloudLinkItem, "purgeAt">, now = Date.now()): TrashCountdown | null {
  if (item.purgeAt === null || item.purgeAt === undefined) return null;
  const remaining = item.purgeAt - now;
  if (remaining <= 0) return { unit: "minutes", count: 0 };
  const day = 24 * 60 * 60 * 1000;
  const hour = 60 * 60 * 1000;
  const minute = 60 * 1000;
  if (remaining >= day) return { unit: "days", count: Math.ceil(remaining / day) };
  if (remaining >= hour) return { unit: "hours", count: Math.ceil(remaining / hour) };
  return { unit: "minutes", count: Math.max(1, Math.ceil(remaining / minute)) };
}

export function isTrashExpired(item: Pick<CloudLinkItem, "purgeAt">, now = Date.now()): boolean {
  return item.purgeAt !== null && item.purgeAt !== undefined && item.purgeAt <= now;
}

export async function listLinks(): Promise<CloudLinkListResult> {
  const data = await request<CloudLinkListResult>("/api/links");
  const now = toEpochMs(data.serverTime) ?? Date.now();
  return {
    items: (data.items || []).map((item) => normalizeCloudLinkItem(item, now)),
    quota: data.quota || { used: 0, limit: 30 },
    retentionDays: data.retentionDays || TRASH_RETENTION_DAYS,
    serverTime: now,
  };
}

export async function resolveLink(input: {
  provider: CloudProvider;
  shareUrl: string;
  pwd?: string;
}): Promise<ResolvedLink> {
  return request<ResolvedLink>("/api/links/resolve", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function deleteLink(id: string): Promise<DeleteLinkResult> {
  const result = await request<DeleteLinkResult | null | undefined>("/api/links/" + encodeURIComponent(id), {
    method: "DELETE",
    body: "{}",
  });
  // 旧服务端可能返回空响应、{ok:true} 或只带 deleted；不能因此把已成功删除误报为失败。
  if (result && result.deleted === false) {
    throw new CloudlinkError("UNKNOWN", i18n.t("cloudDrive.deleteFailed"));
  }
  if (!result) return { deleted: true };
  return {
    ...result,
    deleted: true,
    item: result.item ? normalizeCloudLinkItem(result.item) : undefined,
  };
}

/** 永久清空回收站单条记录；旧服务端若只做软删除、不回 permanent=true，则明确报不支持。 */
export async function purgeLink(id: string): Promise<PurgeLinkResult> {
  const result = await request<PurgeLinkResult>(
    "/api/links/" + encodeURIComponent(id) + "?permanent=1",
    { method: "DELETE", body: "{}" },
  );
  if (!result || result.deleted !== true || result.permanent !== true) {
    throw new CloudlinkError("PURGE_UNSUPPORTED", i18n.t("cloudDrive.purgeUnsupported"));
  }
  return result;
}

function cleanShareText(text: string): string {
  return (text || "").replace(/[\u200b-\u200d\ufeff]/gi, "").trim();
}

function extractShareUrls(raw: string): Array<{ url: string; start: number; end: number }> {
  const out: Array<{ url: string; start: number; end: number }> = [];
  const matcher = /https?:\/\/[^\s"'<>，。；、）】》]+/gi;
  for (const match of raw.matchAll(matcher)) {
    const cleaned = match[0].replace(/[)\]}>，。；、）】》]+$/u, "");
    if (!cleaned) continue;
    out.push({ url: cleaned, start: match.index ?? 0, end: (match.index ?? 0) + cleaned.length });
  }
  return out;
}

function extractPasswordFromRegion(raw: string, url: string, start: number, end: number): string {
  let pwd = "";
  if (url) {
    try {
      const parsed = new URL(url);
      for (const [key, value] of parsed.searchParams.entries()) {
        if (key.toLowerCase() === "pwd" && /^[A-Za-z0-9]{2,12}$/.test(value)) {
          pwd = value;
          break;
        }
      }
    } catch {
      const pwdInUrl = url.match(/[?&]pwd=([A-Za-z0-9]{2,12})/i);
      if (pwdInUrl) pwd = pwdInUrl[1];
    }
  }
  if (!pwd) {
    const region = raw.slice(Math.max(0, start - 32), Math.min(raw.length, end + 80));
    const labeled = region.match(/(?:提取码|提取碼|访问码|訪問碼|密码|密碼|pwd|password)\s*[:：=]?\s*([A-Za-z0-9]{2,12})/i);
    if (labeled) pwd = labeled[1];
  }
  return pwd;
}

/** 从任意粘贴文本里抽出第一条分享链接与提取码（`?pwd=xxxx`、`提取码: xxxx`、`密码：xxxx`）。 */
export function parseShareText(text: string): { url: string; pwd: string } {
  const raw = cleanShareText(text);
  const first = extractShareUrls(raw)[0];
  if (!first) return { url: "", pwd: "" };
  return {
    url: first.url,
    pwd: extractPasswordFromRegion(raw, first.url, first.start, first.end),
  };
}

/** 按域名与路径判断链接属于哪套通道；两套都不像则返回 null。 */
export function detectProvider(url: string): CloudProvider | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  if (/(^|\.)ilanzou\.com$/.test(host) && /^\/s\//.test(path)) return "youxiang";
  if (
    /(^|\.)lanzou[a-z]?\.(com|cn)$/.test(host) ||
    /(^|\.)lanzn\.com$/.test(host) ||
    /(^|\.)lanzov\.com$/.test(host) ||
    /(^|\.)lanzouw\.com$/.test(host)
  ) {
    return "lanzou";
  }
  return null;
}

/**
 * 解析并归一化一次粘贴：从多行/多链接文本中只选第一条蓝奏或蓝奏优享链接，
 * 避免把无关链接或整段聊天内容塞进直链解析框。
 */
export function analyzeShareText(text: string): { url: string; pwd: string; provider: CloudProvider | null } {
  const raw = cleanShareText(text);
  const candidates = extractShareUrls(raw);
  const picked = candidates.find((candidate) => detectProvider(candidate.url) !== null) ?? candidates[0];
  let url = picked?.url || "";
  let pwd = picked ? extractPasswordFromRegion(raw, picked.url, picked.start, picked.end) : "";
  if (url) {
    try {
      const normalized = new URL(url);
      normalized.hash = "";
      url = normalized.toString();
    } catch {
      /* 保留原始可读文本，由上层给出 INVALID_LINK */
    }
  }
  if (!pwd && url) pwd = parseShareText(url).pwd;
  return { url, pwd, provider: url ? detectProvider(url) : null };
}

export function formatSize(bytes: number): string {
  if (!bytes || bytes < 0) return "—";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
}
