import { useEffect, useRef } from "react";

/** 边缘滑动导航方向：prev = 返回上一页，next = 前进到下一页 */
export type EdgeSwipeDirection = "prev" | "next";

export interface EdgeSwipeInput {
  /** 起始触点相对视口左边缘的 X 坐标（px） */
  startX: number;
  /** 触点水平位移（px）；右滑为正，左滑为负 */
  deltaX: number;
  /** 触点垂直位移（px）；下滑为正，上滑为负 */
  deltaY: number;
  /** 手势持续时长（ms） */
  durationMs: number;
  /** 视口宽度（px） */
  viewportWidth: number;
}

/** 起滑边缘宽度（px）：只有贴边起滑才算边缘手势 */
export const EDGE_SWIPE_ZONE_PX = 24;
/** 判定为有效滑动的最小水平位移（px） */
export const EDGE_SWIPE_THRESHOLD_X = 70;
/** 水平位移需达到垂直位移的 1.5 倍以上，斜向滚动忽略 */
export const EDGE_SWIPE_DOMINANCE_RATIO = 1.5;
/** 超过该时长视为慢速拖拽（如滚动），不触发导航 */
export const EDGE_SWIPE_MAX_DURATION_MS = 1000;

/**
 * 边缘滑动判定纯函数：
 * - 左边缘起滑、右滑足够远 → "next"（历史前进）
 * - 右边缘起滑、左滑足够远 → "prev"（历史后退）
 * - 非边缘、位移不足、斜向占优、慢速拖拽 → null
 */
export function decideEdgeSwipe(input: EdgeSwipeInput): EdgeSwipeDirection | null {
  const { startX, deltaX, deltaY, durationMs, viewportWidth } = input;
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return null;
  if (durationMs > EDGE_SWIPE_MAX_DURATION_MS) return null;
  const absX = Math.abs(deltaX);
  if (absX < EDGE_SWIPE_THRESHOLD_X) return null;
  if (absX <= EDGE_SWIPE_DOMINANCE_RATIO * Math.abs(deltaY)) return null;

  const fromLeftEdge = startX <= EDGE_SWIPE_ZONE_PX;
  const fromRightEdge = viewportWidth - startX <= EDGE_SWIPE_ZONE_PX;

  if (fromLeftEdge && deltaX > 0) return "next";
  if (fromRightEdge && deltaX < 0) return "prev";
  return null;
}

/** 判断触点目标是否处于输入框、滑块、按钮等不应触发边缘导航的控件内。 */
export function isEdgeSwipeExcludedTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const node = target as { tagName?: unknown; closest?: (sel: string) => unknown };
  const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
  if (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(tag)) return true;
  if (typeof node.closest === "function") {
    return Boolean(node.closest('input, textarea, select, button, [role="slider"], [data-no-edge-swipe]'));
  }
  return false;
}

/**
 * 挂载边缘滑动导航：在顶层监听 touchstart/touchend，命中边缘手势时回调方向。
 * 不主动改动路由，由回调方（如 navigate(-1)/navigate(1)）决定具体行为。
 */
export function useEdgeSwipeNav(onNavigate: (direction: EdgeSwipeDirection) => void): void {
  const callbackRef = useRef(onNavigate);
  callbackRef.current = onNavigate;

  useEffect(() => {
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let tracking = false;

    const onTouchStart = (event: TouchEvent) => {
      if (isEdgeSwipeExcludedTarget(event.target)) {
        tracking = false;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      tracking = true;
    };

    const onTouchEnd = (event: TouchEvent) => {
      if (!tracking) return;
      tracking = false;
      const touch = event.changedTouches[0];
      if (!touch) return;
      const direction = decideEdgeSwipe({
        startX,
        deltaX: touch.clientX - startX,
        deltaY: touch.clientY - startY,
        durationMs: Date.now() - startTime,
        viewportWidth: typeof window !== "undefined" ? window.innerWidth : 0,
      });
      if (direction) callbackRef.current(direction);
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchend", onTouchEnd);
    };
  }, []);
}
