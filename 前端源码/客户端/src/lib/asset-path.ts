/**
 * 静态资源路径按 Vite base 解析。
 *
 * 为什么需要它：桌面端（Tauri）base = "/"，官网演示站 base = "/demo/"。
 * 应用里大量写死根绝对路径（壁纸、平台图标、logo、qq 图标等），在演示站里会变成
 * 站点根下的请求 → 404，表现就是"演示站比客户端丑、没背景"。
 * 统一走这里拼接，两边都对。
 */
export const BASE_URL: string = import.meta.env.BASE_URL || "/";

/** 压掉重复斜杠（`//` 会被浏览器/静态服务器当成另一个地址 → 404），但不动 `scheme://` 里的双斜杠 */
function collapseSlashes(value: string): string {
  const scheme = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.exec(value)?.[0] ?? "";
  return scheme + value.slice(scheme.length).replace(/\/{2,}/g, "/");
}

export function asset(path: string): string {
  if (!path) return path;
  if (/^(https?:|data:|blob:|file:)/i.test(path)) return path;
  // 协议相对地址（//host/path，恰好两个斜杠且后跟非斜杠）本身就是完整的 URL 引用：
  // 拼 base 会拼出 "/demo//host/path"（双斜杠 → 404），必须原样直通。
  // 三个及以上斜杠（///a.png）不是合法协议相对地址，按普通路径压平处理。
  if (/^\/\/[^/]/.test(path)) return path;
  // 路径侧去掉全部前导斜杠（不止一个），base 侧收掉尾斜杠，交界处固定补一个斜杠，
  // 两侧再各自压平内部重复斜杠（如 base="/demo//"、path="/wall//a.png"）。
  const rel = collapseSlashes(path).replace(/^\/+/, "");
  const base = collapseSlashes(BASE_URL).replace(/\/+$/, "");
  return base + "/" + rel;
}
