import { describe, it, expect } from "vitest";
import {
  hexToRgba,
  getContrastColor,
  isValidHexColor,
  normalizeHexColor,
  hexToHsv,
  hsvToHex,
  hexToRgb01,
} from "./color-utils";

describe("hexToRgba", () => {
  it("六位 hex 转 rgba", () => {
    expect(hexToRgba("#FF0000", 0.5)).toBe("rgba(255,0,0,0.5)");
  });
  it("容忍缺少 # 前缀", () => {
    expect(hexToRgba("00FF00", 1)).toBe("rgba(0,255,0,1)");
  });
});

describe("getContrastColor", () => {
  it("亮色返回深字", () => {
    expect(getContrastColor("#FFFFFF")).toBe("#1a1a1a");
    expect(getContrastColor("#FFFF00")).toBe("#1a1a1a");
  });
  it("暗色返回白字", () => {
    expect(getContrastColor("#000000")).toBe("#ffffff");
    expect(getContrastColor("#4D6BFE")).toBe("#ffffff");
  });
});

describe("isValidHexColor", () => {
  it("接受 6 位与 3 位", () => {
    expect(isValidHexColor("#abcdef")).toBe(true);
    expect(isValidHexColor("#ABC")).toBe(true);
  });
  it("拒绝非法输入", () => {
    expect(isValidHexColor("#abcd")).toBe(false);
    expect(isValidHexColor("abcdef")).toBe(false);
    expect(isValidHexColor("#gggggg")).toBe(false);
    expect(isValidHexColor("")).toBe(false);
  });
});

describe("normalizeHexColor", () => {
  it("三位展开为六位", () => {
    expect(normalizeHexColor("#abc")).toBe("#aabbcc");
  });
  it("已是六位则原样返回", () => {
    expect(normalizeHexColor("#aabbcc")).toBe("#aabbcc");
  });
});

describe("hex 与 hsv 往返", () => {
  it("纯色往返不丢信息", () => {
    for (const hex of ["#ff0000", "#00ff00", "#0000ff", "#ffffff", "#000000"]) {
      const hsv = hexToHsv(hex);
      expect(hsvToHex(hsv.h, hsv.s, hsv.v).toLowerCase()).toBe(hex.toLowerCase());
    }
  });
  it("hexToHsv 数值域正确（s/v 为百分比制 0-100）", () => {
    const { h, s, v } = hexToHsv("#ff0000");
    expect(h).toBeCloseTo(0);
    expect(s).toBeCloseTo(100);
    expect(v).toBeCloseTo(100);
  });
});

describe("hexToRgb01", () => {
  it("输出 0-1 区间三元组", () => {
    expect(hexToRgb01("#808080")).toEqual([128 / 255, 128 / 255, 128 / 255]);
  });
});
