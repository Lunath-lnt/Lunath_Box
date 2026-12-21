import { describe, it, expect, vi, afterEach } from "vitest";
import { getSensorBaseUrl, fetchSensors, normalizeSensorsResponse } from "./sensors";

// sensors.ts：基址解析（window/环境变量回退）+ 一次 fetch 封装，全部用桩替换。
const DEFAULT_BASE = "http://127.0.0.1:58888";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.NEXT_PUBLIC_SENSOR_URL;
});

function okResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

describe("getSensorBaseUrl", () => {
  it("无 window（node/SSR）时回落默认本机基址", () => {
    delete process.env.NEXT_PUBLIC_SENSOR_URL;
    expect(getSensorBaseUrl()).toBe(DEFAULT_BASE);
  });

  it("有 window 且设置了 VITE_SENSOR_URL 时优先使用", () => {
    // 通过注入口传假 env（vitest 运行时没有 import.meta.env，生产默认走 import.meta）
    vi.stubGlobal("window", {});
    expect(getSensorBaseUrl({ env: { VITE_SENSOR_URL: "http://192.168.1.9:70000" } })).toBe(
      "http://192.168.1.9:70000"
    );
  });

  it("env 存在但为空串时仍回落默认", () => {
    vi.stubGlobal("window", {});
    expect(getSensorBaseUrl({ env: { VITE_SENSOR_URL: "" } })).toBe(DEFAULT_BASE);
  });

  it("有 window 但未设环境变量时回落默认（且不引用 process 全局）", () => {
    vi.stubGlobal("window", {});
    expect(getSensorBaseUrl()).toBe(DEFAULT_BASE);
  });
});

describe("fetchSensors", () => {
  it("去掉基址尾斜杠、请求 /api/sensors、no-store 并透传 signal", async () => {
    const fetchMock = vi.fn(async () => okResponse({ updatedAt: "2026-10-27T00:00:00Z", sensors: [] }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", {});
    process.env.NEXT_PUBLIC_SENSOR_URL = "http://127.0.0.1:58888/";

    const ac = new AbortController();
    const res = await fetchSensors(ac.signal);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:58888/api/sensors");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBe(ac.signal);
    expect(res.sensors).toEqual([]);
  });

  it("无 window 时用默认基址发起请求并返回解析结果", async () => {
    const fetchMock = vi.fn(async () =>
      okResponse({ updatedAt: "t", sensors: [{ hardware: "CPU", hardwareType: "cpu", name: "Core", sensorType: "Load", value: 42 }] })
    );
    vi.stubGlobal("fetch", fetchMock);
    delete process.env.NEXT_PUBLIC_SENSOR_URL;

    const res = await fetchSensors();
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe(`${DEFAULT_BASE}/api/sensors`);
    expect(res.sensors[0].value).toBe(42);
  });

  it("非 2xx 响应抛出带状态码的错误", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as Response));
    await expect(fetchSensors()).rejects.toThrow("传感器服务返回 503");
  });

  it("fetch 本身拒绝时异常向上传播", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }));
    await expect(fetchSensors()).rejects.toThrow("Failed to fetch");
  });
});

describe("normalizeSensorsResponse", () => {
  it("保留标准响应并过滤坏条目", () => {
    const normalized = normalizeSensorsResponse({
      updatedAt: "2026-12-21T10:00:00Z",
      sensors: [
        { hardware: "CPU", hardwareType: "CPU", name: "Package", sensorType: "Temperature", value: 45, unit: "°C" },
        { hardware: "CPU", name: "Broken" },
        null,
      ],
    });

    expect(normalized.updatedAt).toBe("2026-12-21T10:00:00Z");
    expect(normalized.sensors).toHaveLength(1);
    expect(normalized.sensors[0]).toMatchObject({ name: "Package", value: 45 });
  });

  it("兼容旧版扁平字段，不让 sensors 缺失直接抛 TypeError", () => {
    const normalized = normalizeSensorsResponse({
      cpu_temp: 48,
      gpu_temp: 41,
      cpu_fan: 1200,
      gpu_fan: 960,
    });

    expect(normalized.sensors).toHaveLength(4);
    expect(normalized.sensors.map((sensor) => sensor.name)).toContain("CPU 温度");
    expect(normalized.sensors.map((sensor) => sensor.name)).toContain("GPU 风扇");
  });

  it("空值或未知对象返回安全空响应", () => {
    expect(normalizeSensorsResponse(null)).toEqual({ updatedAt: "", sensors: [] });
    expect(normalizeSensorsResponse({ sensors: "bad" })).toEqual({ updatedAt: "", sensors: [] });
  });
});
