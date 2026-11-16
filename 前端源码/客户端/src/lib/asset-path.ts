/**
 * 静态资源路径按 Vite base 解析。
 *
 * 为什么需要它：桌面端（Tauri）base = "/"，官网演示站 base = "/demo/"。
 * 应用里大量写死根绝对路径（壁纸、平台图标、logo、qq 图标等），在演示站里会变成
 * 站点根下的请求 → 404，表现就是"演示站比客户端丑、没背景"。
 * 统一走这里拼接，两边都对。
 */
export const BASE_URL: string = import.meta.env.BASE_URL || "/";

export function asset(path: string): string {
  if (!path) return path;
  if (/^(https?:|data:|blob:|file:)/i.test(path)) return path;
  const rel = path.startsWith("/") ? path.slice(1) : path;
  return BASE_URL.endsWith("/") ? BASE_URL + rel : BASE_URL + "/" + rel;
}
