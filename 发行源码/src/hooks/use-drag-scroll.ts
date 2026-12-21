import { useEffect, useRef } from "react";

const BLOCKED_TARGET_SELECTOR =
  "button, a, input, textarea, select, [role='button'], [role='slider'], [data-drag-scroll-ignore]";

export function computeDragScrollTop(
  startScrollTop: number,
  startY: number,
  currentY: number,
  maxScrollTop: number,
): number {
  return Math.max(0, Math.min(maxScrollTop, startScrollTop - (currentY - startY)));
}

/**
 * 鼠标按住列表空白/行区域拖动滚动。触摸设备继续走原生触控滚动；
 * 按钮、链接、输入框和显式标记的拖拽把手不会触发列表拖动。
 */
export function useDragScroll<T extends HTMLElement>() {
  const ref = useRef<T>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let pointerId = -1;
    let startY = 0;
    let startScrollTop = 0;
    let active = false;
    let dragging = false;
    let suppressClick = false;
    let resetTimer: ReturnType<typeof setTimeout> | null = null;

    const isBlockedTarget = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest(BLOCKED_TARGET_SELECTOR));

    const onPointerDown = (event: PointerEvent) => {
      if (
        event.pointerType !== "mouse" ||
        event.button !== 0 ||
        isBlockedTarget(event.target) ||
        el.scrollHeight <= el.clientHeight
      ) {
        return;
      }
      pointerId = event.pointerId;
      startY = event.clientY;
      startScrollTop = el.scrollTop;
      active = true;
      dragging = false;
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!active || event.pointerId !== pointerId) return;
      const delta = event.clientY - startY;
      if (!dragging && Math.abs(delta) < 5) return;
      if (!dragging) {
        dragging = true;
        document.body.style.userSelect = "none";
      }
      const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      const next = computeDragScrollTop(startScrollTop, startY, event.clientY, maxScrollTop);
      if (next !== el.scrollTop) el.scrollTop = next;
      event.preventDefault();
    };

    const finish = (event?: PointerEvent) => {
      if (event && event.pointerId !== pointerId) return;
      if (dragging) {
        suppressClick = true;
        if (resetTimer) clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
          suppressClick = false;
          resetTimer = null;
        }, 0);
      }
      document.body.style.userSelect = "";
      active = false;
      dragging = false;
      pointerId = -1;
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    el.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    el.addEventListener("click", onClickCapture, true);

    return () => {
      if (resetTimer) clearTimeout(resetTimer);
      document.body.style.userSelect = "";
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      el.removeEventListener("click", onClickCapture, true);
    };
  }, []);

  return ref;
}
