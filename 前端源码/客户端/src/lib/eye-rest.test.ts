import { describe, it, expect, vi, beforeEach } from "vitest";

// eye-rest 依赖 @/lib/store（Tauri 持久化），用内存 Map 模拟
const backing = new Map<string, unknown>();
vi.mock("@/lib/store", () => ({
  store: {
    get: vi.fn(async (key: string) => backing.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      backing.set(key, value);
    }),
    save: vi.fn(async () => {}),
  },
}));

import {
  DEFAULT_EYE_REST,
  loadEyeRest,
  saveEyeRest,
  scheduleNext,
  isQuietNow,
  subscribeEyeRest,
  getEyeRestCache,
} from "./eye-rest";

describe("护眼休息配置", () => {
  beforeEach(() => {
    backing.clear();
  });

  it("首次读取回落默认值", async () => {
    const cfg = await loadEyeRest();
    expect(cfg.intervalMin).toBe(DEFAULT_EYE_REST.intervalMin);
    expect(cfg.enabled).toBe(false);
  });

  it("首次启用：nextBreakAt 从现在起算间隔", async () => {
    const before = Date.now();
    await saveEyeRest({ enabled: true, nextBreakAt: 0 });
    const cfg = getEyeRestCache();
    expect(cfg.enabled).toBe(true);
    expect(cfg.nextBreakAt).toBeGreaterThanOrEqual(before + cfg.intervalMin * 60_000);
  });

  it("改间隔时重新起算下一次休息", async () => {
    await saveEyeRest({ enabled: true });
    const oldNext = getEyeRestCache().nextBreakAt;
    const before = Date.now();
    await saveEyeRest({ intervalMin: 20 });
    const cfg = getEyeRestCache();
    expect(cfg.intervalMin).toBe(20);
    expect(cfg.nextBreakAt).not.toBe(oldNext);
    expect(cfg.nextBreakAt).toBeGreaterThanOrEqual(before + 20 * 60_000);
  });

  it("scheduleNext 推迟下一次休息并落盘", async () => {
    await saveEyeRest({ enabled: true });
    const cfg = getEyeRestCache();
    const next = scheduleNext(cfg, 60_000);
    expect(next.nextBreakAt).toBeGreaterThanOrEqual(Date.now() + 59_000);
    expect(backing.get("lunathbox_eye_rest")).toMatchObject({ nextBreakAt: next.nextBreakAt });
  });

  it("isQuietNow：静音期内为真，过期或未静音为假", () => {
    expect(isQuietNow({ ...DEFAULT_EYE_REST, quietUntil: 0 })).toBe(false);
    expect(isQuietNow({ ...DEFAULT_EYE_REST, quietUntil: Date.now() + 60_000 })).toBe(true);
    expect(isQuietNow({ ...DEFAULT_EYE_REST, quietUntil: Date.now() - 60_000 })).toBe(false);
  });

  it("订阅者在配置变化时收到通知，退订后不再收", async () => {
    const seen: number[] = [];
    const unsub = subscribeEyeRest((c) => seen.push(c.intervalMin));
    await saveEyeRest({ intervalMin: 30 });
    unsub();
    await saveEyeRest({ intervalMin: 45 });
    expect(seen).toEqual([30]);
  });
});
