export function songRequestKey(song: { provider: string; id: string } | null): string {
  return song ? `${song.provider}:${song.id}` : "";
}

export function isCurrentQualitySwitch(
  requestSeq: number,
  currentSeq: number,
  requestedSongKey: string,
  currentSongKey: string,
  sameAudioElement: boolean,
): boolean {
  return (
    requestSeq === currentSeq &&
    sameAudioElement &&
    requestedSongKey !== "" &&
    requestedSongKey === currentSongKey
  );
}

export function planQualityResume(input: {
  storeIsPlaying: boolean;
  audioPaused: boolean;
  audioEnded: boolean;
  currentTime: number;
  duration: number;
}): { shouldResume: boolean; resumeAt: number } {
  const rawTime =
    Number.isFinite(input.currentTime) && input.currentTime > 0
      ? input.currentTime
      : 0;
  const resumeAt =
    Number.isFinite(input.duration) && input.duration > 0
      ? Math.min(rawTime, input.duration)
      : rawTime;
  return {
    shouldResume: input.storeIsPlaying && !input.audioPaused && !input.audioEnded,
    resumeAt,
  };
}
