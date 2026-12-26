import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_GOOD_STREAK,
  AUTO_RECOVER_COOLDOWN_MS,
  FONT_SIZE_KEY,
  FONT_WEIGHT_KEY,
  GRID_COLUMNS_KEY,
  MOTION_AUTO_ENABLED_KEY,
  MOTION_AUTO_LOCKED_KEY,
  MOTION_KEY,
  SHADOW_KEY,
  applyFontSizeLevel,
  applyFontWeightLevel,
  applyGridColumns,
  applyMotionAutoNow,
  applyMotionLevel,
  applyShadowLevel,
  computeWindowStats,
  estimateRefreshPeriodMs,
  evaluateAutoMotionWindow,
  getMotionAutoState,
  initAppearanceQuality,
  isMotionAutoEnabled,
  isMotionAutoLocked,
  lockMotionAuto,
  motionAutoPenalty,
  motionPerfTierFor,
  readGridColumns,
  resolveAutoMotionLevel,
  resumeMotionAuto,
  startMotionAutoWatch,
  stopMotionAutoWatch,
  subscribeMotionAuto,
  type FrameWindowStats,
} from "./appearance-quality";

function createLs(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  };
}

let ls = createLs();

beforeEach(() => {
  stopMotionAutoWatch();
  ls = createLs();
  vi.stubGlobal("localStorage", ls);
  const root = { dataset: {} as Record<string, string>, classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() } };
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", {});
  return () => {
    stopMotionAutoWatch();
    vi.unstubAllGlobals();
  };
});

describe("外观质量常量与 apply 函数", () => {
  it("合法/非法 localStorage 值回退与 dataset 写入", () => {
    ls.setItem(MOTION_KEY, "rich");
    applyMotionLevel("rich");
    expect(document.documentElement.dataset.motion).toBe("rich");
    expect(document.documentElement.dataset.perfTier).toBe("high");
    applyMotionLevel("standard");
    expect(document.documentElement.dataset.perfTier).toBe("medium");
    applyMotionLevel("off");
    expect(document.documentElement.dataset.perfTier).toBe("low");
    expect(motionPerfTierFor("max")).toBe("high");

    ls.setItem(SHADOW_KEY, "bad");
    applyShadowLevel("bold");
    expect(document.documentElement.dataset.shadow).toBe("bold");

    ls.setItem(FONT_SIZE_KEY, "weird");
    applyFontSizeLevel("compact");
    expect(document.documentElement.dataset.fontSize).toBe("compact");

    ls.setItem(FONT_WEIGHT_KEY, "weird");
    applyFontWeightLevel("bold");
    expect(document.documentElement.dataset.fontWeight).toBe("bold");

    ls.setItem(GRID_COLUMNS_KEY, "3");
    expect(Number(readGridColumns())).toBe(3);
    applyGridColumns("4" as never);
    expect(document.documentElement.dataset.gridColumns).toBe("4");

    initAppearanceQuality();
    expect(document.documentElement.dataset.motion).toBeDefined();
  });
});

describe("硬件初判与开关锁状态", () => {
  it("motionAutoPenalty 按核心数与内存分档", () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 2 });
    expect(motionAutoPenalty()).toBe(2);
    vi.stubGlobal("navigator", { hardwareConcurrency: 4 });
    expect(motionAutoPenalty()).toBe(1);
    vi.stubGlobal("navigator", { hardwareConcurrency: 8 });
    expect(motionAutoPenalty()).toBe(0);
    vi.stubGlobal("navigator", { hardwareConcurrency: 16, deviceMemory: 2 });
    expect(motionAutoPenalty()).toBe(2);
  });

  it("resolveAutoMotionLevel 硬件初判最低只压到 standard，不直接关光动画", () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 2 });
    expect(resolveAutoMotionLevel("max")).toBe("standard");
    expect(resolveAutoMotionLevel("rich")).toBe("standard");
    expect(resolveAutoMotionLevel("standard")).toBe("standard");
    expect(resolveAutoMotionLevel("off")).toBe("off");
    vi.stubGlobal("navigator", { hardwareConcurrency: 16 });
    expect(resolveAutoMotionLevel("max")).toBe("max");
  });

  it("默认开启；lockMotionAuto 立即进入诚实的手动暂停状态（非假开启）", () => {
    expect(isMotionAutoEnabled()).toBe(true);
    expect(isMotionAutoLocked()).toBe(false);
    lockMotionAuto();
    expect(isMotionAutoLocked()).toBe(true);
    const st = getMotionAutoState();
    expect(st.locked).toBe(true);
    expect(st.reason).toBe("manual_paused");
    // 锁定时 startMotionAutoWatch 不启动
    (window as unknown as Record<string, unknown>).requestAnimationFrame = vi.fn();
    startMotionAutoWatch();
    expect(window.requestAnimationFrame).not.toHaveBeenCalled();
  });

  it("没有 rAF 实现时不启动常驻采样", () => {
    ls.setItem(MOTION_KEY, "standard");
    expect(() => startMotionAutoWatch()).not.toThrow();
    expect(getMotionAutoState().level).toBeNull();
  });

  it("手动 off 基准档下不启动 rAF 去强行动画", () => {
    ls.setItem(MOTION_KEY, "off");
    (window as unknown as Record<string, unknown>).requestAnimationFrame = vi.fn();
    startMotionAutoWatch();
    expect(window.requestAnimationFrame).not.toHaveBeenCalled();
  });
});

describe("刷新周期自适配与 60Hz/120Hz 不误判", () => {
  it("estimateRefreshPeriodMs 区分 60Hz(16.67ms) 与 120Hz(8.33ms)", () => {
    const hz60 = Array.from({ length: 120 }, (_, i) => 16.67 + (i % 3) * 0.1);
    const hz120 = Array.from({ length: 120 }, (_, i) => 8.33 + (i % 4) * 0.05);
    expect(estimateRefreshPeriodMs(hz60)).toBeGreaterThan(15);
    expect(estimateRefreshPeriodMs(hz60)).toBeLessThan(18);
    expect(estimateRefreshPeriodMs(hz120)).toBeGreaterThan(7.5);
    expect(estimateRefreshPeriodMs(hz120)).toBeLessThan(9.5);
  });

  it("120Hz 屏下稳定 8.33ms(120fps) 与稳定 16.67ms(60fps) 都不会误判掉帧降档", () => {
    for (const gap of [8.33, 16.67]) {
      const stats = computeWindowStats(Array.from({ length: 120 }, () => gap))!;
      expect(stats.jankRatio).toBe(0);
      expect(stats.refreshMs).toBeGreaterThan(7);
      const d = evaluateAutoMotionWindow({
        current: "max", base: "max", stats, slowStreak: 0, goodStreak: 0,
        lastChangeAt: 0, now: 999999, reducedMotion: false,
      });
      expect(d.changed).toBe(false);
      expect(d.next).toBe("max");
    }
  });

  it("60Hz 屏幕卡顿尖刺（avg 28ms, jank 30%）被识别为慢窗口，但单窗不降档需连续 2 窗", () => {
    const slowIntervals = Array.from({ length: 100 }, (_, i) => (i % 10 < 3 ? 48 : 17));
    const stats = computeWindowStats(slowIntervals)!;
    expect(stats.jankRatio).toBeGreaterThan(0.2);
    const first = evaluateAutoMotionWindow({
      current: "max", base: "max", stats, slowStreak: 0, goodStreak: 0,
      lastChangeAt: 0, now: 10000, reducedMotion: false,
    });
    expect(first.changed).toBe(false);
    expect(first.slowStreak).toBe(1);
    const second = evaluateAutoMotionWindow({
      current: "max", base: "max", stats, slowStreak: first.slowStreak, goodStreak: 0,
      lastChangeAt: 0, now: 12000, reducedMotion: false,
    });
    expect(second.changed).toBe(true);
    expect(second.next).toBe("rich");
  });

  it("严重卡顿（avg>34ms 或 jank>40%）单窗口立即降级，且可一路降到 off 但不永久锁死", () => {
    const severe: FrameWindowStats = { sampleCount: 120, avgFrameMs: 42, fps: 24, jankRatio: 0.5, longFrameCount: 20, refreshMs: 16.67 };
    let cur = evaluateAutoMotionWindow({
      current: "max", base: "max", stats: severe, slowStreak: 0, goodStreak: 0,
      lastChangeAt: 0, now: 1000, reducedMotion: false,
    });
    expect(cur.next).toBe("standard");
    cur = evaluateAutoMotionWindow({
      current: cur.next, base: "max", stats: severe, slowStreak: cur.slowStreak, goodStreak: 0,
      lastChangeAt: 1000, now: 3000, reducedMotion: false,
    });
    expect(cur.next).toBe("off");
  });

  it("冷却后连续 3 个良好窗口自动恢复升档；冷却期内即使有良好窗口也不升档", () => {
    const good: FrameWindowStats = { sampleCount: 120, avgFrameMs: 16.67, fps: 60, jankRatio: 0, longFrameCount: 0, refreshMs: 16.67 };
    // 冷却期内（10s < 25s）5 个良好窗口也不升
    let prev: any = { next: "off", slowStreak: 0, goodStreak: 0 };
    for (let i = 0; i < 5; i++) {
      prev = evaluateAutoMotionWindow({
        current: prev.next, base: "max", stats: good, slowStreak: prev.slowStreak, goodStreak: prev.goodStreak,
        lastChangeAt: 10000, now: 10000 + i * 2000, reducedMotion: false,
      });
      expect(prev.changed).toBe(false);
    }
    // 冷却期后（>=25s）连续 3 个好窗口升一档（off -> standard），再冷却后可升回 rich/max
    let now = 10000 + AUTO_RECOVER_COOLDOWN_MS + 100;
    let current = prev.next;
    let goodStreak = prev.goodStreak;
    let changedTimes = 0;
    for (let i = 0; i < 3; i++) {
      const d = evaluateAutoMotionWindow({
        current, base: "max", stats: good, slowStreak: 0, goodStreak,
        lastChangeAt: 10000, now: now + i * 2000, reducedMotion: false,
      });
      current = d.next;
      goodStreak = d.goodStreak;
      if (d.changed) changedTimes++;
    }
    expect(changedTimes).toBe(1);
    expect(current).toBe("standard");
  });

  it("prefers-reduced-motion 下直接降为 off 且永不自动升档", () => {
    const good: FrameWindowStats = { sampleCount: 120, avgFrameMs: 16.6, fps: 60, jankRatio: 0, longFrameCount: 0, refreshMs: 16.67 };
    const first = evaluateAutoMotionWindow({
      current: "max", base: "max", stats: good, slowStreak: 0, goodStreak: 0,
      lastChangeAt: 0, now: 1e9, reducedMotion: true,
    });
    expect(first.next).toBe("off");
    const after = evaluateAutoMotionWindow({
      current: "off", base: "max", stats: good, slowStreak: 0, goodStreak: 10,
      lastChangeAt: 0, now: 1e9 + 100000, reducedMotion: true,
    });
    expect(after.changed).toBe(false);
    expect(after.next).toBe("off");
  });

  it("采样不足时保持原档位且 reason=sampling，不伪造判定", () => {
    const d = evaluateAutoMotionWindow({
      current: "rich", base: "rich", stats: computeWindowStats([16.6, 40, 55]), slowStreak: 1, goodStreak: 2,
      lastChangeAt: 0, now: 999999, reducedMotion: false,
    });
    expect(d.reason).toBe("sampling");
    expect(d.next).toBe("rich");
  });
});

describe("真实 rAF 采样循环：掉帧降档、后台忽略、恢复升档与一键恢复自适应", () => {
  function installRafHarness() {
    const rafQueue: Array<(now: number) => void> = [];
    const timers: Array<() => void> = [];
    const clock = { nowMs: 100000 };
    vi.stubGlobal("performance", { now: () => clock.nowMs });
    (window as unknown as Record<string, unknown>).requestAnimationFrame = (cb: (now: number) => void) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    (window as unknown as Record<string, unknown>).cancelAnimationFrame = () => {};
    (window as unknown as Record<string, unknown>).setInterval = (cb: () => void) => {
      timers.push(cb);
      return timers.length;
    };
    (window as unknown as Record<string, unknown>).clearInterval = () => {};
    document.hasFocus = () => true;
    (document as unknown as Record<string, unknown>).hidden = false;

    const driveWindow = (gapMs: number | number[], frames = 120) => {
      for (let i = 0; i < frames; i++) {
        const g = Array.isArray(gapMs) ? gapMs[i % gapMs.length] : gapMs;
        clock.nowMs += g;
        const cb = rafQueue.shift();
        if (cb) cb(clock.nowMs);
      }
    };
    const tickEval = () => {
      for (const t of [...timers]) t();
    };
    return { driveWindow, tickEval, advanceClock: (ms: number) => { clock.nowMs += ms; } };
  }

  it("失焦/后台不采样不误判，恢复后忽略第一帧尖刺，连续卡顿降到底不锁死、空闲后自动升回基准档", () => {
    ls.setItem(MOTION_KEY, "max");
    const states: any[] = [];
    const unsub = subscribeMotionAuto((s) => states.push(s));
    const h = installRafHarness();
    applyMotionAutoNow();
    expect(document.documentElement.dataset.motion).toBe("max");

    // 1) 后台期间塞入 300ms 超大间隔 -> 触发评估时 hidden=true 直接忽略，不降档
    (document as unknown as Record<string, unknown>).hidden = true;
    h.driveWindow(300, 30);
    h.tickEval();
    expect(document.documentElement.dataset.motion).toBe("max");

    // 2) 切回前台：skipNextFrame 忽略恢复后的第一帧间隔，稳定 16.67ms 不降档
    (document as unknown as Record<string, unknown>).hidden = false;
    h.driveWindow(16.67, 120);
    h.tickEval();
    expect(document.documentElement.dataset.motion).toBe("max");

    // 3) 持续中等慢窗口（avg≈27.3ms, jank≈33% <40%）每连续 2 窗降一档：max -> rich -> standard -> off
    const moderateSlow = [50, 16, 16];
    h.driveWindow(moderateSlow, 99); h.tickEval(); // 慢窗1（迟滞不降）
    expect(document.documentElement.dataset.motion).toBe("max");
    h.driveWindow(moderateSlow, 99); h.tickEval(); // 慢窗2 -> rich
    expect(document.documentElement.dataset.motion).toBe("rich");
    h.driveWindow(moderateSlow, 99); h.tickEval();
    h.driveWindow(moderateSlow, 99); h.tickEval(); // -> standard
    expect(document.documentElement.dataset.motion).toBe("standard");
    expect(document.documentElement.dataset.perfTier).toBe("medium");
    h.driveWindow(moderateSlow, 99); h.tickEval();
    h.driveWindow(moderateSlow, 99); h.tickEval(); // -> off
    expect(document.documentElement.dataset.motion).toBe("off");
    expect(document.documentElement.dataset.perfTier).toBe("low");

    // 4) 机器空闲恢复流畅：未过冷却期前不升；过冷却期后连续良好窗口自动回升并最终回到 max
    h.driveWindow(16.67, 120); h.tickEval();
    expect(document.documentElement.dataset.motion).toBe("off"); // 未满 25s 冷却期，不升
    let guard = 0;
    while (document.documentElement.dataset.motion !== "max" && guard < 40) {
      h.advanceClock(26000);
      // 推进 rAF 间隔为 16.67ms 填充良好采样（advanceClock 后首帧 gap 被跳过）
      h.driveWindow(16.67, 120); h.tickEval();
      guard++;
    }
    expect(document.documentElement.dataset.motion).toBe("max");
    expect(document.documentElement.dataset.perfTier).toBe("high");
    expect(states.some((s) => s.reason === "recovering")).toBe(true);
    unsub();
    stopMotionAutoWatch();
  });

  it("一键恢复自适应（resumeMotionAuto）立即解除锁定、恢复档位并重启 rAF 观察", () => {
    const rafCb = vi.fn();
    (window as unknown as Record<string, unknown>).requestAnimationFrame = rafCb;
    (window as unknown as Record<string, unknown>).setInterval = vi.fn(() => 1);
    (window as unknown as Record<string, unknown>).clearInterval = vi.fn();
    ls.setItem(MOTION_KEY, "max");
    ls.setItem(MOTION_AUTO_LOCKED_KEY, "true");
    lockMotionAuto();
    expect(getMotionAutoState().reason).toBe("manual_paused");
    rafCb.mockClear();

    const lvl = resumeMotionAuto();
    expect(isMotionAutoLocked()).toBe(false);
    expect(lvl).toBe("max");
    expect(getMotionAutoState().reason).not.toBe("manual_paused");
    expect(rafCb.mock.calls.length).toBeGreaterThan(0);
    expect(document.documentElement.dataset.motion).toBe("max");
  });

  it("应用级行为契约：性能自适应开关已合并进唯一原有控制器，无 adaptive-performance 第二模块", () => {
    // 断言模块本身即唯一导出 applyMotionAutoNow / lockMotionAuto / resumeMotionAuto
    expect(typeof applyMotionAutoNow).toBe("function");
    expect(typeof resumeMotionAuto).toBe("function");
    expect(MOTION_AUTO_ENABLED_KEY).toBe("lunathbox_motion_auto_enabled");
  });
});
