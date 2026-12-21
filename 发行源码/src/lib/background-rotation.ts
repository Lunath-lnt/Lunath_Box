export const MIN_ROTATION_SECONDS = 1;
export const MAX_ROTATION_SECONDS = 3600;

export function backgroundRotationIntervalMs(seconds: number): number {
  const safe = Number.isFinite(seconds) ? Math.round(seconds) : 10;
  return Math.max(MIN_ROTATION_SECONDS, Math.min(MAX_ROTATION_SECONDS, safe)) * 1000;
}

/**
 * 预设壁纸只有在没有托管壁纸盖住它时才可见。
 * 托管层由管理端下发，用户未主动选择背景时优先展示；两套轮播不能同时运行。
 */
export function isPresetBackgroundVisible(
  mode: string,
  userChoseOwnBackground: boolean,
  managedUrlCount: number,
): boolean {
  if (mode !== "preset") return false;
  return userChoseOwnBackground || managedUrlCount <= 0;
}

export function shouldRunPresetCarousel(
  mode: string,
  carouselEnabled: boolean,
  userChoseOwnBackground: boolean,
  managedUrlCount: number,
): boolean {
  return (
    carouselEnabled &&
    isPresetBackgroundVisible(mode, userChoseOwnBackground, managedUrlCount)
  );
}

export interface BackgroundRotationOptions {
  enabled: boolean;
  intervalMs: number;
  isHidden: () => boolean;
  onTick: () => void;
}

/** 启动唯一一组背景轮播计时器；隐藏/托盘期间不推进，关闭时返回空清理函数。 */
export function startBackgroundRotation({
  enabled,
  intervalMs,
  isHidden,
  onTick,
}: BackgroundRotationOptions): () => void {
  if (!enabled) return () => {};
  const safeInterval = Math.max(1000, Math.round(intervalMs));
  const timer = setInterval(() => {
    if (!isHidden()) onTick();
  }, safeInterval);
  return () => clearInterval(timer);
}
