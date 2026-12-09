/** 是否运行在 Tauri 窗口里（浏览器预览时为 false） */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function demoMode(): boolean {
  return !isTauri();
}

/** 从地址栏取查询参数（预览模式下用 ?step= 定位页面） */
export function queryParam(name: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}
