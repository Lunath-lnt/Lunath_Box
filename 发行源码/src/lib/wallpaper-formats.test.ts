import { describe, expect, it } from "vitest";
import {
  isSupportedWallpaperVideo,
  WALLPAPER_VIDEO_EXTENSIONS,
} from "./wallpaper-formats";

describe("wallpaper video formats", () => {
  it("accepts common video containers, including formats WebView2 cannot decode", () => {
    const required = [
      "mp4", "webm", "mkv", "mov", "avi", "wmv", "flv", "m4v",
      "ts", "m2ts", "mts", "vob", "mpg", "mpeg", "3gp", "3g2",
      "asf", "rm", "rmvb",
    ] as const;
    expect(required.every((extension) => (WALLPAPER_VIDEO_EXTENSIONS as readonly string[]).includes(extension))).toBe(true);
    for (const extension of required) {
      expect(isSupportedWallpaperVideo(`C:\\Media\\clip.${extension}`)).toBe(true);
      expect(isSupportedWallpaperVideo(`C:\\Media\\clip.${extension.toUpperCase()}`)).toBe(true);
    }
  });

  it("handles dots in directory names without treating them as extensions", () => {
    expect(isSupportedWallpaperVideo("D:\\wallpapers\\my.video\\final.RMVB")).toBe(true);
    expect(isSupportedWallpaperVideo("D:\\wallpapers\\my.video\\README")).toBe(false);
    expect(isSupportedWallpaperVideo("D:\\wallpapers\\cover.jpg")).toBe(false);
    expect(isSupportedWallpaperVideo("")).toBe(false);
  });
});
