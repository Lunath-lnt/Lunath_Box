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

export interface QuotaInfo {
  used: number;
  limit: number;
}

export interface CloudLinkItem {
  id: string;
  provider: CloudProvider;
  fileName: string;
  fileSize: number;
  shareUrl: string;
  createdAt: number;
  accessCount: number;
  /** active = 可用；deleted = 已被关闭（违规/自助删除），仍保留在账户列表里并显示标签 */
  status?: "active" | "deleted";
  /** 关闭类型（2–4 字标签，如「违规封禁」）；未关闭为 null */
  deletedType?: string | null;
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

/** demo 构建没有后端：用内存假数据把界面填满，便于官网在线体验。 */
const demo = {
  session: null as CloudSession | null,
  links: [] as CloudLinkItem[],
};

const DEMO_SEED: CloudLinkItem[] = [
  {
    id: "demo-1",
    provider: "lanzou",
    fileName: "Lunath_Box_13.3.0.exe",
    fileSize: 190842880,
    shareUrl: "https://wws.lanzoui.com/tp/iDUSepvqibg",
    createdAt: Date.now() - 36e5,
    accessCount: 12,
  },
  {
    id: "demo-2",
    provider: "youxiang",
    fileName: "驱动备份_2026-12.zip",
    fileSize: 483183820,
    shareUrl: "https://www.ilanzou.com/s/03hHnel",
    createdAt: Date.now() - 864e5,
    accessCount: 3,
  },
  {
    // 演示「违规链接保留在账户列表」：软删除项带 2–4 字标签，灰色不可复制
    id: "demo-3",
    provider: "lanzou",
    fileName: "素材包_已下架.zip",
    fileSize: 24 * 1024 * 1024,
    shareUrl: "https://wws.lanzoui.com/tp/demoDeleted",
    createdAt: Date.now() - 1728e5,
    accessCount: 41,
    status: "deleted",
    deletedType: "违规封禁",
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
  let res: Response;
  try {
    res = await fetch(CLOUDLINK_BASE + path, {
      credentials: "include",
      headers: { ...(init?.body != null ? { "Content-Type": "application/json" } : {}), ...(init?.headers || {}) },
      ...init,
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
  if (IS_DEMO_BUILD && demo.links.length === 0 && path.startsWith("/api/links") && method === "GET") {
    demo.links = DEMO_SEED.map((x) => ({ ...x }));
  }
  if (path === "/api/auth/me") {
    if (!demo.session) throw new CloudlinkError("UNAUTHENTICATED", i18n.t("cloudLink.needLogin"));
    return { ...demo.session } as unknown as T;
  }
  if (path === "/api/auth/login" || path === "/api/auth/register") {
    const username = String(body.username || "demo");
    demo.session = { username, quota: { used: demo.links.length, limit: 30 } };
    return { ...demo.session } as unknown as T;
  }
  if (path === "/api/auth/logout") {
    demo.session = null;
    return {} as T;
  }
  if (path === "/api/links" && method === "GET") {
    if (!demo.session) throw new CloudlinkError("UNAUTHENTICATED", i18n.t("cloudLink.needLogin"));
    const active = demo.links.filter((x) => (x.status || "active") !== "deleted").length;
    return {
      items: demo.links,
      quota: { used: active, limit: 30 },
    } as unknown as T;
  }
  if (path === "/api/links/resolve") {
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
      deletedType: null,
    };
    demo.links = [item, ...demo.links];
    return {
      ...item,
      directUrl: "https://dl.box.lunath.cn/d/" + item.id,
    } as unknown as T;
  }
  if (path.startsWith("/api/links/") && method === "DELETE") {
    const id = path.split("/").pop()!;
    // 软删除：保留记录，列表里仍能看到并显示关闭类型
    demo.links = demo.links.map((x) =>
      x.id === id ? { ...x, status: "deleted" as const, deletedType: "用户申请" } : x,
    );
    return { deleted: true } as unknown as T;
  }
  throw new CloudlinkError("UNKNOWN", i18n.t("cloudLink.demoNotSupported"));
}

export function isDemoCloudDrive() {
  return IS_DEMO_BUILD;
}

export async function me(): Promise<CloudSession> {
  return request<CloudSession>("/api/auth/me");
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

export async function listLinks(): Promise<{ items: CloudLinkItem[]; quota: QuotaInfo }> {
  return request<{ items: CloudLinkItem[]; quota: QuotaInfo }>("/api/links");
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

export async function deleteLink(id: string): Promise<void> {
  await request<unknown>("/api/links/" + encodeURIComponent(id), { method: "DELETE", body: "{}" });
}

/** 从任意粘贴文本里抽出分享链接与提取码（`?pwd=xxxx`、`提取码: xxxx`、`密码：xxxx`）。 */
export function parseShareText(text: string): { url: string; pwd: string } {
  const raw = (text || "").trim();
  const urlMatch = raw.match(/https?:\/\/[^\s"'<>）)，,]+/i);
  const url = urlMatch ? urlMatch[0].replace(/[。，、；]+$/, "") : "";
  let pwd = "";
  const pwdInUrl = url.match(/[?&]pwd=([A-Za-z0-9]{2,12})/i);
  if (pwdInUrl) pwd = pwdInUrl[1];
  if (!pwd) {
    const labeled = raw.match(/(?:提取码|提取碼|密码|密碼|pwd|password)\s*[:：=]?\s*([A-Za-z0-9]{2,12})/i);
    if (labeled) pwd = labeled[1];
  }
  return { url, pwd };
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
  if (/(^|\.)lanzou[a-z]?\.(com|cn)$/.test(host) || /(^|\.)lanzn\.com$/.test(host) || /(^|\.)lanzov\.com$/.test(host)) {
    return "lanzou";
  }
  return null;
}

export function formatSize(bytes: number): string {
  if (!bytes || bytes < 0) return "—";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
}
