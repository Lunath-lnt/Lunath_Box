import { describe, expect, it } from "vitest";
import { decideEdgeSwipe, EDGE_SWIPE_ZONE_PX } from "@/hooks/use-edge-swipe-nav";

const base = { viewportWidth: 1280, durationMs: 300, deltaY: 0 };

describe("边缘滑动导航判定", () => {
  it("左边缘起滑右滑 → next（前进）", () => {
    expect(decideEdgeSwipe({ ...base, startX: 10, deltaX: 90, deltaY: 5 })).toBe("next");
    expect(decideEdgeSwipe({ ...base, startX: EDGE_SWIPE_ZONE_PX, deltaX: 70 })).toBe("next");
  });

  it("右边缘起滑左滑 → prev（返回）", () => {
    expect(decideEdgeSwipe({ ...base, startX: 1270, deltaX: -90, deltaY: 5 })).toBe("prev");
    expect(decideEdgeSwipe({ ...base, startX: 1280 - EDGE_SWIPE_ZONE_PX, deltaX: -70 })).toBe("prev");
  });

  it("非边缘起滑忽略", () => {
    expect(decideEdgeSwipe({ ...base, startX: 200, deltaX: 100 })).toBeNull();
    expect(decideEdgeSwipe({ ...base, startX: 1000, deltaX: -100 })).toBeNull();
  });

  it("水平位移不足阈值忽略", () => {
    expect(decideEdgeSwipe({ ...base, startX: 8, deltaX: 40 })).toBeNull();
  });

  it("斜向滚动（垂直位移占优）忽略", () => {
    // deltaX=90 但 deltaY=70：90 <= 1.5*70=105 → 忽略
    expect(decideEdgeSwipe({ ...base, startX: 8, deltaX: 90, deltaY: 70 })).toBeNull();
    // 水平占优才放行
    expect(decideEdgeSwipe({ ...base, startX: 8, deltaX: 90, deltaY: 20 })).toBe("next");
  });

  it("慢速拖拽（超过 1000ms）忽略", () => {
    expect(decideEdgeSwipe({ ...base, startX: 8, deltaX: 100, durationMs: 1200 })).toBeNull();
  });

  it("方向不匹配：左边缘左滑 / 右边缘右滑忽略", () => {
    expect(decideEdgeSwipe({ ...base, startX: 8, deltaX: -100 })).toBeNull();
    expect(decideEdgeSwipe({ ...base, startX: 1272, deltaX: 100 })).toBeNull();
  });
});
