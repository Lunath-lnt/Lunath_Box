export type RecCat =
  | "network"
  | "audio"
  | "capture"
  | "file"
  | "sys"
  | "security"
  | "input"
  | "game"
  | "monitor"
  | "look"
  | "doc"
  | "other";

export const REC_CATS: RecCat[] = [
  "network",
  "game",
  "capture",
  "file",
  "sys",
  "input",
  "monitor",
  "audio",
  "security",
  "look",
  "doc",
  "other",
];

export const REC_PAGE = 24;

/// 管理端下发的 cat 认不出来时归到「其他」，避免多出一张没人能筛的标签
export function recCatOf(cat?: string): RecCat {
  const key = (cat || "").trim().toLowerCase();
  return (REC_CATS as string[]).includes(key) ? (key as RecCat) : "other";
}

/// 没配图标的条目用名称首字打底：空格子看起来像加载失败，首字看起来像设计
export function recMonogram(name: string): string {
  const ch = (name || "").trim().charAt(0);
  if (!ch) return "?";
  return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch;
}

/// 图标栏可以填内置图标名，也可以直接填图片 URL
export function recIconSrc(icon: string | undefined, lookup: (id: string) => string | null): string | null {
  const raw = (icon || "").trim();
  if (!raw) return null;
  return lookup(raw) || (/^https?:\/\//i.test(raw) ? raw : null);
}
