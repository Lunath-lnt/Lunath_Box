export interface BatchTweakResultPayload {
  success: boolean;
  succeeded: string[];
  failed: string[];
  message: string;
}

/** 后端新版返回结构化 BatchTweakResult；旧测试 mock 常返回 void/null/{ ok:true }，需兼容。 */
export function isBatchTweakResult(value: unknown): value is BatchTweakResultPayload {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return Array.isArray(v.succeeded) && Array.isArray(v.failed) && typeof v.success === "boolean";
}

export interface BatchSuccessTracker {
  structured: boolean;
  isNameSucceeded: (regName: string) => boolean;
  message: string;
  failedRegNames: string[];
}

/**
 * 构造批量结果追踪器：新版按真实 succeeded 数组逐项判定；旧 mock 兼容为全部成功。
 * 因此只有真正下发成功的 regName 才会更新 savedStates，失败项保留原状态不冒充成功。
 */
export function createBatchSuccessTracker(raw: unknown): BatchSuccessTracker {
  if (!isBatchTweakResult(raw)) {
    return {
      structured: false,
      isNameSucceeded: () => true,
      message: "",
      failedRegNames: [],
    };
  }
  const okSet = new Set(raw.succeeded);
  return {
    structured: true,
    isNameSucceeded: (regName: string) => okSet.has(regName),
    message: raw.message || "",
    failedRegNames: raw.failed.slice(),
  };
}
