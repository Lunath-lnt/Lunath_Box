export type ProcessSortKey = "name" | "cpu" | "memory" | "diskRead" | "diskWrite";

export type SortDirection = "asc" | "desc";

export interface HardwareProcessInfo {
  pid: number;
  name: string;
  cpu_usage_percent: number | null;
  memory_bytes: number | null;
  memory_percent: number | null;
  disk_read_bytes_per_second: number | null;
  disk_write_bytes_per_second: number | null;
}

export interface HardwareProcessSnapshot {
  sampled_at_ms: number;
  sample_window_ms: number;
  total_memory_bytes: number;
  logical_cpu_count: number;
  total_process_count: number;
  processes: HardwareProcessInfo[];
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 验证并归一化 IPC 快照。字段缺失时保留进程行，数值降级为 null 由界面显示 “--”。
 */
export function normalizeProcessSnapshot(raw: unknown): HardwareProcessSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  if (!Array.isArray(source.processes)) return null;

  const processes: HardwareProcessInfo[] = [];
  for (const item of source.processes) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const pid = toFiniteNumber(row.pid);
    if (!name || pid === null || pid < 0) continue;
    processes.push({
      pid: Math.trunc(pid),
      name,
      cpu_usage_percent: toFiniteNumber(row.cpu_usage_percent),
      memory_bytes: toFiniteNumber(row.memory_bytes),
      memory_percent: toFiniteNumber(row.memory_percent),
      disk_read_bytes_per_second: toFiniteNumber(row.disk_read_bytes_per_second),
      disk_write_bytes_per_second: toFiniteNumber(row.disk_write_bytes_per_second),
    });
  }

  return {
    sampled_at_ms: toFiniteNumber(source.sampled_at_ms) ?? Date.now(),
    sample_window_ms: toFiniteNumber(source.sample_window_ms) ?? 0,
    total_memory_bytes: toFiniteNumber(source.total_memory_bytes) ?? 0,
    logical_cpu_count: toFiniteNumber(source.logical_cpu_count) ?? 1,
    total_process_count: toFiniteNumber(source.total_process_count) ?? processes.length,
    processes,
  };
}

function sortValue(item: HardwareProcessInfo, key: ProcessSortKey): number | string | null {
  switch (key) {
    case "name":
      return item.name.toLocaleLowerCase();
    case "cpu":
      return item.cpu_usage_percent;
    case "memory":
      return item.memory_bytes;
    case "diskRead":
      return item.disk_read_bytes_per_second;
    case "diskWrite":
      return item.disk_write_bytes_per_second;
  }
}

export function sortProcessPerformance(
  processes: HardwareProcessInfo[],
  key: ProcessSortKey,
  direction: SortDirection,
): HardwareProcessInfo[] {
  const factor = direction === "asc" ? 1 : -1;
  return [...processes].sort((a, b) => {
    const left = sortValue(a, key);
    const right = sortValue(b, key);

    if (left === null && right === null) return a.name.localeCompare(b.name) || a.pid - b.pid;
    if (left === null) return 1;
    if (right === null) return -1;

    let comparison = 0;
    if (typeof left === "string" && typeof right === "string") {
      comparison = left.localeCompare(right, undefined, {
        numeric: true,
        sensitivity: "base",
      });
    } else {
      comparison = Number(left) - Number(right);
    }

    if (comparison === 0) {
      comparison = a.name.localeCompare(b.name) || a.pid - b.pid;
    }
    return comparison * factor;
  });
}

export function formatProcessPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "--";
  return `${Math.max(0, value).toFixed(1)}%`;
}

export function formatProcessMemoryBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return "--";
  const mib = value / 1024 / 1024;
  if (mib >= 1024) return `${(mib / 1024).toFixed(1)} GB`;
  if (mib >= 100) return `${mib.toFixed(0)} MB`;
  return `${mib.toFixed(1)} MB`;
}

export function formatByteRate(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return "--";
  if (value < 1024) return `${Math.round(value)} B/s`;
  const kib = value / 1024;
  if (kib < 1024) return `${kib.toFixed(kib >= 100 ? 0 : 1)} KB/s`;
  const mib = kib / 1024;
  if (mib < 1024) return `${mib.toFixed(mib >= 100 ? 0 : 1)} MB/s`;
  return `${(mib / 1024).toFixed(1)} GB/s`;
}
