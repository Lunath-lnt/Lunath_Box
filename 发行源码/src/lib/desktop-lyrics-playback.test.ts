import { describe, expect, it } from "vitest";
import { buildDesktopLyricsPlaybackEvents } from "./desktop-lyrics-playback";

describe("桌面歌词播放状态快照", () => {
  it("暂停时保留精确到秒以下的音频位置并同步暂停态", () => {
    expect(
      buildDesktopLyricsPlaybackEvents({
        currentTime: 83.427,
        isPlaying: false,
        playMode: "list",
        volume: 0.65,
      }),
    ).toEqual({
      time: { currentTime: 83.427, isPlaying: false },
      state: { isPlaying: false, playMode: "list", volume: 0.65 },
    });
  });

  it("恢复播放时同时携带真实位置和播放态，避免副窗口从旧点继续漂移", () => {
    expect(
      buildDesktopLyricsPlaybackEvents({
        currentTime: 95.125,
        isPlaying: true,
        playMode: "one",
        volume: 1,
      }),
    ).toEqual({
      time: { currentTime: 95.125, isPlaying: true },
      state: { isPlaying: true, playMode: "one", volume: 1 },
    });
  });

  it("非法时间归零、音量钳制到 0-1", () => {
    const negative = buildDesktopLyricsPlaybackEvents({
      currentTime: -4,
      isPlaying: false,
      playMode: "shuffle",
      volume: 2,
    });
    expect(negative.time.currentTime).toBe(0);
    expect(negative.state.volume).toBe(1);

    const invalid = buildDesktopLyricsPlaybackEvents({
      currentTime: Number.NaN,
      isPlaying: false,
      playMode: "heartbeat",
      volume: Number.NEGATIVE_INFINITY,
    });
    expect(invalid.time.currentTime).toBe(0);
    expect(invalid.state.volume).toBe(0);
  });
});
