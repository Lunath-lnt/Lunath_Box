"use client";

// 提示词库：随包发一份离线兜底，进页面再拉管理端下发的 /config/ai_prompts.json。
// 管理端可以只增补条目、也可以整库换掉，所以拉回来的结构必须自己校验一遍 ——
// 结构不对就继续用内置那份，不能让一个写坏的配置文件把整个页面打空。

import bundled from "@/assets/ai-prompts.json";
import { fetchBox } from "@/lib/site";

const CACHE_TTL = 5 * 60 * 1000;

export interface PromptItem {
  id: string;
  name: string;
  prompt: string;
  size: string;
  ratio: string;
  tags?: string[];
}

export interface PromptCategory {
  id: string;
  name: string;
  desc: string;
  pitfalls?: string | string[];
  items: PromptItem[];
}

export interface PromptPolicy {
  enabled?: boolean;
  defaultSize?: string;
  defaultRatio?: string;
  defaultModel?: string;
  defaultPromptId?: string;
  maxPerDay?: number;
  note?: string;
}

export interface PromptLibrary {
  version: string;
  updated?: string;
  negativeDefaults: Record<string, string>;
  categories: PromptCategory[];
  policy?: PromptPolicy;
}

export interface LibraryState {
  lib: PromptLibrary;
  policy: PromptPolicy;
  /** 是否用上了管理端下发的库（false = 内置兜底） */
  online: boolean;
}

function hasShape(o: unknown): o is PromptLibrary {
  if (!o || typeof o !== "object") return false;
  const j = o as PromptLibrary;
  if (!Array.isArray(j.categories) || !j.categories.length) return false;
  if (!j.negativeDefaults || typeof j.negativeDefaults !== "object") return false;
  return j.categories.every(
    (c) => c && typeof c.id === "string" && Array.isArray(c.items) && c.items.every((it) => it && it.id && it.prompt)
  );
}

export function bundledState(): LibraryState {
  const lib = bundled as unknown as PromptLibrary;
  return { lib, policy: lib.policy || {}, online: false };
}

let cache: { at: number; data: LibraryState } | null = null;
let pending: Promise<LibraryState> | null = null;

/** 拉取管理端提示词库；5 分钟内存缓存，失败/结构不合一时回退内置库 */
export async function loadPromptLibrary(force = false): Promise<LibraryState> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL) return cache.data;
  if (pending) return pending;
  pending = (async () => {
    const fallback = bundledState();
    try {
      // nginx 对 /config 给了 30 天长缓存，按 10 分钟粒度加版本串，既躲开旧文件又不打爆后端
      const bucket = Math.floor(Date.now() / CACHE_TTL);
      const response = await fetchBox("ai_prompts", `/config/ai_prompts.json?v=${bucket}`, { cache: "no-store" });
      if (!response) return cache?.data ?? fallback;
      const data = await response.json();
      if (!hasShape(data)) return cache?.data ?? fallback;
      const next: LibraryState = { lib: data, policy: data.policy || {}, online: true };
      cache = { at: Date.now(), data: next };
      return next;
    } catch {
      return cache?.data ?? fallback;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

/** 本机当日生成次数（管理端 maxPerDay 的落地口径：按机器、按自然日计） */
export function callsToday(): number {
  const key = `agnes_calls_${new Date().toISOString().slice(0, 10)}`;
  return parseInt(localStorage.getItem(key) || "0", 10) || 0;
}

export function addCallToday(): number {
  const key = `agnes_calls_${new Date().toISOString().slice(0, 10)}`;
  const n = callsToday() + 1;
  localStorage.setItem(key, String(n));
  return n;
}
