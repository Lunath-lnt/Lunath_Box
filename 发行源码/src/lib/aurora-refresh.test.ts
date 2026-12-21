import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AURORA_REFRESH_DEFAULT_MS,
  AURORA_REFRESH_MIN_MS,
  formatAuroraRefreshSeconds,
  sanitizeAuroraRefreshMs,
  secondsToAuroraRefreshMs,
  startRecurringAuroraTask,
} from "./aurora-refresh";

afterEach(() => {
  vi.useRealTimers();
});

describe("Aurora 首页刷新频率", () => {
  it("最低 0.5 秒，且不设置上限", () => {
    expect(sanitizeAuroraRefreshMs(0)).toBe(AURORA_REFRESH_DEFAULT_MS);
    expect(sanitizeAuroraRefreshMs(120)).toBe(AURORA_REFRESH_MIN_MS);
    expect(secondsToAuroraRefreshMs(0.5)).toBe(500);
    expect(secondsToAuroraRefreshMs("86400")).toBe(86_400_000);
    expect(secondsToAuroraRefreshMs(Number.MAX_SAFE_INTEGER / 1000)).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
    expect(formatAuroraRefreshSeconds(500)).toBe("0.5");
    expect(formatAuroraRefreshSeconds(3000)).toBe("3");
  });

  it("上一轮结束后才安排下一轮，不重叠", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    const stop = startRecurringAuroraTask(async () => {
      active += 1;
      runs += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
    }, 500);
    await vi.advanceTimersByTimeAsync(500);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(runs).toBe(2);
    expect(maxActive).toBe(1);
    stop();
  });

  it("超过单次定时上限的间隔分段等待，不会退化成高频循环", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const run = vi.fn();
    const stop = startRecurringAuroraTask(run, 1_000_000, { maxSingleDelayMs: 400_000 });
    await vi.advanceTimersByTimeAsync(399_999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600_001);
    expect(run).toHaveBeenCalledTimes(1);
    stop();
  });
});
