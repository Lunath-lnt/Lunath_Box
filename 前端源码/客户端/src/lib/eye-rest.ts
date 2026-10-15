import { store } from "@/lib/store";

/**
 * 护眼休息提醒的共享状态：设置页与全局遮罩组件共用同一份配置。
 * 配置持久化到 settings.json；nextBreakAt/quietUntil 用绝对时间戳(毫秒)，
 * 挂起/休眠后仍按真实时间判定，与音乐睡眠定时同一套路。
 */
export interface EyeRestConfig {
  enabled: boolean;
  /** 间隔分钟数 */
  intervalMin: number;
  /** 单次休息秒数 */
  breakSec: number;
  /** 下一次休息的时间戳(ms)；0 = 未初始化 */
  nextBreakAt: number;
  /** 当日静音截止时间戳(ms)；0 = 未静音 */
  quietUntil: number;
}

export const EYE_REST_KEY = "lunathbox_eye_rest";

export const EYE_REST_INTERVALS = [20, 30, 45, 60];
export const EYE_REST_BREAKS = [20, 30, 60];

export const DEFAULT_EYE_REST: EyeRestConfig = {
  enabled: false,
  intervalMin: 45,
  breakSec: 20,
  nextBreakAt: 0,
  quietUntil: 0,
};

type Listener = (c: EyeRestConfig) => void;
const listeners = new Set<Listener>();
let cached: EyeRestConfig | null = null;

export function getEyeRestCache(): EyeRestConfig {
  return cached ?? DEFAULT_EYE_REST;
}

export function subscribeEyeRest(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify() {
  if (cached) for (const fn of listeners) fn(cached);
}

export async function loadEyeRest(): Promise<EyeRestConfig> {
  try {
    const raw = await store.get<Partial<EyeRestConfig>>(EYE_REST_KEY);
    cached = { ...DEFAULT_EYE_REST, ...(raw ?? {}) };
    // 首次启用：从现在起算间隔；静音过期自动失效
    if (cached.enabled && cached.nextBreakAt === 0) {
      cached.nextBreakAt = Date.now() + cached.intervalMin * 60_000;
      await store.set(EYE_REST_KEY, cached);
      await store.save();
    }
    notify();
    return cached;
  } catch {
    cached = DEFAULT_EYE_REST;
    return cached;
  }
}

export async function saveEyeRest(patch: Partial<EyeRestConfig>): Promise<void> {
  const prev = cached ?? DEFAULT_EYE_REST;
  const next: EyeRestConfig = { ...prev, ...patch };
  // 关闭再打开、或改间隔时，以下一次改动时间重新起算
  if (patch.intervalMin !== undefined && prev.intervalMin !== patch.intervalMin) {
    next.nextBreakAt = Date.now() + next.intervalMin * 60_000;
  }
  if (patch.enabled === true && !prev.enabled && next.nextBreakAt === 0) {
    next.nextBreakAt = Date.now() + next.intervalMin * 60_000;
  }
  cached = next;
  notify();
  try {
    await store.set(EYE_REST_KEY, next);
    await store.save();
  } catch {
    // 存储失败不阻断本次会话，下次改动会再写
  }
}

/** 休息结束后 / 跳过后 / 推迟后：推下一次休息时间 */
export function scheduleNext(cfg: EyeRestConfig, delayMs?: number): EyeRestConfig {
  const next = { ...cfg, nextBreakAt: Date.now() + (delayMs ?? cfg.intervalMin * 60_000) };
  cached = next;
  notify();
  void store.set(EYE_REST_KEY, next).then(() => store.save()).catch(() => {});
  return next;
}

export function isQuietNow(cfg: EyeRestConfig): boolean {
  return cfg.quietUntil > 0 && Date.now() < cfg.quietUntil;
}
