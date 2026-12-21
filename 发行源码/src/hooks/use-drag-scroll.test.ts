import { describe, expect, it } from "vitest";
import { computeDragScrollTop } from "./use-drag-scroll";

describe("列表拖拽滚动计算", () => {
  it("向上拖动时增加滚动位置，向下拖动时减小滚动位置", () => {
    expect(computeDragScrollTop(100, 300, 260, 500)).toBe(140);
    expect(computeDragScrollTop(100, 300, 340, 500)).toBe(60);
  });

  it("结果始终限制在可滚动范围内", () => {
    expect(computeDragScrollTop(40, 300, 360, 500)).toBe(0);
    expect(computeDragScrollTop(480, 300, 100, 500)).toBe(500);
  });
});
