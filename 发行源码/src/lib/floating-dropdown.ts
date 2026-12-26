export type FloatingDropdownDirection = "up" | "down" | "auto";

export interface FloatingDropdownTriggerRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

export interface FloatingDropdownPosition {
  /** 向下展开时的 fixed top（px）；向上展开时菜单使用 bottom 锚定，调用方应忽略 top。 */
  top: number;
  /** 向上展开时的 fixed bottom（px）：让菜单底边紧贴触发框顶边上方 gap 处，不随菜单最大高度漂移。 */
  bottom?: number;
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
  itemCount?: number;
  itemHeight?: number;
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
  // 按实际选项数估算菜单所需高度：3 个选项约 136px，不再被写死的 220px 阈值误判为“下方放不下”。
  const estimatedHeight =
    input.itemCount && input.itemCount > 0
      ? Math.min(preferredMaxHeight, input.itemCount * (input.itemHeight ?? 40) + 16)
      : 220;
  const opensUp =
    input.direction === "up" ||
    (input.direction === "auto" &&
      below < estimatedHeight &&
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
  // 向上展开绝不按 maxHeight 推 top（内容短于 maxHeight 时菜单会飞到半空），
  // 改为返回 bottom 锚点：菜单底边固定在 trigger.top - gap。
  const bottom = opensUp ? viewportHeight - input.trigger.top + gap : undefined;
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

  return { top, bottom, left, width, maxHeight, opensUp };
}
