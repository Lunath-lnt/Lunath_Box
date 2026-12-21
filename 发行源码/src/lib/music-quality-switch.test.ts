import { describe, expect, it } from "vitest";
import {
  isCurrentQualitySwitch,
  planQualityResume,
  songRequestKey,
} from "./music-quality-switch";

describe("音质切换请求一致性", () => {
  it("切歌或新的音质请求会使旧请求失效", () => {
    const song = songRequestKey({ provider: "netease", id: "42" });
    expect(isCurrentQualitySwitch(3, 3, song, song, true)).toBe(true);
    expect(isCurrentQualitySwitch(3, 4, song, song, true)).toBe(false);
    expect(isCurrentQualitySwitch(3, 3, song, song, false)).toBe(false);
    expect(
      isCurrentQualitySwitch(
        3,
        3,
        song,
        songRequestKey({ provider: "netease", id: "43" }),
        true,
      ),
    ).toBe(false);
  });
});

describe("音质切换后的恢复计划", () => {
  it("等待网络期间用户已暂停时不再自动恢复播放", () => {
    expect(
      planQualityResume({
        storeIsPlaying: false,
        audioPaused: true,
        audioEnded: false,
        currentTime: 44.2,
        duration: 180,
      }),
    ).toEqual({ shouldResume: false, resumeAt: 44.2 });
  });

  it("真正播放中的歌曲切音质后从同一位置恢复", () => {
    expect(
      planQualityResume({
        storeIsPlaying: true,
        audioPaused: false,
        audioEnded: false,
        currentTime: 95.75,
        duration: 240,
      }),
    ).toEqual({ shouldResume: true, resumeAt: 95.75 });
  });

  it("非法位置归零并夹在歌曲时长内", () => {
    expect(
      planQualityResume({
        storeIsPlaying: true,
        audioPaused: false,
        audioEnded: false,
        currentTime: 999,
        duration: 180,
      }).resumeAt,
    ).toBe(180);
    expect(
      planQualityResume({
        storeIsPlaying: true,
        audioPaused: false,
        audioEnded: false,
        currentTime: Number.NaN,
        duration: Number.NaN,
      }).resumeAt,
    ).toBe(0);
  });

  it("已经自然结束的音频不会因切音质重新播放", () => {
    expect(
      planQualityResume({
        storeIsPlaying: true,
        audioPaused: true,
        audioEnded: true,
        currentTime: 180,
        duration: 180,
      }).shouldResume,
    ).toBe(false);
  });
});
