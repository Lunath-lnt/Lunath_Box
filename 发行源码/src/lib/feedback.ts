import { APP_VERSION } from "@/lib/app-version";
import { requestBoxOnce } from "@/lib/site";

/** 与服务端 POST /api/feedback 的类型字段保持一致（服务端按 UTF-16 length 截断）。 */
export const FEEDBACK_TYPES = ["问题", "崩溃", "建议", "界面", "其他"] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

export const FEEDBACK_LIMITS = {
  type: 20,
  title: 80,
  contentMin: 5,
  content: 2000,
  contact: 120,
  version: 40,
} as const;

export interface FeedbackDraft {
  type: string;
  title: string;
  content: string;
  contact: string;
}

export interface FeedbackPayload {
  type: string;
  title: string;
  content: string;
  contact: string;
  version: string;
}

export type FeedbackField = "type" | "title" | "content" | "contact";

export type FeedbackFieldError =
  | "typeTooLong"
  | "titleRequired"
  | "titleTooLong"
  | "contentRequired"
  | "contentTooShort"
  | "contentTooLong"
  | "contactTooLong";

export type FeedbackFieldErrors = Partial<Record<FeedbackField, FeedbackFieldError>>;

export type FeedbackFailureCode =
  | "validation"
  | "rate_limited"
  | "storage_full"
  | "network"
  | "timeout"
  | "server";

export type FeedbackSubmitResult =
  | { ok: true; id: number }
  | { ok: false; code: FeedbackFailureCode; errors?: FeedbackFieldErrors };

export type FeedbackRequester = (
  path: string,
  init?: RequestInit,
  timeoutMs?: number,
) => Promise<Response>;

export interface SubmitFeedbackOptions {
  version?: string;
  requester?: FeedbackRequester;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 12_000;

export function createEmptyFeedbackDraft(): FeedbackDraft {
  return { type: FEEDBACK_TYPES[0], title: "", content: "", contact: "" };
}

/** 统一去掉首尾空白；空类型回落为服务端默认值“其他”。 */
export function normalizeFeedbackDraft(draft: FeedbackDraft): FeedbackDraft {
  return {
    type: draft.type.trim() || "其他",
    title: draft.title.trim(),
    content: draft.content.trim(),
    contact: draft.contact.trim(),
  };
}

/**
 * 客户端字段校验。
 * 规则与 feedback/index.html、server.cjs 对齐：标题必填且最多 80 字符，
 * 描述必填、至少 5 字符且最多 2000 字符，联系方式可选且最多 120 字符。
 */
export function validateFeedbackDraft(draft: FeedbackDraft): FeedbackFieldErrors {
  const normalized = normalizeFeedbackDraft(draft);
  const errors: FeedbackFieldErrors = {};

  if (normalized.type.length > FEEDBACK_LIMITS.type) {
    errors.type = "typeTooLong";
  }
  if (!normalized.title) {
    errors.title = "titleRequired";
  } else if (normalized.title.length > FEEDBACK_LIMITS.title) {
    errors.title = "titleTooLong";
  }
  if (!normalized.content) {
    errors.content = "contentRequired";
  } else if (normalized.content.length < FEEDBACK_LIMITS.contentMin) {
    errors.content = "contentTooShort";
  } else if (normalized.content.length > FEEDBACK_LIMITS.content) {
    errors.content = "contentTooLong";
  }
  if (normalized.contact.length > FEEDBACK_LIMITS.contact) {
    errors.contact = "contactTooLong";
  }

  return errors;
}

/** 自动附带应用版本号，调用方不需要也不应该让用户手填。 */
export function buildFeedbackPayload(
  draft: FeedbackDraft,
  version: string = APP_VERSION,
): FeedbackPayload {
  const normalized = normalizeFeedbackDraft(draft);
  const safeVersion = version.trim().slice(0, FEEDBACK_LIMITS.version) || APP_VERSION;
  return {
    type: normalized.type,
    title: normalized.title,
    content: normalized.content,
    contact: normalized.contact,
    version: safeVersion,
  };
}

/**
 * 提交反馈到公开接口。
 *
 * 不记录用户输入、请求体或原始异常；错误只返回短状态码，由界面映射为提示文案。
 * 只发一次主域请求，避免超时重试导致重复反馈。
 */
export async function submitFeedback(
  draft: FeedbackDraft,
  options: SubmitFeedbackOptions = {},
): Promise<FeedbackSubmitResult> {
  const normalized = normalizeFeedbackDraft(draft);
  const errors = validateFeedbackDraft(normalized);
  if (Object.keys(errors).length > 0) {
    return { ok: false, code: "validation", errors };
  }

  const requester = options.requester ?? requestBoxOnce;
  const payload = buildFeedbackPayload(normalized, options.version ?? APP_VERSION);

  let response: Response;
  try {
    response = await requester(
      "/api/feedback",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      },
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    return { ok: false, code: name === "AbortError" ? "timeout" : "network" };
  }

  if (response.status === 429) {
    return { ok: false, code: "rate_limited" };
  }
  if (response.status === 507) {
    return { ok: false, code: "storage_full" };
  }
  if (!response.ok) {
    return { ok: false, code: "server" };
  }

  try {
    const data = (await response.json()) as { ok?: unknown; id?: unknown };
    if (
      data &&
      data.ok === true &&
      typeof data.id === "number" &&
      Number.isFinite(data.id)
    ) {
      return { ok: true, id: data.id };
    }
  } catch {
    // 非 JSON 响应按服务异常处理，不把响应体写入日志。
  }

  return { ok: false, code: "server" };
}
