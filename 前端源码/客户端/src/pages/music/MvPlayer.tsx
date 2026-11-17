// 自 MusicPageView.tsx 拆出：MV 播放器遮罩（原 MusicPageView 内联 JSX 原样搬移，自定义控制栏）
import { Box, HStack, IconButton, Spinner, Text, VStack } from "@chakra-ui/react";
import { Maximize2, Volume2, VolumeX, X } from "lucide-react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { Artist, Mv } from "@/types/music";
import type { DynamicIslandToast } from "@/components/ui/dynamic-island";
import { PauseIcon, PlayBtn } from "./PlayerIcons";
import { formatTime } from "./PlayerBar";
import { rangeSliderSx, sliderBgStyle } from "./shared";

export interface MvPlayerProps {
  /** 正在播放的 MV（父组件判空后才渲染本组件） */
  playingMv: Mv;
  /** MV 未标注歌手时的兜底显示来源 */
  selectedArtist: Artist | null;
  proxyPort: number;
  /** 关闭动画进行中（驱动淡出/下滑动画） */
  mvClosing: boolean;
  mvUrl: string;
  mvLoading: boolean;
  mvIsPlaying: boolean;
  mvCurrentTime: number;
  mvDuration: number;
  mvVolume: number;
  mvVolumeOpen: boolean;
  mvVideoRef: RefObject<HTMLVideoElement | null>;
  mvPlayerRef: RefObject<HTMLDivElement | null>;
  toast: DynamicIslandToast;
  closeMvPlayer: () => void;
  openMvVolume: () => void;
  scheduleCloseMvVolume: () => void;
  setMvIsPlaying: Dispatch<SetStateAction<boolean>>;
  setMvCurrentTime: Dispatch<SetStateAction<number>>;
  setMvDuration: Dispatch<SetStateAction<number>>;
  setMvVolume: Dispatch<SetStateAction<number>>;
}

export function MvPlayer({
  playingMv,
  selectedArtist,
  proxyPort,
  mvClosing,
  mvUrl,
  mvLoading,
  mvIsPlaying,
  mvCurrentTime,
  mvDuration,
  mvVolume,
  mvVolumeOpen,
  mvVideoRef,
  mvPlayerRef,
  toast,
  closeMvPlayer,
  openMvVolume,
  scheduleCloseMvVolume,
  setMvIsPlaying,
  setMvCurrentTime,
  setMvDuration,
  setMvVolume,
}: MvPlayerProps) {
  return (
    <Box
      position="absolute"
      top={0}
      left={0}
      right={0}
      bottom={0}
      zIndex={9998}
      bg="rgba(0,0,0,0.35)"
      display="flex"
      alignItems="center"
      justifyContent="center"
      p={8}
      onClick={closeMvPlayer}
      sx={{
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        "@keyframes mvPlayerFadeIn": {
          from: { opacity: 0 },
          to: { opacity: 1 },
        },
        "@keyframes mvPlayerFadeOut": {
          from: { opacity: 1 },
          to: { opacity: 0 },
        },
        animation: mvClosing
          ? "mvPlayerFadeOut 0.3s cubic-bezier(0.4, 0, 0.2, 1) forwards"
          : "mvPlayerFadeIn 0.35s cubic-bezier(0.4, 0, 0.2, 1)",
      }}
    >
      <Box
        w="100%"
        maxW="min(55rem, 100%)"
        onClick={(e) => e.stopPropagation()}
        sx={{
          "@keyframes mvPlayerSlideUp": {
            from: { transform: "translateY(40px) scale(0.98)", opacity: 0 },
            to: { transform: "translateY(0) scale(1)", opacity: 1 },
          },
          "@keyframes mvPlayerSlideDown": {
            from: { transform: "translateY(0) scale(1)", opacity: 1 },
            to: { transform: "translateY(40px) scale(0.98)", opacity: 0 },
          },
          animation: mvClosing
            ? "mvPlayerSlideDown 0.3s cubic-bezier(0.4, 0, 0.2, 1) forwards"
            : "mvPlayerSlideUp 0.35s cubic-bezier(0.4, 0, 0.2, 1)",
        }}
      >
        <HStack justify="space-between" mb={3}>
          <VStack spacing={0} align="start">
            <Text color="white" fontSize="lg" fontWeight="bold" noOfLines={1}>
              {playingMv.name}
            </Text>
            <Text color="rgba(255,255,255,0.6)" fontSize="sm">
              {playingMv.artist_name || selectedArtist?.name || ""} 的 MV
            </Text>
          </VStack>
          <IconButton
            aria-label="Close MV"
            icon={<X size={20} />}
            size="sm"
            variant="ghost"
            color="white"
            onClick={closeMvPlayer}
          />
        </HStack>
        <Box
          ref={mvPlayerRef}
          role="group"
          position="relative"
          w="100%"
          aspectRatio="16 / 9"
          borderRadius="lg"
          overflow="hidden"
          bg="black"
          boxShadow="2xl"
          sx={{
            "&:fullscreen": {
              width: "100%",
              height: "100%",
              aspectRatio: "auto",
              borderRadius: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "#000",
            },
          }}
        >
          {/* 视频层 */}
          {mvUrl && (
            <video
              key={mvUrl}
              ref={mvVideoRef}
              src={`http://127.0.0.1:${proxyPort}/audio?url=${encodeURIComponent(mvUrl)}`}
              autoPlay
              playsInline
              style={{ width: "100%", height: "100%", objectFit: "contain", background: "#000" }}
              onPlay={() => setMvIsPlaying(true)}
              onPause={() => setMvIsPlaying(false)}
              onTimeUpdate={(e) => setMvCurrentTime((e.target as HTMLVideoElement).currentTime)}
              onLoadedMetadata={(e) => {
                const v = e.target as HTMLVideoElement;
                setMvDuration(v.duration);
                // 重新挂载后强制应用用户保存的音量
                v.volume = mvVolume;
              }}
              onEnded={() => setMvIsPlaying(false)}
              onError={(e) => {
                console.error("[Music] MV video error:", e);
                toast({ title: "MV 播放失败", status: "error", duration: 3000, isClosable: true });
              }}
            />
          )}
          {mvLoading && (
            <Box position="absolute" inset={0} display="flex" alignItems="center" justifyContent="center">
              <Spinner size="lg" sx={{ color: "white" }} />
            </Box>
          )}

          {/* 点击视频切换播放/暂停 */}
          {!mvLoading && mvUrl && (
            <Box
              position="absolute"
              inset={0}
              display="flex"
              alignItems="center"
              justifyContent="center"
              cursor="pointer"
              onClick={() => {
                const v = mvVideoRef.current;
                if (!v) return;
                if (v.paused) v.play(); else v.pause();
              }}
            >
              {!mvIsPlaying && (
                <Box
                  w="4rem"
                  h="4rem"
                  borderRadius="full"
                  bg="rgba(0,0,0,0.6)"
                  display="flex"
                  alignItems="center"
                  justifyContent="center"
                  color="white"
                  transition="transform 0.2s"
                  _hover={{ transform: "scale(1.1)" }}
                >
                  <PlayBtn size={30} />
                </Box>
              )}
            </Box>
          )}

          {/* 自定义控制栏 — 播放时自动隐藏，悬停视频区域显示 */}
          {!mvLoading && mvUrl && (
            <HStack
              position="absolute"
              left={0}
              right={0}
              bottom={0}
              px={4}
              py={3}
              spacing={3}
              zIndex={1}
              bg="linear-gradient(to top, rgba(0,0,0,0.85), transparent)"
              sx={{
                opacity: mvIsPlaying ? 0 : 1,
                pointerEvents: mvIsPlaying ? "none" : "auto",
                transition: "opacity 0.3s",
                _groupHover: { opacity: 1, pointerEvents: "auto" },
              }}
            >
              <IconButton
                className="mv-controls"
                aria-label="Play/Pause"
                icon={mvIsPlaying ? <PauseIcon size={20} /> : <PlayBtn size={20} />}
                size="sm"
                variant="ghost"
                color="white"
                onClick={() => {
                  const v = mvVideoRef.current;
                  if (!v) return;
                  if (v.paused) v.play(); else v.pause();
                }}
              />
              <Text color="white" fontSize="xs" flexShrink={0} w="2.25rem" textAlign="center">
                {formatTime(mvCurrentTime)}
              </Text>
              <Box
                as="input"
                type="range"
                min={0}
                max={mvDuration || 0}
                step={0.1}
                value={mvCurrentTime}
                onChange={(e) => {
                  const v = mvVideoRef.current;
                  if (!v) return;
                  const t = parseFloat((e.target as HTMLInputElement).value);
                  v.currentTime = t;
                  setMvCurrentTime(t);
                }}
                tabIndex={-1}
                flex={1}
                style={sliderBgStyle("#ffffff", mvDuration ? (mvCurrentTime / mvDuration) * 100 : 0, "rgba(255,255,255,0.3)")}
                sx={{
                  ...rangeSliderSx,
                  "&::-webkit-slider-thumb": { ...rangeSliderSx["&::-webkit-slider-thumb"], background: "#ffffff" },
                  "&::-moz-range-thumb": { ...rangeSliderSx["&::-moz-range-thumb"], background: "#ffffff" },
                  "&::-webkit-slider-runnable-track": { ...rangeSliderSx["&::-webkit-slider-runnable-track"], background: "transparent" },
                  "&::-moz-range-track": { ...rangeSliderSx["&::-moz-range-track"], background: "transparent" },
                }}
              />
              <Text color="white" fontSize="xs" flexShrink={0} w="2.25rem" textAlign="center">
                {formatTime(mvDuration)}
              </Text>
              <Box
                position="relative"
                display="flex"
                alignItems="center"
                onMouseEnter={openMvVolume}
                onMouseLeave={scheduleCloseMvVolume}
              >
                <IconButton
                  aria-label="Mute"
                  icon={mvVolume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                  size="sm"
                  variant="ghost"
                  color="white"
                  onClick={() => {
                    const v = mvVideoRef.current;
                    if (!v) return;
                    const next = v.volume > 0 ? 0 : 1;
                    v.volume = next;
                    setMvVolume(next);
                  }}
                />
                {/* 垂直音量条 — 从按钮正上方弹出，上下调节；仅在悬停音量按钮/音量条时展开，移开自动收缩 */}
                <Box
                  className="mv-volume-slider"
                  position="absolute"
                  left="50%"
                  bottom="100%"
                  mb={mvVolumeOpen ? "8px" : "0px"}
                  w="5.625rem"
                  h={mvVolumeOpen ? "90px" : "0px"}
                  opacity={mvVolumeOpen ? 1 : 0}
                  pointerEvents={mvVolumeOpen ? "auto" : "none"}
                  onMouseEnter={openMvVolume}
                  onMouseLeave={scheduleCloseMvVolume}
                  sx={{
                    transform: "translateX(-50%)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                    transition: "height 0.25s ease, opacity 0.2s ease, margin-bottom 0.25s ease",
                  }}
                >
                  <Box
                    as="input"
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={mvVolume}
                    onChange={(e) => {
                      const v = mvVideoRef.current;
                      if (!v) return;
                      const vol = parseFloat((e.target as HTMLInputElement).value);
                      v.volume = vol;
                      setMvVolume(vol);
                    }}
                    tabIndex={-1}
                    w="5.625rem"
                    flexShrink={0}
                    style={sliderBgStyle("#ffffff", mvVolume * 100, "rgba(255,255,255,0.3)")}
                    sx={{
                      ...rangeSliderSx,
                      transform: "rotate(-90deg)",
                      cursor: "pointer",
                      "&::-webkit-slider-thumb": { ...rangeSliderSx["&::-webkit-slider-thumb"], background: "#ffffff" },
                      "&::-moz-range-thumb": { ...rangeSliderSx["&::-moz-range-thumb"], background: "#ffffff" },
                      "&::-webkit-slider-runnable-track": { ...rangeSliderSx["&::-webkit-slider-runnable-track"], background: "transparent" },
                      "&::-moz-range-track": { ...rangeSliderSx["&::-moz-range-track"], background: "transparent" },
                    }}
                  />
                </Box>
              </Box>
              <IconButton
                aria-label="Fullscreen"
                icon={<Maximize2 size={18} />}
                size="sm"
                variant="ghost"
                color="white"
                onClick={() => {
                  const player = mvPlayerRef.current;
                  if (!player) return;
                  if (document.fullscreenElement) {
                    document.exitFullscreen().catch(() => {});
                  } else {
                    player.requestFullscreen?.().catch(() => {});
                  }
                }}
              />
            </HStack>
          )}
        </Box>
      </Box>
    </Box>
  );
}
