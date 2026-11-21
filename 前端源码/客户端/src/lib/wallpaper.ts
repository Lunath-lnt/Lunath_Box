import { invoke } from "@tauri-apps/api/core";

/** 性能策略动作：保持运行 / 暂停 / 停止（停止会释放解码器，比暂停更省） */
export type PolicyAction = "keep" | "pause" | "stop";

/** 桌面动态壁纸设置（与 Rust 侧 WallpaperSettings 一一对应，camelCase） */
export interface WallpaperSettings {
  enabled: boolean;
  videoPath: string;
  /** 0 = 跟随原始帧率（性能最好，走 video 元素直出） */
  fpsCap: number;
  muted: boolean;
  volume: number;
  fitMode: "cover" | "contain" | "fill";
  autostartWithApp: boolean;
  keepAfterMainExit: boolean;
  policyBattery: PolicyAction;
  policyLocked: PolicyAction;
  policyFullscreen: PolicyAction;
  policyAudio: PolicyAction;
  lowPower: boolean;
  hardwareAccel: boolean;
  lastExportDir: string;
}

export interface WallpaperSystemState {
  onBattery: boolean;
  sessionLocked: boolean;
  fullscreenApp: boolean;
  audioPlaying: boolean;
}

export const DEFAULT_WALLPAPER_SETTINGS: WallpaperSettings = {
  enabled: false,
  videoPath: "",
  fpsCap: 0,
  muted: true,
  volume: 0.6,
  fitMode: "cover",
  autostartWithApp: false,
  keepAfterMainExit: false,
  policyBattery: "pause",
  policyLocked: "pause",
  policyFullscreen: "pause",
  policyAudio: "keep",
  lowPower: false,
  hardwareAccel: true,
  lastExportDir: "",
};

export function getWallpaperSettings(): Promise<WallpaperSettings> {
  return invoke<WallpaperSettings>("wallpaper_get_settings");
}

export function saveWallpaperSettings(settings: WallpaperSettings): Promise<void> {
  return invoke("wallpaper_save_settings", { settings });
}

export interface PreparedWallpaperVideo {
  /** 原视频或受控缓存中兼容 MP4 的绝对路径。 */
  videoPath: string;
  converted: boolean;
  cached: boolean;
}

/** 探测真实编码；不兼容时调用本机 FFmpeg 转为缓存 MP4。 */
export function prepareWallpaperVideo(path: string, force = false): Promise<PreparedWallpaperVideo> {
  return invoke("wallpaper_prepare_video", force ? { path, force } : { path });
}

/** 取消当前准备任务；不会删除源视频或已完成的缓存。 */
export function cancelWallpaperVideoPreparation(): Promise<void> {
  return invoke("wallpaper_cancel_video_preparation");
}

/** 取消导出并清理半截输出文件。 */
export function abortWallpaperExport(): Promise<void> {
  return invoke("wallpaper_export_abort");
}

/** 保持现有页面的字符串返回接口，但在保存/预览前完成兼容处理。 */
export async function pickWallpaperVideo(): Promise<string> {
  const path = await invoke<string>("wallpaper_pick_video");
  return (await prepareWallpaperVideo(path)).videoPath;
}

export function openWallpaperEngine(): Promise<void> {
  return invoke("wallpaper_open_engine");
}

export function closeWallpaperEngine(): Promise<void> {
  return invoke("wallpaper_close_engine");
}

export function isWallpaperEngineRunning(): Promise<boolean> {
  return invoke<boolean>("wallpaper_engine_running");
}

/** 引擎窗口首帧就绪：显示窗口并贴到桌面底层 */
export function wallpaperWindowReady(): Promise<void> {
  return invoke("wallpaper_window_ready");
}

export function getWallpaperSystemState(): Promise<WallpaperSystemState> {
  return invoke<WallpaperSystemState>("wallpaper_system_state");
}

/** 按优先级把系统状态翻译成一个动作：熄屏 > 全屏 > 电池 > 有声音 */
export function decidePolicyAction(
  state: WallpaperSystemState,
  settings: WallpaperSettings
): PolicyAction {
  if (state.sessionLocked && settings.policyLocked !== "keep") return settings.policyLocked;
  if (state.fullscreenApp && settings.policyFullscreen !== "keep") return settings.policyFullscreen;
  if (state.onBattery && settings.policyBattery !== "keep") return settings.policyBattery;
  if (state.audioPlaying && settings.policyAudio !== "keep") return settings.policyAudio;
  return "keep";
}

/** 低功耗档把帧率压到 30 以内（0 表示跟随原始，也按 30 处理） */
export function effectiveFpsCap(settings: WallpaperSettings): number {
  if (!settings.lowPower) return settings.fpsCap;
  return Math.min(settings.fpsCap > 0 ? settings.fpsCap : 30, 30);
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return v.toFixed(i === 0 ? 0 : 1) + " " + units[i];
}
