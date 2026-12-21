import { describe, expect, it } from "vitest";
import { computeFloatingDropdownPosition } from "./floating-dropdown";

describe("浮层下拉框定位", () => {
  it("窄触发器和窄视口下仍保证可读宽度且不越出屏幕", () => {
    const position = computeFloatingDropdownPosition({
      trigger: { top: 100, bottom: 138, left: 560, width: 72 },
      viewportWidth: 640,
      viewportHeight: 720,
      direction: "auto",
    });

    expect(position.width).toBe(220);
    expect(position.left).toBe(412);
    expect(position.left + position.width).toBe(632);
    expect(position.left).toBeGreaterThanOrEqual(8);
  });

  it("极窄视口下菜单宽度收缩到可用区域", () => {
    const position = computeFloatingDropdownPosition({
      trigger: { top: 40, bottom: 78, left: 12, width: 96 },
      viewportWidth: 180,
      viewportHeight: 320,
      direction: "auto",
    });

    expect(position.width).toBe(164);
    expect(position.left).toBe(8);
    expect(position.left + position.width).toBe(172);
  });

  it("下方空间不足且上方更宽裕时向上展开", () => {
    const position = computeFloatingDropdownPosition({
      trigger: { top: 590, bottom: 628, left: 100, width: 240 },
      viewportWidth: 900,
      viewportHeight: 650,
      direction: "auto",
    });

    expect(position.opensUp).toBe(true);
    expect(position.maxHeight).toBeGreaterThan(48);
    expect(position.top).toBeGreaterThanOrEqual(8);
    expect(position.top + position.maxHeight).toBeLessThanOrEqual(585);
  });

  it("小高度视口限制菜单高度且始终留在安全区内", () => {
    const position = computeFloatingDropdownPosition({
      trigger: { top: 100, bottom: 138, left: 20, width: 200 },
      viewportWidth: 600,
      viewportHeight: 160,
      direction: "down",
    });

    expect(position.opensUp).toBe(false);
    expect(position.top).toBeGreaterThanOrEqual(8);
    expect(position.top + position.maxHeight).toBeLessThanOrEqual(152);
  });
});
