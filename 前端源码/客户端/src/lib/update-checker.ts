"use client";

import { boxUrl, fetchBox } from "@/lib/site";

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
  }>;
  published_at: string;
  html_url: string;
}

// 自托管服务: 列表接口不返回 html_url, 统一指向官网
function releaseHtmlUrl(tagName: string): string {
  return boxUrl(`/releases/tag/${encodeURIComponent(tagName)}`);
}

export async function fetchLatestRelease(): Promise<ReleaseInfo | null> {
  try {
    const response = await fetchBox("update", "/api/releases/latest");
    if (!response) return null;
    const data = await response.json();
    if (!data) return null;
    return { ...data, html_url: releaseHtmlUrl(data.tag_name) };
  } catch {
    return null;
  }
}

export async function fetchAllReleases(): Promise<ReleaseInfo[]> {
  try {
    const response = await fetchBox("update", "/api/releases");
    if (!response) return [];
    const data = await response.json();
    if (!Array.isArray(data)) return [];
    return data.map((r: ReleaseInfo) => ({
      ...r,
      html_url: releaseHtmlUrl(r.tag_name),
    }));
  } catch {
    return [];
  }
}

export async function fetchReleaseByTag(tag: string): Promise<ReleaseInfo | null> {
  try {
    const response = await fetchBox(
      "update",
      `/api/releases/tags/${encodeURIComponent(tag)}`
    );
    if (!response) return null;
    const data = await response.json();
    return { ...data, html_url: releaseHtmlUrl(data.tag_name) };
  } catch {
    return null;
  }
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
