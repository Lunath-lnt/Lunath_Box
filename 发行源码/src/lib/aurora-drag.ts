export const AURORA_DRAG = Object.freeze({
  longPressMs: 280,
  moveCancelPx: 10,
  lensWidth: 224,
  lensHeight: 82,
  lensPadding: 6,
  lensViewportHeight: 70,
  loupeScale: 1.34,
  loupeRowWidth: 158,
  gapFromRail: 10,
  viewportEdge: 12,
});

export interface AuroraDragSlot {
  path: string;
  top: number;
  height: number;
  center: number;
}

export function nearestDragSlot(slots: readonly AuroraDragSlot[], pointerY: number): AuroraDragSlot | null {
  if (slots.length === 0) return null;
  const first = slots[0];
  const last = slots[slots.length - 1];
  const y = Math.max(first.center, Math.min(last.center, pointerY));
  let target = first;
  let best = Number.POSITIVE_INFINITY;
  for (const slot of slots) {
    const distance = Math.abs(slot.center - y);
    if (distance < best) {
      best = distance;
      target = slot;
    }
  }
  return target;
}

/** CSS applies scale first, then this unscaled translation, centering the chosen row in the capsule. */
export function loupeStageOffset(
  slots: readonly AuroraDragSlot[],
  targetPath: string,
  options: { viewportHeight?: number; scale?: number } = {},
): number {
  const target = slots.find((slot) => slot.path === targetPath);
  if (!target) return 0;
  const viewportHeight = options.viewportHeight ?? AURORA_DRAG.lensViewportHeight;
  const scale = options.scale ?? AURORA_DRAG.loupeScale;
  return viewportHeight / 2 - target.center * scale;
}

export function clampFloatingCoordinate(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

export function placeAuroraLoupe({
  railRight,
  pointerY,
  viewportWidth,
  viewportHeight,
}: {
  railRight: number;
  pointerY: number;
  viewportWidth: number;
  viewportHeight: number;
}): { left: number; top: number } {
  const edge = AURORA_DRAG.viewportEdge;
  return {
    left: clampFloatingCoordinate(
      railRight + AURORA_DRAG.gapFromRail,
      edge,
      viewportWidth - AURORA_DRAG.lensWidth - edge,
    ),
    top: clampFloatingCoordinate(
      pointerY - AURORA_DRAG.lensHeight / 2,
      edge,
      viewportHeight - AURORA_DRAG.lensHeight - edge,
    ),
  };
}
