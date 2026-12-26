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

  it("少量选项下方空间足够时向下紧贴触发框，不误判为向上展开（回归：选择文件弹窗菜单飞到标题）", () => {
    // 复刻用户截图场景：3 个选项，触发框在视口中下部，下方约 262px 空间（足够 136px 菜单）
    const position = computeFloatingDropdownPosition({
      trigger: { top: 674, bottom: 714, left: 450, width: 280 },
      viewportWidth: 1452,
      viewportHeight: 990,
      direction: "auto",
      itemCount: 3,
    });

    expect(position.opensUp).toBe(false);
    expect(position.top).toBe(714 + 6);
    expect(position.bottom).toBeUndefined();
  });

  it("向上展开时使用 bottom 锚定触发框顶边，菜单底边紧贴触发框而不是按 maxHeight 推顶边飞上天", () => {
    const position = computeFloatingDropdownPosition({
      trigger: { top: 590, bottom: 630, left: 100, width: 240 },
      viewportWidth: 900,
      viewportHeight: 650,
      direction: "auto",
      itemCount: 3,
      preferredMaxHeight: 420,
    });

    expect(position.opensUp).toBe(true);
    // 菜单底边距离视口底部的距离 => 视口坐标系下菜单底边恰好是 trigger.top - gap (584)
    expect(position.bottom).toBeDefined();
    expect(650 - (position.bottom as number)).toBe(590 - 6);
    expect(position.maxHeight).toBeLessThanOrEqual(590 - 8 - 6);
  });
});
