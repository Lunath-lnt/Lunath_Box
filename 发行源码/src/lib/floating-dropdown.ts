export type FloatingDropdownDirection = "up" | "down" | "auto";

export interface FloatingDropdownTriggerRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

export interface FloatingDropdownPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  opensUp: boolean;
}

export function computeFloatingDropdownPosition(input: {
  trigger: FloatingDropdownTriggerRect;
  viewportWidth: number;
  viewportHeight: number;
  direction: FloatingDropdownDirection;
  padding?: number;
  gap?: number;
  minWidth?: number;
  preferredMaxHeight?: number;
}): FloatingDropdownPosition {
  const padding = Math.max(0, input.padding ?? 8);
  const gap = Math.max(0, input.gap ?? 6);
  const minWidth = Math.max(0, input.minWidth ?? 220);
  const preferredMaxHeight = Math.max(48, input.preferredMaxHeight ?? 420);
  const viewportWidth = Math.max(1, input.viewportWidth);
  const viewportHeight = Math.max(1, input.viewportHeight);
  const usableWidth = Math.max(1, viewportWidth - padding * 2);
  const usableHeight = Math.max(1, viewportHeight - padding * 2);

  const below = Math.max(
    0,
    viewportHeight - input.trigger.bottom - padding - gap,
  );
  const above = Math.max(0, input.trigger.top - padding - gap);
  const preferUpThreshold = Math.min(preferredMaxHeight, 220);
  const opensUp =
    input.direction === "up" ||
    (input.direction === "auto" &&
      below < preferUpThreshold &&
      above > below);
  const availableHeight = opensUp ? above : below;

  const width = Math.min(
    usableWidth,
    Math.max(input.trigger.width, Math.min(minWidth, usableWidth)),
  );
  const maxHeight = Math.max(
    1,
    Math.min(preferredMaxHeight, availableHeight, usableHeight),
  );
  const rawTop = opensUp
    ? input.trigger.top - gap - maxHeight
    : input.trigger.bottom + gap;
  const top = Math.max(
    padding,
    Math.min(rawTop, viewportHeight - padding - maxHeight),
  );
  const left = Math.max(
    padding,
    Math.min(input.trigger.left, viewportWidth - padding - width),
  );

  return { top, left, width, maxHeight, opensUp };
}
