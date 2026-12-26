import { describe, expect, it } from "vitest";
import {
  EDGE_SWIPE_THRESHOLD_X,
  EDGE_SWIPE_ZONE_PX,
  decideEdgeSwipe,
  isEdgeSwipeExcludedTarget,
} from "./use-edge-swipe-nav";

function fakeTarget(tagName: string, closestResult: unknown = null): EventTarget {
  return { tagName, closest: () => closestResult } as unknown as EventTarget;
}

describe("边缘滑动导航真实判定与排除区域", () => {
  it("左边缘阈值内右滑超过阈值判为 next，非边缘/超时不触发", () => {
    expect(decideEdgeSwipe({ startX: 10, deltaX: 90, deltaY: 5, durationMs: 220, viewportWidth: 1200 })).toBe("next");
    expect(decideEdgeSwipe({ startX: EDGE_SWIPE_ZONE_PX + 40, deltaX: 90, deltaY: 5, durationMs: 220, viewportWidth: 1200 })).toBeNull();
    expect(decideEdgeSwipe({ startX: 10, deltaX: EDGE_SWIPE_THRESHOLD_X - 5, deltaY: 0, durationMs: 200, viewportWidth: 1200 })).toBeNull();
    expect(decideEdgeSwipe({ startX: 10, deltaX: 90, deltaY: 5, durationMs: 2000, viewportWidth: 1200 })).toBeNull();
  });

  it("右边缘左滑判为 prev，纵向滚动占优不误触发", () => {
    expect(decideEdgeSwipe({ startX: 1190, deltaX: -90, deltaY: -4, durationMs: 200, viewportWidth: 1200 })).toBe("prev");
    expect(decideEdgeSwipe({ startX: 1190, deltaX: -90, deltaY: -90, durationMs: 200, viewportWidth: 1200 })).toBeNull();
  });

  it("输入框、文本域、选择框、按钮、滑块区域不触发，普通容器正常跟踪", () => {
    for (const tag of ["INPUT", "TEXTAREA", "SELECT", "BUTTON"]) {
      expect(isEdgeSwipeExcludedTarget(fakeTarget(tag, { tag }))).toBe(true);
    }
    expect(isEdgeSwipeExcludedTarget(fakeTarget("DIV", { role: "slider" }))).toBe(true);
    expect(isEdgeSwipeExcludedTarget(fakeTarget("DIV", null))).toBe(false);
  });
});
