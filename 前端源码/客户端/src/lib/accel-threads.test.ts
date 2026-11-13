import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => {
  /** 模拟 settings.json（LazyStore 背后的 key-value 存储） */
  const mem = new Map<string, unknown>();
  return {
    state: {
      mem,
      get: vi.fn(async (k: string) => mem.get(k)),
      set: vi.fn(async (k: string, v: unknown) => {
        mem.set(k, v);
      }),
      save: vi.fn(async () => {}),
    },
  };
});

vi.mock("@/lib/store", () => ({
  store: {
    get: (k: string) => h.state.get(k),
    set: (k: string, v: unknown) => h.state.set(k, v),
    save: () => h.state.save(),
  },
}));

beforeEach(() => {
  h.state.mem.clear();
  h.state.get.mockClear();
  h.state.set.mockClear();
  h.state.save.mockClear();
});

afterEach(() => {
  vi.resetModules();
});

describe("sanitizeThreadValue", () => {
  it("保留合法档位，非法值回到自动", async () => {
    const { sanitizeThreadValue, ACCEL_THREADS_DEFAULT } = await import("./accel-threads");
    expect(sanitizeThreadValue(16)).toBe(16);
    expect(sanitizeThreadValue(0)).toBe(0);
    expect(sanitizeThreadValue(3)).toBe(ACCEL_THREADS_DEFAULT);
    expect(sanitizeThreadValue(-4)).toBe(ACCEL_THREADS_DEFAULT);
    expect(sanitizeThreadValue("8")).toBe(8);
    expect(sanitizeThreadValue(NaN)).toBe(ACCEL_THREADS_DEFAULT);
    expect(sanitizeThreadValue(undefined)).toBe(ACCEL_THREADS_DEFAULT);
  });
});

describe("loadAccelThreads", () => {
  it("从没手动设置过时回到自动", async () => {
    const { loadAccelThreads } = await import("./accel-threads");
    const s = await loadAccelThreads();
    expect(s).toEqual({ value: 0, manual: false });
  });

  it("手动设置过就恢复用户选的档位", async () => {
    h.state.mem.set("accel_max_segments", 16);
    h.state.mem.set("accel_max_segments_manual", true);
    const { loadAccelThreads } = await import("./accel-threads");
    const s = await loadAccelThreads();
    expect(s).toEqual({ value: 16, manual: true });
  });

  it("用户主动选 0（自动）也要能区分于「没设过」", async () => {
    h.state.mem.set("accel_max_segments", 0);
    h.state.mem.set("accel_max_segments_manual", true);
    const { loadAccelThreads } = await import("./accel-threads");
    const s = await loadAccelThreads();
    expect(s).toEqual({ value: 0, manual: true });
  });

  it("只有数值没有手动标记时，按「没设过」处理", async () => {
    h.state.mem.set("accel_max_segments", 32);
    const { loadAccelThreads } = await import("./accel-threads");
    const s = await loadAccelThreads();
    expect(s).toEqual({ value: 0, manual: false });
  });

  it("存储里的档位非法时夹回自动", async () => {
    h.state.mem.set("accel_max_segments", 7);
    h.state.mem.set("accel_max_segments_manual", true);
    const { loadAccelThreads } = await import("./accel-threads");
    const s = await loadAccelThreads();
    expect(s).toEqual({ value: 0, manual: true });
  });

  it("读取抛错时回到自动而不是崩掉", async () => {
    h.state.get.mockRejectedValueOnce(new Error("no tauri"));
    const { loadAccelThreads } = await import("./accel-threads");
    const s = await loadAccelThreads();
    expect(s).toEqual({ value: 0, manual: false });
  });
});

describe("saveAccelThreads", () => {
  it("保存档位并标记为手动设置过", async () => {
    const { saveAccelThreads } = await import("./accel-threads");
    await saveAccelThreads(32);
    expect(h.state.mem.get("accel_max_segments")).toBe(32);
    expect(h.state.mem.get("accel_max_segments_manual")).toBe(true);
    expect(h.state.save).toHaveBeenCalled();
  });

  it("用户主动选 0 也会标记为手动设置过", async () => {
    const { saveAccelThreads } = await import("./accel-threads");
    await saveAccelThreads(0);
    expect(h.state.mem.get("accel_max_segments")).toBe(0);
    expect(h.state.mem.get("accel_max_segments_manual")).toBe(true);
  });

  it("保存非法值时夹到合法档位", async () => {
    const { saveAccelThreads } = await import("./accel-threads");
    await saveAccelThreads(3);
    expect(h.state.mem.get("accel_max_segments")).toBe(0);
  });

  it("写盘失败不抛出（不影响本次下载）", async () => {
    h.state.set.mockRejectedValueOnce(new Error("disk full"));
    const { saveAccelThreads } = await import("./accel-threads");
    await expect(saveAccelThreads(8)).resolves.toBeUndefined();
  });

  it("保存后再读取能恢复同一档位", async () => {
    const { saveAccelThreads, loadAccelThreads } = await import("./accel-threads");
    await saveAccelThreads(24);
    const s = await loadAccelThreads();
    expect(s).toEqual({ value: 24, manual: true });
  });
});
