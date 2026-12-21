export const AURORA_REFRESH_STORAGE_KEY = "lunathbox_aurora_refresh_interval_ms";
export const AURORA_REFRESH_EVENT = "aurora-refresh-interval-changed";
export const AURORA_REFRESH_MIN_MS = 500;
export const AURORA_REFRESH_DEFAULT_MS = 3000;
export const AURORA_REFRESH_MAX_MS = Number.MAX_SAFE_INTEGER;
export const MAX_SINGLE_TIMEOUT_MS = 2_147_000_000;

export function sanitizeAuroraRefreshMs(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return AURORA_REFRESH_DEFAULT_MS;
  return Math.min(AURORA_REFRESH_MAX_MS, Math.max(AURORA_REFRESH_MIN_MS, Math.round(n)));
}

/** 输入单位是秒；仅限制最低 0.5 秒，不设置人为上限。 */
export function secondsToAuroraRefreshMs(value: unknown): number {
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) return AURORA_REFRESH_DEFAULT_MS;
  return sanitizeAuroraRefreshMs(n * 1000);
}

export function auroraRefreshMsToSeconds(ms: number): number {
  return sanitizeAuroraRefreshMs(ms) / 1000;
}

export function formatAuroraRefreshSeconds(ms: number): string {
  const seconds = auroraRefreshMsToSeconds(ms);
  return Number.isInteger(seconds) ? String(seconds) : String(Number(seconds.toFixed(3)));
}

export function readAuroraRefreshMs(): number {
  try {
    return sanitizeAuroraRefreshMs(localStorage.getItem(AURORA_REFRESH_STORAGE_KEY));
  } catch {
    return AURORA_REFRESH_DEFAULT_MS;
  }
}

export function writeAuroraRefreshMs(value: unknown): number {
  const safe = sanitizeAuroraRefreshMs(value);
  try {
    localStorage.setItem(AURORA_REFRESH_STORAGE_KEY, String(safe));
  } catch {
    /* 隐私模式写不了时仍更新当前页面 */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AURORA_REFRESH_EVENT, { detail: safe }));
  }
  return safe;
}

/**
 * 串行重复调度：上一次任务完成后才开始下一次计时，避免 0.5 秒高频和慢 IPC 重叠。
 * 超过浏览器单次 setTimeout 上限的长间隔会分段等待，因此设置本身没有上限。
 */
export function startRecurringAuroraTask(
  task: () => void | Promise<void>,
  intervalMs: number,
  options: {
    setTimeout?: typeof setTimeout;
    clearTimeout?: typeof clearTimeout;
    now?: () => number;
    maxSingleDelayMs?: number;
  } = {},
): () => void {
  const setTimer = options.setTimeout ?? setTimeout;
  const clearTimer = options.clearTimeout ?? clearTimeout;
  const now = options.now ?? Date.now;
  const delay = sanitizeAuroraRefreshMs(intervalMs);
  const maxSingle = Math.max(1, Math.min(MAX_SINGLE_TIMEOUT_MS, options.maxSingleDelayMs ?? MAX_SINGLE_TIMEOUT_MS));
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let armed = false;
  let target = now() + delay;

  const arm = () => {
    if (cancelled || armed) return;
    const remaining = target - now();
    if (remaining <= 0) {
      armed = true;
      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          armed = false;
          if (cancelled) return;
          target = now() + delay;
          arm();
        });
      return;
    }
    armed = true;
    timer = setTimer(() => {
      timer = null;
      armed = false;
      arm();
    }, Math.min(remaining, maxSingle));
  };

  arm();
  return () => {
    cancelled = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
}
