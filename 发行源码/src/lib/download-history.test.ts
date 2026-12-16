import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ state: { invoke: vi.fn() } }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => h.state.invoke(...args),
}));

beforeEach(() => {
  h.state.invoke.mockReset();
});

afterEach(() => {
  vi.resetModules();
});

/** 一条合法记录 */
function row(over: Record<string, unknown> = {}) {
  return {
    id: "a.zip",
    fileName: "a.zip",
    url: "https://example.com/d/a.zip",
    size: 1048576,
    elapsedSec: 72,
    finishedAt: 1762944000000,
    status: "completed",
    saveDir: "C:\\Users\\me\\Downloads",
    ...over,
  };
}

describe("normalizeHistory", () => {
  it("保留合法记录并补齐缺失字段", async () => {
    const { normalizeHistory } = await import("./download-history");
    const out = normalizeHistory([
      row(),
      { id: "b.zip", fileName: "b.zip" },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0].id).toBe("a.zip");
    expect(out[0].status).toBe("completed");
    // 缺字段的记录补默认值，不丢数据也不崩
    expect(out[1].size).toBe(0);
    expect(out[1].elapsedSec).toBe(0);
    expect(out[1].status).toBe("failed");
    expect(out[1].saveDir).toBe("");
  });

  it("丢弃非法行：非数组/非对象/缺 id 或文件名", async () => {
    const { normalizeHistory } = await import("./download-history");
    expect(normalizeHistory(null)).toEqual([]);
    expect(normalizeHistory("nope")).toEqual([]);
    expect(normalizeHistory([null, 1, "x", {}, { id: "" }, { fileName: "" }])).toEqual([]);
  });

  it("未知状态归为 failed，非法数字归零", async () => {
    const { normalizeHistory } = await import("./download-history");
    const out = normalizeHistory([
      row({ status: "weird", size: "abc" as unknown as number, elapsedSec: NaN, finishedAt: Infinity }),
    ]);
    expect(out[0].status).toBe("failed");
    expect(out[0].size).toBe(0);
    expect(out[0].elapsedSec).toBe(0);
    expect(out[0].finishedAt).toBe(0);
  });

  it("负数耗时归零", async () => {
    const { normalizeHistory } = await import("./download-history");
    const out = normalizeHistory([row({ elapsedSec: -5 })]);
    expect(out[0].elapsedSec).toBe(0);
  });
});

describe("fetchDownloadHistory", () => {
  it("带上 limit 调用后端并清洗返回值", async () => {
    h.state.invoke.mockResolvedValue([row()]);
    const { fetchDownloadHistory } = await import("./download-history");
    const out = await fetchDownloadHistory(50);
    expect(h.state.invoke).toHaveBeenCalledWith("accel_history", { limit: 50 });
    expect(out).toHaveLength(1);
    expect(out[0].fileName).toBe("a.zip");
  });

  it("后端报错时返回空列表而不是抛出", async () => {
    h.state.invoke.mockRejectedValue(new Error("no tauri"));
    const { fetchDownloadHistory } = await import("./download-history");
    await expect(fetchDownloadHistory()).resolves.toEqual([]);
  });
});

describe("clearDownloadHistory", () => {
  it("调用后端清空命令", async () => {
    h.state.invoke.mockResolvedValue(undefined);
    const { clearDownloadHistory } = await import("./download-history");
    await clearDownloadHistory();
    expect(h.state.invoke).toHaveBeenCalledWith("accel_history_clear");
  });

  it("后端报错时把错误抛给调用方", async () => {
    h.state.invoke.mockRejectedValue(new Error("boom"));
    const { clearDownloadHistory } = await import("./download-history");
    await expect(clearDownloadHistory()).rejects.toThrow("boom");
  });
});

describe("展示用格式化", () => {
  it("体积格式化", async () => {
    const { formatHistorySize } = await import("./download-history");
    expect(formatHistorySize(0)).toBe("—");
    expect(formatHistorySize(512)).toBe("512 B");
    expect(formatHistorySize(1536)).toBe("1.5 KB");
    expect(formatHistorySize(1048576)).toBe("1.0 MB");
    expect(formatHistorySize(5 * 1024 * 1024 * 1024)).toBe("5.0 GB");
  });

  it("耗时格式化", async () => {
    const { formatHistoryElapsed } = await import("./download-history");
    expect(formatHistoryElapsed(0)).toBe("不到 1 秒");
    expect(formatHistoryElapsed(42)).toBe("42 秒");
    expect(formatHistoryElapsed(72)).toBe("1 分 12 秒");
    expect(formatHistoryElapsed(120)).toBe("2 分钟");
    expect(formatHistoryElapsed(3660)).toBe("1 小时 1 分");
  });

  it("时间格式化：无效时间给占位符", async () => {
    const { formatHistoryTime } = await import("./download-history");
    expect(formatHistoryTime(0)).toBe("—");
    expect(formatHistoryTime(NaN)).toBe("—");
    const s = formatHistoryTime(1762944000000);
    expect(s).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it("来源链接缩成主机名 + 文件名，不暴露整条 URL", async () => {
    const { shortSourceLabel } = await import("./download-history");
    expect(shortSourceLabel("https://www.example.com/dir/file.zip")).toBe("example.com / file.zip");
    expect(shortSourceLabel("https://example.com")).toBe("example.com");
    expect(shortSourceLabel("")).toBe("");
    // 非法 URL 不抛错
    expect(() => shortSourceLabel("not a url")).not.toThrow();
  });
});
