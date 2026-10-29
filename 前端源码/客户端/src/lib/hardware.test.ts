import { describe, it, expect, vi, beforeEach } from "vitest";

// hardware.ts 只把 get_hardware 命令薄封装成 getHardwareInfo；解析/格式化在后端。
// 这里 mock @tauri-apps/api/core，校验命令契约与返回值透传，不真调 Tauri。
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { GpuVendor, getHardwareInfo, type HardwareInfo } from "./hardware";

const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  invokeMock.mockReset();
});

describe("GpuVendor 枚举（与后端序列化字符串的契约）", () => {
  it("四个档位的字符串值固定", () => {
    expect(GpuVendor.NVIDIA).toBe("NVIDIA");
    expect(GpuVendor.AMD).toBe("AMD");
    expect(GpuVendor.Intel).toBe("Intel");
    expect(GpuVendor.Unknown).toBe("Unknown");
  });

  it("仅含四个成员（避免后端新增未同步）", () => {
    const values = Object.values(GpuVendor);
    expect(values).toHaveLength(4);
    expect(new Set(values)).toEqual(new Set(["NVIDIA", "AMD", "Intel", "Unknown"]));
  });
});

describe("getHardwareInfo", () => {
  const sample = {
    cpu: { name: "Test CPU", manufacturer: "Intel", cores: 8, threads: 16 },
    gpu: [],
    memory: [],
    motherboard: {},
    disk: [],
    sound_card: [],
    network_card: [],
    monitor: [],
  } as unknown as HardwareInfo;

  it("以命令名 get_hardware 调用一次 invoke", async () => {
    invokeMock.mockResolvedValue(sample);
    await getHardwareInfo();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("get_hardware");
  });

  it("原样透传后端结果（同一引用，不做克隆/改写）", async () => {
    invokeMock.mockResolvedValue(sample);
    const info = await getHardwareInfo();
    expect(info).toBe(sample);
    expect(info.cpu.name).toBe("Test CPU");
    expect(info.cpu.cores).toBe(8);
  });

  it("invoke 拒绝时异常向外抛出，不被吞掉", async () => {
    invokeMock.mockRejectedValue(new Error("tauri 调用失败"));
    await expect(getHardwareInfo()).rejects.toThrow("tauri 调用失败");
  });
});