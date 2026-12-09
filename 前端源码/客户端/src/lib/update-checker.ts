"use client";

import { boxUrl, fetchBox } from "@/lib/site";
import { IS_DEMO_BUILD } from "@/lib/build-flags";
import { invoke } from "@tauri-apps/api/core";

// Lunath Box 更新检查 —— 指向自托管 box.lunath.cn 的 release API。
// （原 GitCode 仓库 Lunath/lunathbox 已弃用，不再依赖第三方代码托管；
//   换服务器时只需改 DNS，本文件无需改动。）

export interface ReleaseInfo {
  tag_name: string;
  name: string;
  body: string;
  assets: Array<{
    name: string;
    browser_download_url: string;
    size: number;
    /** 由发布 API 与安装包一并发布；存在时后端必须验证，不能只信 Content-Length。 */
    sha256?: string;
  }>;
  published_at: string;
  html_url: string;
}

// 自托管服务: 列表接口不返回 html_url, 统一指向官网
function releaseHtmlUrl(tagName: string): string {
  return boxUrl(`/releases/tag/${encodeURIComponent(tagName)}`);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** 只接受能安全交给更新下载器的发行数据；原始对象中的扩展展示字段仍保留。 */
function parseRelease(value: unknown): ReleaseInfo {
  const invalid = () => new Error("更新接口返回了无效发行数据");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const data = value as Record<string, unknown>;
  if (!["tag_name", "name", "body", "published_at"].every((key) => typeof data[key] === "string")) {
    throw invalid();
  }
  if (!isNonEmptyString(data.tag_name) || !Array.isArray(data.assets)) throw invalid();

  const assets = data.assets.map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
    const asset = value as Record<string, unknown>;
    if (
      !isNonEmptyString(asset.name) ||
      !Number.isSafeInteger(asset.size) ||
      (asset.size as number) < 0 ||
      !isNonEmptyString(asset.browser_download_url) ||
      /[\\/]/.test(asset.name) ||
      asset.name === "." ||
      asset.name === ".."
    ) {
      throw invalid();
    }
    try {
      const url = new URL(asset.browser_download_url);
      if (url.protocol !== "https:" || url.username || url.password) throw invalid();
    } catch {
      throw invalid();
    }
    if (asset.sha256 !== undefined &&
      (typeof asset.sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(asset.sha256))) {
      throw invalid();
    }
    return {
      name: asset.name,
      browser_download_url: asset.browser_download_url,
      size: asset.size as number,
      ...(typeof asset.sha256 === "string" ? { sha256: asset.sha256.toLowerCase() } : {}),
    };
  });

  return {
    tag_name: data.tag_name,
    name: data.name as string,
    body: data.body as string,
    assets,
    published_at: data.published_at as string,
    html_url: releaseHtmlUrl(data.tag_name),
  };
}

async function fetchUpdateJson(path: string): Promise<unknown> {
  if (!IS_DEMO_BUILD && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    let text: string;
    try {
      text = await invoke<string>("fetch_update_api", { path });
    } catch (error) {
      console.error("[update] 原生更新请求失败：", error);
      throw new Error("无法连接更新服务器，请检查网络后重试");
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      console.error("[update] 更新接口 JSON 解析失败：", error);
      throw new Error("更新接口返回了无法读取的数据");
    }
  }
  const response = await fetchBox("update", path);
  return response ? response.json() : undefined;
}

export async function fetchLatestRelease(): Promise<ReleaseInfo | null> {
  const data = await fetchUpdateJson("/api/releases/latest");
  return data === undefined ? null : parseRelease(data);
}

export async function fetchAllReleases(): Promise<ReleaseInfo[]> {
  const data = await fetchUpdateJson("/api/releases");
  if (data === undefined) return [];
  if (!Array.isArray(data)) throw new Error("更新接口返回了无效发行列表");
  return data.map(parseRelease);
}

export async function fetchReleaseByTag(tag: string): Promise<ReleaseInfo | null> {
  const data = await fetchUpdateJson(`/api/releases/tags/${encodeURIComponent(tag)}`);
  return data === undefined ? null : parseRelease(data);
}

// 取每段开头的数字：14-beta → 14、14rc1 → 14、"" → 0。
// 直接用 Number() 会把 "-beta" 变成 NaN，使全部比较恒为 false，
// 带预发布后缀的 tag 永远判不出更新。
function numericSegments(version: string): number[] {
  return version
    .replace(/^v/i, "")
    .split(".")
    .map((seg) => {
      const m = /^\d+/.exec(seg.trim());
      return m ? Number(m[0]) : 0;
    });
}

export function compareVersions(current: string, latest: string): boolean {
  const currentParts = numericSegments(current);
  const latestParts = numericSegments(latest);

  for (let i = 0; i < Math.max(currentParts.length, latestParts.length); i++) {
    const currentPart = currentParts[i] || 0;
    const latestPart = latestParts[i] || 0;

    if (latestPart > currentPart) return true;
    if (latestPart < currentPart) return false;
  }
  return false;
}
