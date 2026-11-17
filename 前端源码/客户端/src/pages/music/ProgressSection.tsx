// 自 MusicPage.tsx 拆出：播放进度区域组件
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Box, HStack, Text } from "@chakra-ui/react";
import { useMusicStore } from "@/stores/music-store";
import { rangeSliderSx, sliderBgStyle } from "./shared";
import { ExpandedPlayer } from "./ExpandedPlayer";
import { formatTime } from "./PlayerBar";

// ═══════════════════════════════════════════════
// ProgressSection — 独立的进度条组件
// 自己管理 timeupdate 监听，不触发 ExpandedPlayer 重渲染
// ═══════════════════════════════════════════════
export const ProgressSection = memo(function ProgressSection({
  activeColor,
  subTextColor,
  sliderTrackBg,
  audioRef,
  currentSongId,
}: {
  activeColor: string;
  subTextColor: string;
  sliderTrackBg: string;
  audioRef: HTMLAudioElement | null;
  currentSongId?: string | number;
}) {
  const [localCurrentTime, setLocalCurrentTime] = useState(0);
  const [localDuration, setLocalDuration] = useState(0);
  const isUserSeekingRef = useRef(false);
  const pendingSeekRef = useRef(0);

  // 切歌时重置
  useEffect(() => {
    setLocalCurrentTime(0);
    setLocalDuration(audioRef?.duration && isFinite(audioRef.duration) ? audioRef.duration : 0);
  }, [currentSongId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 监听 audio timeupdate（含挂载时同步当前时间）
  useEffect(() => {
    if (!audioRef) return;
    if (audioRef.duration && isFinite(audioRef.duration)) {
      setLocalDuration(audioRef.duration);
    }
    // 挂载时同步当前时间（修复暂停后收起/展开进度条归零的问题）
    if (!isUserSeekingRef.current) {
      setLocalCurrentTime(audioRef.currentTime);
    }
    const onTimeUpdate = () => {
      if (isUserSeekingRef.current) return;
      setLocalCurrentTime(audioRef.currentTime);
    };
    const onLoadedMetadata = () => {
      if (isFinite(audioRef.duration)) setLocalDuration(audioRef.duration);
    };
    audioRef.addEventListener("timeupdate", onTimeUpdate);
    audioRef.addEventListener("loadedmetadata", onLoadedMetadata);
    return () => {
      audioRef.removeEventListener("timeupdate", onTimeUpdate);
      audioRef.removeEventListener("loadedmetadata", onLoadedMetadata);
    };
  }, [audioRef]);

  const handleSeekDrag = useCallback((v: number) => {
    if (!isUserSeekingRef.current) return;
    pendingSeekRef.current = v;
    setLocalCurrentTime(v);
  }, []);

  const handleSeekCommit = useCallback(() => {
    if (pendingSeekRef.current !== 0 || isUserSeekingRef.current) {
      const targetTime = pendingSeekRef.current;
      useMusicStore.getState().seekTo(targetTime);
      setTimeout(() => {
        isUserSeekingRef.current = false;
        setLocalCurrentTime(targetTime);
      }, 300);
    }
  }, []);

  return (
    <HStack spacing={3} w="100%" maxW="min(37.5rem, 100%)">
      <Text color={subTextColor} fontSize="xs" w="2.8125rem" textAlign="center">
        {formatTime(localCurrentTime)}
      </Text>
      <Box
        as="input"
        type="range"
        min={0}
        max={localDuration || 100}
        step={0.1}
        value={localCurrentTime}
        onMouseDown={() => { isUserSeekingRef.current = true; }}
        onTouchStart={() => { isUserSeekingRef.current = true; }}
        onChange={(e) => handleSeekDrag(parseFloat((e.target as HTMLInputElement).value))}
        onMouseUp={handleSeekCommit}
        onTouchEnd={handleSeekCommit}
        tabIndex={-1}
        aria-hidden="true"
        flex={1}
        style={sliderBgStyle(activeColor, localDuration ? (localCurrentTime / localDuration) * 100 : 0, sliderTrackBg)}
        sx={{
          ...rangeSliderSx,
          "&::-webkit-slider-thumb": { ...rangeSliderSx["&::-webkit-slider-thumb"], background: activeColor },
          "&::-moz-range-thumb": { ...rangeSliderSx["&::-moz-range-thumb"], background: activeColor },
          "&::-webkit-slider-runnable-track": { ...rangeSliderSx["&::-webkit-slider-runnable-track"], background: "transparent" },
          "&::-moz-range-track": { ...rangeSliderSx["&::-moz-range-track"], background: "transparent" },
        }}
      />
      <Text color={subTextColor} fontSize="xs" w="2.8125rem" textAlign="center">
        {formatTime(localDuration)}
      </Text>
    </HStack>
  );
});
