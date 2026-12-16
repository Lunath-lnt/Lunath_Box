// 自 MusicPage.tsx 拆出：底部播放条与进度条组件
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Box, HStack, IconButton, Image as ChakraImage, Menu, MenuButton, MenuItem, MenuList, Portal, Text, Tooltip, VStack, useColorModeValue } from "@chakra-ui/react";
import { HeartPulse, ListMusic, MonitorSpeaker, Repeat, Repeat1, Settings, Shuffle, Volume2, VolumeX, X } from "lucide-react";
import { coverProxyUrl, useMusicStore } from "@/stores/music-store";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import type { Song } from "@/types/music";
import { useThemeColor } from "@/contexts/theme-color-context";
import { DesktopLyricsSettingsModal } from "@/components/DesktopLyricsSettingsModal";
import { rangeSliderSx, sliderBgStyle, QUALITY_OPTIONS } from "./shared";
import { PlayBtn, PauseIcon, SkipBackBtn, SkipForwardBtn } from "./PlayerIcons";
import { useTranslation } from "react-i18next";

// ═══════════════════════════════════════════════
// 播放时间格式化工具
// ═══════════════════════════════════════════════
export const formatTime = (time: number): string => {
  if (isNaN(time)) return "0:00";
  const m = Math.floor(time / 60);
  const s = Math.floor(time % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
};

// ═══════════════════════════════════════════════
// 播放器进度条 — 独立迷你组件
// 自己管理 timeupdate，播放期间只有本组件随进度重渲染
// PlayerBar 本体不会被 timeupdate 触发重渲染
// ═══════════════════════════════════════════════
export const PlayerProgress = memo(function PlayerProgress({
  activeColor,
  subTextColor,
  sliderTrackBg,
  currentSong,
  hidden,
}: {
  activeColor: string;
  subTextColor: string;
  sliderTrackBg: string;
  currentSong: Song | null;
  hidden?: boolean;
}) {
  const audioRef = useMusicStore((s) => s.audioRef);
  const storeDuration = useMusicStore((s) => s.duration);
  const [localCurrentTime, setLocalCurrentTime] = useState(0);
  const [localDuration, setLocalDuration] = useState(0);
  const isUserSeekingRef = useRef(false);
  const pendingSeekRef = useRef(0);

  useEffect(() => {
    setLocalDuration(storeDuration);
  }, [storeDuration]);

  useEffect(() => {
    if (!audioRef || hidden) return;
    if (audioRef.duration && isFinite(audioRef.duration)) {
      setLocalDuration(audioRef.duration);
    }
    if (!isUserSeekingRef.current) {
      setLocalCurrentTime(audioRef.currentTime);
    }
    const onTimeUpdate = () => {
      if (isUserSeekingRef.current) return;
      setLocalCurrentTime(audioRef.currentTime);
    };
    const onLoadedMetadata = () => {
      setLocalDuration(audioRef.duration);
    };
    audioRef.addEventListener("timeupdate", onTimeUpdate);
    audioRef.addEventListener("loadedmetadata", onLoadedMetadata);
    return () => {
      audioRef.removeEventListener("timeupdate", onTimeUpdate);
      audioRef.removeEventListener("loadedmetadata", onLoadedMetadata);
    };
  }, [audioRef, hidden]);

  useEffect(() => {
    setLocalCurrentTime(0);
  }, [currentSong]);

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
    <HStack spacing={2}>
      <Text color={subTextColor} fontSize="xs" w="2.5rem" textAlign="center">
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
      <Text color={subTextColor} fontSize="xs" w="2.5rem" textAlign="center">
        {formatTime(localDuration)}
      </Text>
    </HStack>
  );
});

// 关键：用 local state 监听 timeupdate，播放期间不更新 store
// 这样搜索框等组件完全不受播放影响
// ═══════════════════════════════════════════════
export const PlayerBar = memo(function PlayerBar({ onExpand, hidden }: { onExpand?: () => void; hidden?: boolean }) {
  const { t } = useTranslation();
  const currentSong = useMusicStore((s) => s.currentSong);
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const volume = useMusicStore((s) => s.volume);
  const playMode = useMusicStore((s) => s.playMode);
  // 滚轮调节音量：上滚 +5%，下滚 -5%，四舍五入到 0.01，夹在 0~1 之间
  const handleWheelVolume = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    if (e.deltaY === 0) return;
    const step = 0.05;
    const cur = useMusicStore.getState().volume;
    const next = Math.round((cur + (e.deltaY < 0 ? step : -step)) * 100) / 100;
    useMusicStore.getState().setVolume(Math.min(1, Math.max(0, next)));
  }, []);
  const proxyPort = useMusicStore((s) => s.proxyPort);
  const playbackQuality = useMusicStore((s) => s.playbackQuality);
  const currentQuality = useMusicStore((s) => s.currentQuality);
  const currentBitrate = useMusicStore((s) => s.currentBitrate);
  const loginInfo = useMusicStore((s) => s.loginInfo);
  const desktopLyricsVisible = useMusicStore((s) => s.desktopLyricsVisible);
  const queuePanelOpen = useMusicStore((s) => s.queuePanelOpen);
  const [dlSettingsOpen, setDlSettingsOpen] = useState(false);

  const { getActiveColor, getHoverColor, getContrastTextColor, getBorderColor } = useThemeColor();

  const activeColor = getActiveColor();
  const contrastText = getContrastTextColor();
  const hoverBg = getHoverColor(false);

  const borderColor = useColorModeValue("gray.200", "#333333");
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#ffffff");
  const dropdownBg = useColorModeValue("white", "#1a1a1a");
  const sliderTrackBg = useColorModeValue("rgba(255,255,255,0.9)", "#333333");

  const ModeIcon = playMode === "one" ? Repeat1 : playMode === "shuffle" ? Shuffle : playMode === "heartbeat" ? HeartPulse : Repeat;

  if (!currentSong) {
    return (
      <LiquidGlassCard
        p={3}
        flexShrink={0}
        sx={{ marginTop: "auto", position: "relative" }}
      >
        <HStack spacing={4} align="center" justify="center" h="3.5rem">
          <Text color={subTextColor} fontSize="sm">{t("music.player.nothingPlaying")}</Text>
        </HStack>
      </LiquidGlassCard>
    );
  }

  return (
    <>
    <LiquidGlassCard
      p={3}
      flexShrink={0}
      cursor={onExpand ? "pointer" : "default"}
      onClick={(e) => {
        const target = e.target as HTMLElement;
        if (!target.closest("button, input, [role='menubutton'], [role='slider']")) {
          onExpand?.();
        }
      }}
      sx={{ marginTop: "auto", position: "relative" }}
    >
      <VStack spacing={2} align="stretch">
        <HStack spacing={4} align="center">
          {/* 左侧：封面 + 标题 */}
          <Box
            as="button"
            onClick={onExpand}
            cursor={onExpand ? "pointer" : "default"}
            borderRadius="md"
            overflow="hidden"
            flexShrink={0}
            sx={{ border: "none", bg: "transparent", p: 0 }}
            _hover={onExpand ? { transform: "scale(1.05)", transition: "transform 0.2s" } : {}}
          >
            <ChakraImage
              src={coverProxyUrl(currentSong.cover, proxyPort)}
              alt=""
              w="3rem"
              h="3rem"
              borderRadius="md"
              objectFit="cover"
              fallback={<Box w="3rem" h="3rem" borderRadius="md" bg="gray.700" />}
            />
          </Box>
          <VStack spacing={0} align="start" flexShrink={0} minW={0} maxW="min(12.5rem, 100%)">
            <Text color={textColor} fontWeight="medium" fontSize="sm" noOfLines={1}>
              {currentSong.name}
            </Text>
            <Text color={subTextColor} fontSize="xs" noOfLines={1}>
              {currentSong.artist}
            </Text>
          </VStack>

          {/* 中间：播放控制按钮组（绝对居中） */}
          <HStack spacing={1} position="absolute" left="50%" transform="translateX(-50%)">
            <Tooltip label={t("musicPlayer.previous")}>
              <IconButton aria-label="Prev" icon={<SkipBackBtn size={18} />} size="sm" variant="ghost" onClick={() => useMusicStore.getState().prevTrack()} />
            </Tooltip>
            <Tooltip label={isPlaying ? t("musicPlayer.pause") : t("musicPlayer.play")}>
               <IconButton
                aria-label="Play/Pause"
                icon={isPlaying ? <PauseIcon size={18} /> : <PlayBtn size={18} />}
                size="sm"
                variant="ghost"
                sx={{ color: textColor, _hover: { bg: activeColor, color: contrastText } }}
                onClick={() => useMusicStore.getState().togglePlay()}
              />
            </Tooltip>
            <Tooltip label={t("musicPlayer.next")}>
              <IconButton aria-label="Next" icon={<SkipForwardBtn size={18} />} size="sm" variant="ghost" onClick={() => useMusicStore.getState().nextTrack()} />
            </Tooltip>
            <Tooltip label={playMode === "one" ? t("musicPlayer.modeOne") : playMode === "shuffle" ? t("musicPlayer.modeShuffle") : playMode === "heartbeat" ? t("musicPlayer.modeHeartbeat") : t("musicPlayer.modeList")}>
              <IconButton
                aria-label="Play mode"
                icon={<ModeIcon size={16} />}
                size="sm"
                variant="ghost"
                sx={{ color: playMode !== "list" ? activeColor : subTextColor, _hover: { bg: hoverBg } }}
                onClick={() => useMusicStore.getState().togglePlayMode()}
              />
            </Tooltip>
          </HStack>

          {/* 右侧：音质 + 音量 + 播放队列 */}
          <HStack spacing={1} w="min(11.25rem, 100%)" ml="auto" onWheel={handleWheelVolume}>
            <Menu>
              <Tooltip label={t("music.quality.select")}>
                <MenuButton
                  as={IconButton}
                  aria-label="Quality"
                  size="sm"
                  variant="ghost"
                  sx={{
                    fontSize: "10px",
                    fontWeight: "bold",
                    color: activeColor,
                    minW: "auto",
                    px: 1,
                    _hover: { bg: hoverBg },
                  }}
                >
                  {currentQuality || t("music.quality." + playbackQuality, QUALITY_OPTIONS.find((o) => o.value === playbackQuality)?.label || "高清臻音")}
                </MenuButton>
              </Tooltip>
              <Portal>
                <MenuList minW="min(11.25rem, 100%)" bg={dropdownBg} borderColor={borderColor}>
                  {QUALITY_OPTIONS.map((opt) => {
                    const isSvip = loginInfo?.is_svip ?? false;
                    const locked = opt.svip && !isSvip;
                    return (
                      <MenuItem
                        key={opt.value}
                        onClick={() => {
                          if (!locked) useMusicStore.getState().setPlaybackQuality(opt.value);
                        }}
                        bg={opt.value === playbackQuality ? `${activeColor}33` : undefined}
                        opacity={locked ? 0.4 : 1}
                        cursor={locked ? "not-allowed" : "pointer"}
                      >
                        <HStack spacing={3} w="100%" justify="space-between">
                          <Text fontSize="sm" fontWeight={opt.value === playbackQuality ? "bold" : "normal"} color={textColor}>
                            {t("music.quality." + opt.value, opt.label)}
                          </Text>
                          <Text fontSize="xs" color={subTextColor}>
                            {t("music.qualityDesc." + opt.value, opt.desc)}
                          </Text>
                        </HStack>
                      </MenuItem>
                    );
                  })}
                </MenuList>
              </Portal>
            </Menu>
            <Tooltip label={t("musicPlayer.mute")}>
              <IconButton
                aria-label="Mute"
                icon={volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                size="sm"
                variant="ghost"
                onClick={() => {
                  const s = useMusicStore.getState();
                  s.setVolume(volume === 0 ? s.prevVolume : 0);
                }}
              />
            </Tooltip>
            <Box
            as="input"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => useMusicStore.getState().setVolume(parseFloat((e.target as HTMLInputElement).value))}
            tabIndex={-1}
            w="3.75rem"
            style={sliderBgStyle(activeColor, volume * 100, sliderTrackBg)}
            sx={{
              ...rangeSliderSx,
              "&::-webkit-slider-thumb": {
                ...rangeSliderSx["&::-webkit-slider-thumb"],
                background: activeColor,
              },
              "&::-moz-range-thumb": {
                ...rangeSliderSx["&::-moz-range-thumb"],
                background: activeColor,
              },
              "&::-webkit-slider-runnable-track": {
                ...rangeSliderSx["&::-webkit-slider-runnable-track"],
                background: "transparent",
              },
              "&::-moz-range-track": {
                ...rangeSliderSx["&::-moz-range-track"],
                background: "transparent",
              },
            }}
          />
          </HStack>

          {/* 桌面歌词开关 + 设置 */}
          <HStack spacing={1} flexShrink={0}>
            <Tooltip label={desktopLyricsVisible ? t("music.desktopLyrics.close") : t("music.desktopLyrics.open")}>
              <IconButton
                aria-label="Desktop Lyrics"
                icon={<MonitorSpeaker size={16} />}
                size="sm"
                variant="ghost"
                sx={{
                  color: desktopLyricsVisible ? activeColor : subTextColor,
                  _hover: { bg: hoverBg },
                }}
                onClick={() => useMusicStore.getState().toggleDesktopLyrics()}
              />
            </Tooltip>
            <Tooltip label={t("music.desktopLyrics.settings")}>
              <IconButton
                aria-label="Lyrics Settings"
                icon={<Settings size={16} />}
                size="sm"
                variant="ghost"
                sx={{ color: textColor, _hover: { bg: hoverBg } }}
                onClick={() => setDlSettingsOpen(true)}
              />
            </Tooltip>
          </HStack>

          <Tooltip label={t("music.queue.title")} isDisabled={queuePanelOpen}>
            <IconButton
              aria-label="Queue"
              icon={<ListMusic size={18} />}
              size="sm"
              variant="ghost"
              onClick={() => useMusicStore.getState().setQueuePanelOpen(true)}
            />
          </Tooltip>

          <Tooltip label={t("music.player.close")}>
            <IconButton
              aria-label="Close playback"
              icon={<X size={18} />}
              size="sm"
              variant="ghost"
              sx={{ color: subTextColor, _hover: { bg: hoverBg, color: textColor } }}
              onClick={() => useMusicStore.getState().closePlayback()}
            />
          </Tooltip>
        </HStack>

        {/* 进度条 — 独立迷你组件，播放期间只有本组件随 timeupdate 重渲染 */}
        <PlayerProgress
          activeColor={activeColor}
          subTextColor={subTextColor}
          sliderTrackBg={sliderTrackBg}
          currentSong={currentSong}
          hidden={hidden}
        />
      </VStack>
    </LiquidGlassCard>
    <DesktopLyricsSettingsModal isOpen={dlSettingsOpen} onClose={() => setDlSettingsOpen(false)} />
    </>
    );
  });

