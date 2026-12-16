"use client";

/**
 * 浏览器扩展：连接状态 + 云端扩展包信息。
 *
 * 数据源只有一个：云端的 /config/extension.json（服务器还没放这个文件时，
 * 用内置占位包兜底，界面提示"暂时取不到最新版本"而不是报错）。
 *
 * 界面只出现中文短语，绝不把原始异常 / URL / DNS 报错丢给用户；
 * 原始错误一律进 console.debug。
 */

import { fetchBox } from "@/lib/site";
import i18n from "@/lib/i18n";

/** 桥接端口：与 Rust 端 bridge_server::BRIDGE_PORT 保持一致（默认 5212） */
export const BRIDGE_PORT = 5212;

/** 浏览器扩展的商店页面（v13.2.1 起扩展走 Edge 商店分发，不再随包安装本地 CRX） */
export const STORE_EXTENSION_URL =
  "https://microsoftedge.microsoft.com/addons/detail/cbmdmclfflfoljmgbplpgmlplhhppmon";

/** 商店版扩展 ID（与 Rust extension_policy::EXTENSION_ID 一致） */
export const STORE_EXTENSION_ID = "cbmdmclfflfoljmgbplpgmlplhhppmon";

/** 桥接探测超时（毫秒）：本地回环很快，超时说明桌面端没在监听 */
const PROBE_TIMEOUT_MS = 2500;

/** 云端扩展配置路径 */
const EXTENSION_CONFIG_PATH = "/config/extension.json";

/** 桌面端没放配置时的兜底包地址（同一台自建服务器） */
export const EXTENSION_FALLBACK_URL =
  "https://box.lunath.cn/downloads/Lunath_Download_Expand-1.2.2.zip";

/** 云端扩展包信息，字段与服务器 /config/extension.json 一致 */
export interface ExtensionPackage {
  version: string;
  url: string;
  sha256: string;
  size: number;
  updated_at: string;
  notes?: string;
}

/** 桥接探测结果 */
export interface BridgeProbe {
  /** 是否已连接 */
  ok: boolean;
  /** 连接状态：connected / app_not_running / port_mismatch / unreachable */
  state: BridgeState;
  /** 桌面端版本（连上时才有） */
  appVersion: string;
  /** 桥接端口 */
  port: number;
}

/**
 * 连接状态三态（外加一个"还没探测"）：
 * - connected：已连接
 * - app_not_running：桌面端未运行（本地端口没人监听）
 * - port_mismatch：端口不对（连上了，但端口和扩展设置里的不是同一个）
 */
export type BridgeState =
  | "connected"
  | "app_not_running"
  | "port_mismatch"
  | "unknown";

/** 本机扩展安装情况 */
export interface ExtensionInstall {
  installed: boolean;
  version: string;
  path: string;
  source: string;
}

/** 桥接 /extension 端点返回的扩展整体信息 */
export interface ExtensionBridgeInfo {
  running: boolean;
  port: number;
  app_version: string;
  /** 云端扩展配置是否真的取到了（false = 服务器还没放 extension.json） */
  available: boolean;
  package: ExtensionPackage | null;
  installed: ExtensionInstall;
  ping_age_ms: number;
  ping_port: number;
}

function debugRaw(context: string, raw: unknown) {
  if (raw === undefined || raw === null || raw === "") return;
  console.debug("[extension]", context, raw);
}

/** 取版本号里的数字段：1.1.0 → [1,1,0]；非数字段按 0 算 */
function versionSegments(version: string): number[] {
  return String(version || "")
    .trim()
    .replace(/^v/i, "")
    .split(".")
    .map((seg) => {
      const m = /^\d+/.exec(seg.trim());
      return m ? Number(m[0]) : 0;
    });
}

/**
 * 比较两个版本：latest 是否比 current 新。
 * 相同版本返回 false（已是最新，不提示更新）。
 */
export function isNewerVersion(current: string, latest: string): boolean {
  const a = versionSegments(current);
  const b = versionSegments(latest);
  if (b.length === 0 || b.every((n) => n === 0)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const cur = a[i] || 0;
    const lat = b[i] || 0;
    if (lat > cur) return true;
    if (lat < cur) return false;
  }
  return false;
}

/** 比较版本大小：a 比 b 新返回正数，旧返回负数，相同返回 0（只用于"挑最大版本"） */
export function compareVersions(a: string, b: string): number {
  const x = versionSegments(a);
  const y = versionSegments(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const left = x[i] || 0;
    const right = y[i] || 0;
    if (left !== right) return left > right ? 1 : -1;
  }
  return 0;
}

/** 浏览器策略里的一行安装状态（字段与 Rust extension_policy::BrowserInstallState 一致） */
export interface PolicyBrowserInstall {
  browser: string;
  profile: string;
  installed: boolean;
  enabled: boolean;
  version: string;
}

/** 权威安装基准 */
export interface AuthoritativeInstall {
  installed: boolean;
  enabled: boolean;
  version: string;
  browser: string;
}

/**
 * 从浏览器策略状态里挑权威安装基准：
 * 先取「已启用且版本最大」的一行，没有启用的再取「所有命中里版本最大」的一行。
 * 浏览器的 Secure Preferences 里 manifest.version 才是权威版本；
 * 绝不能取"第一个命中"——多 Profile / 多浏览器时第一个命中的往往是旧残留。
 */
export function pickAuthoritativeInstall(
  rows: PolicyBrowserInstall[] | undefined,
): AuthoritativeInstall {
  const hits = (rows || []).filter((row) => row && row.installed);
  if (hits.length === 0) {
    return { installed: false, enabled: false, version: "", browser: "" };
  }
  const maxOf = (list: PolicyBrowserInstall[]) =>
    list.reduce(
      (best, cur) => (compareVersions(cur.version, best.version) > 0 ? cur : best),
      list[0],
    );
  const enabledHits = hits.filter((row) => row.enabled);
  const pick = enabledHits.length > 0 ? maxOf(enabledHits) : maxOf(hits);
  return {
    installed: true,
    enabled: pick.enabled,
    version: pick.version || "",
    browser: pick.browser || "",
  };
}

/**
 * 探测桌面端桥接服务。
 *
 * 三种中文状态：
 * - 已连接
 * - 桌面端未运行
 * - 端口不对（扩展设置里的端口和桌面端对不上）
 */
export async function probeBridge(port: number = BRIDGE_PORT): Promise<BridgeProbe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/status`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) {
      // 服务在监听但没给正常状态：算桌面端异常在跑，用户按"未运行"处理即可
      debugRaw("probeBridge http", res.status);
      return { ok: false, state: "app_not_running", appVersion: "", port };
    }
    const data = (await res.json()) as { running?: boolean; port?: number };
    const realPort = data.port || port;

    // 服务活着但报告"未运行"：桌面端开了但加速器没起来
    if (!data.running) {
      return { ok: false, state: "app_not_running", appVersion: "", port: realPort };
    }

    let appVersion = "";
    try {
      const v = await fetch(`http://127.0.0.1:${realPort}/version`, { method: "GET" });
      if (v.ok) {
        const vd = (await v.json()) as { app_version?: string };
        appVersion = vd?.app_version ? String(vd.app_version) : "";
      }
    } catch (e) {
      // 版本接口不可用不影响主流程
      debugRaw("probeBridge /version", e);
    }

    // 端口对不上：桌面端在别的端口上
    if (realPort !== port) {
      return { ok: false, state: "port_mismatch", appVersion, port: realPort };
    }

    return { ok: true, state: "connected", appVersion, port: realPort };
  } catch (e) {
    debugRaw("probeBridge", e);
    // 连不上本地端口（超时或连接被拒）= 桌面端没在运行
    return { ok: false, state: "app_not_running", appVersion: "", port };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 拉云端扩展包信息。
 *
 * 服务器还没放 /config/extension.json 时返回 null —— 调用方显示友好提示，
 * 不抛错、不显示原始错误。
 */
export async function fetchExtensionPackage(): Promise<ExtensionPackage | null> {
  try {
    const response = await fetchBox("extension", EXTENSION_CONFIG_PATH);
    if (!response) return null;
    const data = (await response.json()) as Partial<ExtensionPackage>;
    const version = String(data?.version || "").trim();
    if (!version) return null;
    return {
      version,
      url: String(data?.url || "").trim() || EXTENSION_FALLBACK_URL,
      sha256: String(data?.sha256 || "").trim(),
      size: Number(data?.size) || 0,
      updated_at: String(data?.updated_at || "").trim(),
      notes: String(data?.notes || "").trim(),
    };
  } catch (e) {
    debugRaw("fetchExtensionPackage", e);
    return null;
  }
}

/**
 * 拉桥接的 /extension 端点：云端信息 + 本机安装情况 + 连接状态一次拿全。
 * 桥接连不上时返回 null（界面提示"桌面端未运行"）。
 */
export async function fetchBridgeExtensionInfo(
  port: number = BRIDGE_PORT,
): Promise<ExtensionBridgeInfo | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/extension`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as ExtensionBridgeInfo;
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    debugRaw("fetchBridgeExtensionInfo", e);
    return null;
  }
}

/**
 * 让桌面端把最新扩展包下载到系统下载目录。
 * 走普通单连接下载（不是多线程加速引擎），返回落盘路径。
 */
export async function downloadExtensionPackage(
  port: number = BRIDGE_PORT,
): Promise<{
  ok: boolean;
  path: string;
  /** 桌面端按云端 sha256 校验的结果；服务器没给 sha256 时恒为 false */
  verified: boolean;
  /** 实际算出的 sha256（小写十六进制） */
  sha256: string;
  /** 服务器声明的 sha256（服务器没给时为空） */
  expectedSha256: string;
  error: string;
}> {
  try {
    const controller = new AbortController();
    // 扩展包不大，但服务器慢的时候要给足时间
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/extension/download`, {
        method: "POST",
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, path: "", verified: false, sha256: "", expectedSha256: "", error: i18n.t("settings.extensionSettings.desktopNoResponse") };
      }
      const data = (await res.json()) as {
        success?: boolean;
        path?: string;
        verified?: boolean;
        sha256?: string;
        expected_sha256?: string;
        error?: string;
      };
      if (!data?.success) {
        return {
          ok: false,
          path: "",
          verified: false,
          sha256: "",
          expectedSha256: "",
          error: data?.error || i18n.t("settings.extensionSettings.packDownloadFailed"),
        };
      }
      // 把 verified 一并带回：一键安装必须自己判校验结果，只看 success 会把
      // "下载成功但 sha256 不匹配"当成安装成功
      return {
        ok: true,
        path: data.path || "",
        verified: Boolean(data.verified),
        sha256: String(data.sha256 || ""),
        expectedSha256: String(data.expected_sha256 || ""),
        error: "",
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    debugRaw("downloadExtensionPackage", e);
    return { ok: false, path: "", verified: false, sha256: "", expectedSha256: "", error: i18n.t("settings.extensionSettings.packDownloadFailed") };
  }
}

/**
 * 让桌面端在资源管理器里打开扩展包所在的文件夹。
 */
export async function revealExtensionPackage(
  path: string,
  port: number = BRIDGE_PORT,
): Promise<{ ok: boolean; error: string }> {
  try {
    const res = await fetch(
      `http://127.0.0.1:${port}/extension/reveal?path=${encodeURIComponent(path)}`,
      { method: "GET" },
    );
    if (!res.ok) return { ok: false, error: i18n.t("settings.extensionSettings.openFolderFailed") };
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (!data?.ok) {
      return { ok: false, error: data?.error || i18n.t("settings.extensionSettings.openFolderFailed") };
    }
    return { ok: true, error: "" };
  } catch (e) {
    debugRaw("revealExtensionPackage", e);
    return { ok: false, error: i18n.t("settings.extensionSettings.openFolderFailed") };
  }
}

/** 字节数转可读大小 */
export function formatBytes(size: number): string {
  if (!size || size <= 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
