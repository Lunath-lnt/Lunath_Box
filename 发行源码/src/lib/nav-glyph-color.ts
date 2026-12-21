/**
 * 线性导航图标统一吃主题色；位于实心主题色胶囊内时改用高对比前景色。
 * 品牌位图不是单色矢量，返回 undefined 让它保持原始品牌配色。
 */
export function resolveNavGlyphColor(
  hasVectorIcon: boolean,
  active: boolean,
  accent: string | undefined,
  onAccent?: string,
): string | undefined {
  if (!hasVectorIcon) return undefined;
  if (accent === undefined) return undefined;
  return active && onAccent ? onAccent : accent;
}
