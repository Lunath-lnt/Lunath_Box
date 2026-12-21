import type { PlayMode } from "@/types/music";

export interface DesktopLyricsPlaybackInput {
  currentTime: number | null | undefined;
  isPlaying: boolean;
  playMode: PlayMode;
  volume: number;
}

export interface DesktopLyricsTimeEvent {
  currentTime: number;
  isPlaying: boolean;
}

export interface DesktopLyricsStateEvent {
  isPlaying: boolean;
  playMode: PlayMode;
  volume: number;
}

export function buildDesktopLyricsPlaybackEvents(
  input: DesktopLyricsPlaybackInput,
): {
  time: DesktopLyricsTimeEvent;
  state: DesktopLyricsStateEvent;
} {
  const rawTime = input.currentTime;
  const currentTime =
    typeof rawTime === "number" && Number.isFinite(rawTime) && rawTime > 0
      ? rawTime
      : 0;
  const rawVolume = input.volume;
  const volume =
    typeof rawVolume === "number" && Number.isFinite(rawVolume)
      ? Math.min(1, Math.max(0, rawVolume))
      : 0;

  return {
    time: {
      currentTime,
      isPlaying: input.isPlaying,
    },
    state: {
      isPlaying: input.isPlaying,
      playMode: input.playMode,
      volume,
    },
  };
}
