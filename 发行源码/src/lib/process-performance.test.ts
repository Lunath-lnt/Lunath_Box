import { describe, expect, it } from "vitest";
import {
  formatByteRate,
  formatProcessMemoryBytes,
  formatProcessPercent,
  normalizeProcessSnapshot,
  sortProcessPerformance,
  type HardwareProcessInfo,
} from "./process-performance";

function processRow(overrides: Partial<HardwareProcessInfo> = {}): HardwareProcessInfo {
  return {
    pid: 1,
    name: "app.exe",
    cpu_usage_percent: 10,
    memory_bytes: 1024 * 1024,
    memory_percent: 1,
    disk_read_bytes_per_second: 0,
    disk_write_bytes_per_second: 0,
    ...overrides,
  };
}

describe("进程性能数据整理", () => {
  it("按 CPU 降序排序，缺失值始终排在最后", () => {
    const rows = [
      processRow({ pid: 1, name: "missing.exe", cpu_usage_percent: null }),
      processRow({ pid: 2, name: "game.exe", cpu_usage_percent: 42.5 }),
      processRow({ pid: 3, name: "worker.exe", cpu_usage_percent: 12 }),
    ];
    const sorted = sortProcessPerformance(rows, "cpu", "desc");
    expect(sorted.map((item) => item.name)).toEqual(["game.exe", "worker.exe", "missing.exe"]);
  });

  it("支持名称、内存和磁盘读写排序", () => {
    const rows = [
      processRow({ pid: 1, name: "zeta10.exe", memory_bytes: 100, disk_read_bytes_per_second: 30 }),
      processRow({ pid: 2, name: "alpha.exe", memory_bytes: 300, disk_read_bytes_per_second: 10 }),
      processRow({ pid: 3, name: "beta2.exe", memory_bytes: 200, disk_read_bytes_per_second: 20 }),
    ];
    expect(sortProcessPerformance(rows, "name", "asc").map((item) => item.name)).toEqual([
      "alpha.exe",
      "beta2.exe",
      "zeta10.exe",
    ]);
    expect(sortProcessPerformance(rows, "memory", "desc").map((item) => item.name)).toEqual([
      "alpha.exe",
      "beta2.exe",
      "zeta10.exe",
    ]);
    expect(sortProcessPerformance(rows, "diskRead", "asc").map((item) => item.name)).toEqual([
      "alpha.exe",
      "beta2.exe",
      "zeta10.exe",
    ]);
  });

  it("归一化快照时丢弃非法行，并把缺失指标降级为 null", () => {
    const snapshot = normalizeProcessSnapshot({
      sampled_at_ms: 100,
      sample_window_ms: 250,
      total_memory_bytes: 1024,
      logical_cpu_count: 4,
      processes: [
        { pid: 10, name: "valid.exe", cpu_usage_percent: null, memory_bytes: "bad" },
        { pid: -1, name: "bad-pid.exe" },
        { pid: 11, name: "   " },
        null,
      ],
    });

    expect(snapshot?.processes).toEqual([
      {
        pid: 10,
        name: "valid.exe",
        cpu_usage_percent: null,
        memory_bytes: null,
        memory_percent: null,
        disk_read_bytes_per_second: null,
        disk_write_bytes_per_second: null,
      },
    ]);
    expect(snapshot?.total_process_count).toBe(1);
  });

  it("拒绝不是快照结构的 IPC 返回", () => {
    expect(normalizeProcessSnapshot(null)).toBeNull();
    expect(normalizeProcessSnapshot({ processes: "bad" })).toBeNull();
  });
});

describe("进程性能数值格式", () => {
  it("缺失或非法数值降级为 --", () => {
    expect(formatProcessPercent(null)).toBe("--");
    expect(formatProcessMemoryBytes(Number.NaN)).toBe("--");
    expect(formatByteRate(Number.POSITIVE_INFINITY)).toBe("--");
  });

  it("按量级格式化百分比、内存和磁盘速率", () => {
    expect(formatProcessPercent(12.34)).toBe("12.3%");
    expect(formatProcessMemoryBytes(1536 * 1024 * 1024)).toBe("1.5 GB");
    expect(formatByteRate(512)).toBe("512 B/s");
    expect(formatByteRate(1536)).toBe("1.5 KB/s");
    expect(formatByteRate(5 * 1024 * 1024)).toBe("5.0 MB/s");
  });
});
