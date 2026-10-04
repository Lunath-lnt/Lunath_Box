import { invoke } from "@tauri-apps/api/core";

/**
 * Agnes（国内版 agnes-ai.cn）图像生成的前端封装。
 *
 * 调用链：前端 → Tauri 命令 `agnes_generate_image`（Rust 侧发起请求，规避 WebView 跨域，
 * 并把 url 载荷二次取回成 base64）→ 可直接用于 <img> 的 data URL。
 *
 * 密钥优先级：后端环境变量 `AGNES_API_KEY` > 本机 settings.json 里用户自填的密钥。
 * 密钥不进仓库、不进公开配置，也不写日志。
 */

export const AGNES_MODELS = ["agnes-image-2.5-flash", "agnes-image-2.1-flash"] as const;
export const AGNES_SIZES = ["1K", "2K", "3K", "4K"] as const;
export const AGNES_RATIOS = ["1:1", "3:4", "4:3", "16:9", "9:16", "2:3", "3:2", "21:9"] as const;

export const AGNES_SIZE_LABELS: Record<string, string> = {
  "1K": "1K · 快",
  "2K": "2K · 推荐",
  "3K": "3K · 慢",
  "4K": "4K · 最慢",
};

export const AGNES_RATIO_LABELS: Record<string, string> = {
  "1:1": "1:1 方形",
  "3:4": "3:4 竖",
  "4:3": "4:3 横",
  "16:9": "16:9 横屏",
  "9:16": "9:16 手机",
  "2:3": "2:3 海报",
  "3:2": "3:2 照片",
  "21:9": "21:9 超宽",
};

export interface GeneratedImage {
  image_base64: string;
  mime: string;
  width: number;
  height: number;
  source: string;
  model: string;
  size: string;
  ratio: string;
  elapsed_ms: number;
}

export function toDataUrl(img: GeneratedImage): string {
  return `data:${img.mime};base64,${img.image_base64}`;
}

/** 把后端 `CODE|说明` 的错误串翻成能直接给用户看的一句话 */
export function parseAgnesError(raw: string): string {
  const code = raw.split("|")[0] ?? "";
  const message = raw.includes("|") ? raw.split("|").slice(1).join("|") : raw;
  switch (code) {
    case "NO_API_KEY":
    case "INVALID_KEY":
      return message || "没有可用的 Agnes 密钥：在页面里填一次（只存本机），或设置环境变量 AGNES_API_KEY";
    case "NO_QUOTA":
      return message || "账号额度或权限不足，去 Agnes 控制台确认余额与套餐";
    case "MODEL_UNAVAILABLE":
      return message || "该模型当前没有可用渠道，换一个模型或稍后再试";
    case "RATE_LIMITED":
      return message || "请求过于频繁，等十几秒再试";
    case "PROMPT_TOO_LONG":
    case "INVALID_PROMPT":
    case "INVALID_MODEL":
    case "INVALID_SIZE":
    case "INVALID_RATIO":
      return message;
    case "NETWORK_ERROR":
    case "DOWNLOAD_ERROR":
      return `${message || "网络请求失败"}（生图与取图都要直连 agnes-ai.cn，代理或防火墙拦一下就会失败）`;
    case "TIMEOUT":
      return message || "等待超时；2K 以上档位更慢，可以先用 1K 试效果";
    case "EMPTY_RESPONSE":
    case "EMPTY_PAYLOAD":
    case "BAD_RESPONSE":
    case "NOT_IMAGE":
    case "BAD_BASE64":
      return message || "接口没有返回可用图片，稍后重试";
    default:
      return message || `生成失败（${code}）`;
  }
}

export async function generateImage(
  prompt: string,
  options?: { model?: string; size?: string; ratio?: string; apiKey?: string | null }
): Promise<GeneratedImage> {
  try {
    return await invoke<GeneratedImage>("agnes_generate_image", {
      prompt,
      model: options?.model ?? null,
      size: options?.size ?? null,
      ratio: options?.ratio ?? null,
      apiKey: options?.apiKey ?? null,
    });
  } catch (e) {
    const raw = typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
    throw new Error(parseAgnesError(raw));
  }
}

/** 拉账号实际可用的图像模型；拿不到就回退内置清单，不让页面空掉 */
export async function listModels(apiKey?: string | null): Promise<string[]> {
  try {
    const list = await invoke<string[]>("agnes_list_models", { apiKey: apiKey ?? null });
    return list && list.length ? list : [...AGNES_MODELS];
  } catch {
    return [...AGNES_MODELS];
  }
}
