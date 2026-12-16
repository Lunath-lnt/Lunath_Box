/**
 * 文件选择器支持的常见视频封装。能否直接播放由后端探测真实编码决定，
 * 不能只凭扩展名判断（MP4 也可能装 WebView2 不支持的编码）。
 */
export const WALLPAPER_VIDEO_EXTENSIONS = [
  "mp4",
  "webm",
  "mkv",
  "mov",
  "avi",
  "wmv",
  "flv",
  "m4v",
  "ts",
  "m2ts",
  "mts",
  "vob",
  "mpg",
  "mpeg",
  "3gp",
  "3g2",
  "asf",
  "rm",
  "rmvb",
] as const;

export type WallpaperVideoExtension = (typeof WALLPAPER_VIDEO_EXTENSIONS)[number];

export function isSupportedWallpaperVideo(path: string): boolean {
  const fileName = path.split(/[\\/]/).pop() ?? "";
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return false;
  const extension = fileName.slice(dot + 1).toLowerCase();
  return (WALLPAPER_VIDEO_EXTENSIONS as readonly string[]).includes(extension);
}
