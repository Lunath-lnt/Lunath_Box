/**
 * 硬件指标数值兜底：瞬时读取失败 / NaN / Infinity 时保留上一次有效值，避免顶部数字闪烁。
 *
 * @param next 当前读到的指标值（可能为 null / NaN / Infinity）
 * @param prev 上一次有效值（可能为 null）
 * @returns next 为有限数则返回 next，否则回退到 prev。
 */
export function pickValidMetric(
  next: number | null | undefined,
  prev: number | null | undefined
): number | null {
  if (next === null || next === undefined || !Number.isFinite(next)) {
    return prev ?? null;
  }
  return next;
}

/**
 * 传感器温度有效性判定：0 / 1 度（开机未就绪或驱动占位）、负温、NaN/Infinity 及超量程高温（>125°C）
 * 均视为无效读数，不能当作真实温度参与评分或显示为 "0°C"。
 */
export function isValidSensorTemp(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 1 && value <= 125;
}

/** 将任意来源的温度值归一化为有效温度或 null（不伪造 0°C）。 */
export function normalizeSensorTemp(value: unknown): number | null {
  return typeof value === "number" && isValidSensorTemp(value) ? value : null;
}

/** 温度采样专用兜底：本次温度无效时保留上一次有效温度，避免瞬间跳 0°C 假值。 */
export function pickSensorTempMetric(
  next: number | null | undefined,
  prev: number | null | undefined,
): number | null {
  if (isValidSensorTemp(next)) return next;
  if (isValidSensorTemp(prev)) return prev ?? null;
  return null;
}
