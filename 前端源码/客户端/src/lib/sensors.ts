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
  return res.json() as Promise<SensorsResponse>;
}
