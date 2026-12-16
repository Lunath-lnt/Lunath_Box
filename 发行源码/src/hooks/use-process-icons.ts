import { invoke } from "@tauri-apps/api/core";
import { useCallback, useRef, useState } from "react";

/**
 * 进程图标 hook：以 exe 路径为键缓存 data URI。
 * - 批量去重缺失项，一次 IPC 获取所有未缓存图标（后端 get_process_icons 批量提取）
 * - inflight 防重入，避免列表自动刷新时重复触发请求
 */
export function useProcessIcons() {
  const cacheRef = useRef<Record<string, string>>({});
  const inflightRef = useRef(false);
  const [icons, setIcons] = useState<Record<string, string>>({});

  const ensureIcons = useCallback(async (exePaths: string[]) => {
    // 同一批里的重复路径先去掉：同名进程（多开）会传进同一个 exe 路径，
    // 重复请求只会让后端白跑一遍 shell 图标提取。
    // 提取失败的路径也写进缓存（记为空串），否则列表每次刷新都会重新请求同一批失败项。
    const missing = Array.from(new Set(exePaths.filter(p => p && !(p in cacheRef.current))));
    if (missing.length === 0 || inflightRef.current) return;
    inflightRef.current = true;
    try {
      const dataUris = await invoke<string[]>("get_process_icons", { exePaths: missing });
      const next: Record<string, string> = {};
      missing.forEach((p, i) => {
        // 只认真正的 data URI 字符串：演示模式（mock IPC）或后端异常时可能返回
        // 对象/空串，直接塞进 <img src> 会按当前页地址发请求并渲染成破图图标。
        const uri = Array.isArray(dataUris) ? dataUris[i] : "";
        next[p] = typeof uri === "string" && uri.startsWith("data:") ? uri : "";
      });
      cacheRef.current = { ...cacheRef.current, ...next };
      setIcons({ ...cacheRef.current });
    } catch {
      // 单次批量获取失败不影响列表渲染
    } finally {
      inflightRef.current = false;
    }
  }, []);

  return { icons, ensureIcons };
}
