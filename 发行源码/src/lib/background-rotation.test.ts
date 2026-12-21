import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backgroundRotationIntervalMs,
  isPresetBackgroundVisible,
  shouldRunPresetCarousel,
  startBackgroundRotation,
} from "./background-rotation";

afterEach(() => {
  vi.useRealTimers();
});

describe("背景轮播调度", () => {
  it("用户未主动选背景时托管壁纸独占可见层，预设轮播不启动", () => {
    expect(isPresetBackgroundVisible("preset", false, 2)).toBe(false);
    expect(shouldRunPresetCarousel("preset", true, false, 2)).toBe(false);
    expect(isPresetBackgroundVisible("preset", true, 2)).toBe(true);
    expect(shouldRunPresetCarousel("preset", true, true, 2)).toBe(true);
    expect(isPresetBackgroundVisible("preset", false, 0)).toBe(true);
  });

  it("间隔统一钳制在 1 秒到 1 小时，非法值回退 10 秒", () => {
    expect(backgroundRotationIntervalMs(0)).toBe(1000);
    expect(backgroundRotationIntervalMs(9999)).toBe(3_600_000);
    expect(backgroundRotationIntervalMs(Number.NaN)).toBe(10_000);
    expect(backgroundRotationIntervalMs(7.6)).toBe(8000);
  });

  it("隐藏状态暂停推进，恢复可见后继续，清理后不再触发", () => {
    vi.useFakeTimers();
    let hidden = true;
    const onTick = vi.fn();
    const stop = startBackgroundRotation({
      enabled: true,
      intervalMs: 1000,
      isHidden: () => hidden,
      onTick,
    });

    vi.advanceTimersByTime(3000);
    expect(onTick).not.toHaveBeenCalled();

    hidden = false;
    vi.advanceTimersByTime(2000);
    expect(onTick).toHaveBeenCalledTimes(2);

    stop();
    vi.advanceTimersByTime(5000);
    expect(onTick).toHaveBeenCalledTimes(2);
  });

  it("禁用时连定时器都不创建", () => {
    vi.useFakeTimers();
    const onTick = vi.fn();
    const stop = startBackgroundRotation({
      enabled: false,
      intervalMs: 1000,
      isHidden: () => false,
      onTick,
    });
    vi.advanceTimersByTime(5000);
    expect(onTick).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });
});
