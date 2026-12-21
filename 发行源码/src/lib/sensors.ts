export type SensorReading = {
  hardware: string;
  hardwareType: string;
  subHardware?: string;
  name: string;
  sensorType: string;
  value: number;
  unit?: string;
};

export type SensorsResponse = {
  updatedAt: string;
  sensors: SensorReading[];
};

const LEGACY_SENSOR_SPECS: Array<{
  key: string;
  hardware: string;
  hardwareType: string;
  name: string;
  sensorType: string;
  unit: string;
}> = [
  { key: "cpu_temp", hardware: "CPU", hardwareType: "CPU", name: "CPU 温度", sensorType: "Temperature", unit: "°C" },
  { key: "gpu_temp", hardware: "GPU", hardwareType: "GpuNvidia", name: "GPU 温度", sensorType: "Temperature", unit: "°C" },
  { key: "cpu_fan", hardware: "CPU", hardwareType: "CPU", name: "CPU 风扇", sensorType: "Fan", unit: "RPM" },
  { key: "gpu_fan", hardware: "GPU", hardwareType: "GpuNvidia", name: "GPU 风扇", sensorType: "Fan", unit: "RPM" },
];

function finiteNumber(value: unknown): number | null {
  if (typeof value === "string" && !value.trim()) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeSensorReading(raw: unknown): SensorReading | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const sensorType = typeof value.sensorType === "string" ? value.sensorType.trim() : "";
  const numericValue = finiteNumber(value.value);
  if (!name || !sensorType || numericValue === null) return null;

  const hardware = typeof value.hardware === "string" && value.hardware.trim()
    ? value.hardware.trim()
    : "System";
  const hardwareType = typeof value.hardwareType === "string" && value.hardwareType.trim()
    ? value.hardwareType.trim()
    : "Unknown";
  const subHardware = typeof value.subHardware === "string" && value.subHardware.trim()
    ? value.subHardware.trim()
    : undefined;
  const unit = typeof value.unit === "string" && value.unit.trim()
    ? value.unit.trim()
    : undefined;

  return {
    hardware,
    hardwareType,
    ...(subHardware ? { subHardware } : {}),
    name,
    sensorType,
    value: numericValue,
    ...(unit ? { unit } : {}),
  };
}

/**
 * 把本机命令或旧版演示数据统一成传感器监控页可消费的结构。
 * 字段缺失时返回空列表，绝不让单个脏响应把整页渲染带崩。
 */
export function normalizeSensorsResponse(raw: unknown): SensorsResponse {
  if (!raw || typeof raw !== "object") {
    return { updatedAt: "", sensors: [] };
  }
  const record = raw as Record<string, unknown>;
  const updatedAt = typeof record.updatedAt === "string" ? record.updatedAt : "";

  if (Array.isArray(record.sensors)) {
    return {
      updatedAt,
      sensors: record.sensors
        .map(normalizeSensorReading)
        .filter((item): item is SensorReading => item !== null),
    };
  }

  // 兼容旧版演示/桥接接口的扁平字段，避免升级过渡期直接空白。
  const sensors: SensorReading[] = [];
  for (const spec of LEGACY_SENSOR_SPECS) {
    const value = finiteNumber(record[spec.key]);
    if (value === null) continue;
    sensors.push({
      hardware: spec.hardware,
      hardwareType: spec.hardwareType,
      name: spec.name,
      sensorType: spec.sensorType,
      value,
      unit: spec.unit,
    });
  }
  return { updatedAt, sensors };
}

const DEFAULT_BASE = "http://127.0.0.1:58888";

export function getSensorBaseUrl(
  // 默认取 Vite 注入的 import.meta.env；形参只为可测试性留一个注入口，
  // 生产调用方一律不传。
  envSource: { env?: Record<string, string | undefined> } = import.meta as unknown as {
    env?: Record<string, string | undefined>;
  }
): string {
  if (typeof window === "undefined") return DEFAULT_BASE;
  // 曾用 process.env.NEXT_PUBLIC_SENSOR_URL（Next.js 遗留写法），
  // 本工程是 Vite/WebView2，没有 process 全局，在浏览器里会直接抛 ReferenceError
  return envSource?.env?.VITE_SENSOR_URL || DEFAULT_BASE;
}

export async function fetchSensors(signal?: AbortSignal): Promise<SensorsResponse> {
  const base = getSensorBaseUrl().replace(/\/$/, "");
  const res = await fetch(`${base}/api/sensors`, { signal, cache: "no-store" });
  if (!res.ok) {
    throw new Error(`传感器服务返回 ${res.status}`);
  }
  return normalizeSensorsResponse(await res.json());
}
