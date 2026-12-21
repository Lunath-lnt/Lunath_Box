import { describe, expect, it } from "vitest";
import { resolveGamutState, resolveHdrState, type ScreenModeSummary } from "./display-overview";

function mode(overrides: Partial<ScreenModeSummary>): ScreenModeSummary {
  return {
    device_name: "\\\\.\\DISPLAY1",
    model: "Test Monitor",
    is_primary: true,
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    refresh_rate: 60,
    ...overrides,
  };
}

describe("显示概览状态判定", () => {
  it("HDR 区分未检测、不支持、可用未开启和已开启", () => {
    expect(resolveHdrState(mode({}))).toBe("unknown");
    expect(resolveHdrState(mode({ hdr_supported: false }))).toBe("unsupported");
    expect(resolveHdrState(mode({ hdr_supported: true, hdr_enabled: false }))).toBe("available");
    expect(resolveHdrState(mode({ hdr_supported: true, hdr_enabled: true }))).toBe("enabled");
  });

  it("广色域区分未检测、标准色域和广色域", () => {
    expect(resolveGamutState(mode({}))).toBe("unknown");
    expect(resolveGamutState(mode({ wide_color_enabled: false }))).toBe("standard");
    expect(resolveGamutState(mode({ wide_color_enabled: true }))).toBe("wide");
  });
});
