// 自 MusicPage.tsx 拆出：展开的全屏播放器组件
import { Suspense, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { useAppStartup } from "@/contexts/app-startup-context";
import { Box, Button, Fade, HStack, IconButton, Image as ChakraImage, Popover, PopoverBody, PopoverContent, PopoverTrigger, Portal, Switch, Text, Tooltip, VStack, useColorModeValue } from "@chakra-ui/react";
import { Aperture, AudioWaveform, ChevronDown, Disc3, Droplets, Film, Heart, HeartPulse, Image as ImageIcon, ListMusic, Maximize2, MessageCircle, Minimize2, MonitorSpeaker, Music as MusicIcon, Palette, Repeat, Repeat1, Shuffle, Timer, Volume2, VolumeX, Waves } from "lucide-react";
import { coverProxyUrl, useMusicStore } from "@/stores/music-store";
import { useThemeColor } from "@/contexts/theme-color-context";
import { buildKaraokeLines } from "@/lib/karaoke-lyrics";
import { KaraokeLyricsView } from "@/components/KaraokeLyricsView";
import { ImmersiveLyricsView, ImmersiveRippleField } from "@/components/ImmersiveLyricsView";
import { VinylDisc } from "@/components/VinylDisc";
import { CustomColorPicker } from "@/components/special/custom-color-picker";
import { hexToHsv, hsvToHex } from "@/lib/color-utils";
import { CSS } from "@dnd-kit/utilities";
import { useCoverColor, useCoverEdgeColor } from "@/hooks/use-cover-color";
import { isOverlayOpen } from "@/hooks/use-esc-back";
import { AnimatePresence, motion } from "framer-motion";
import { SpectrumScene, STYLE_PREVIEWS, scrollbarSx, rangeSliderSx, sliderBgStyle, QUALITY_OPTIONS, SPEED_OPTIONS, SLEEP_OPTIONS, formatSleepLeft } from "./shared";
import { PlayBtn, PauseIcon, SkipBackBtn, SkipForwardBtn } from "./PlayerIcons";
import { ProgressSection } from "./ProgressSection";
import { CommentPanel } from "./CommentPanel";

// ═══════════════════════════════════════════════
// ExpandedPlayer — 展开的全屏播放器
// 点击播放器封面展开，左侧封面+信息，右侧歌词
// ═══════════════════════════════════════════════
export interface ExpandedPlayerProps {
  onClose: () => void;
}

/**
 * 沉浸背景固定色板（纯色，均为深色调中性色）：
 * 青 / 深蓝 / 深橙 / 紫粉 / 黄色 / 红色 / 绿色 / 灰色
 */
export const VIVID_PALETTE: { name: string; hue: number; hex: string; rgb: [number, number, number] }[] = [
  { name: "青", hue: 194, hex: "#126d83", rgb: [18, 109, 131] },
  { name: "深蓝", hue: 232, hex: "#303679", rgb: [48, 54, 121] },
  { name: "深橙", hue: 18, hex: "#804127", rgb: [128, 65, 39] },
  { name: "紫粉", hue: 313, hex: "#7e356e", rgb: [126, 53, 110] },
  { name: "黄色", hue: 44, hex: "#7e681f", rgb: [126, 104, 31] },
  { name: "红色", hue: 354, hex: "#7d2c33", rgb: [125, 44, 51] },
  { name: "绿色", hue: 84, hex: "#5e8023", rgb: [94, 128, 35] },
  { name: "灰色", hue: -1, hex: "#333333", rgb: [51, 51, 51] },
];

/** HSL → hex */
export function hslToHex(h: number, s: number, l: number): string {
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  let r: number, g: number, b: number;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h / 360 + 1 / 3);
    g = hue2rgb(p, q, h / 360);
    b = hue2rgb(p, q, h / 360 - 1 / 3);
  }
  return "#" + [r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
}

/** 在颜色基础上微调亮度（保持色相/饱和度），返回 hex */
export function shiftLightness(rgb: [number, number, number], dL: number): string {
  const r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  const l0 = (max + min) / 2;
  const s = d === 0 ? 0 : l0 > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
    h = ((h % 360) + 360) % 360;
  }
  const nl = Math.min(0.97, Math.max(0.03, l0 + dL));
  return hslToHex(h, s, nl);
}

/**
 * 封面主色 → 沉浸背景色：
 * 提取封面色相，在固定色板中选最近色；封面几乎无色（饱和度过低）时用灰色。
 * 额外返回 deep/light（仅微调亮度），用于"左深右浅但差别不大"的柔和渐变背景
 */
export function makeVividColor(cr: number, cg: number, cb: number): {
  hex: string;
  deep: string;
  light: string;
  rgb: [number, number, number];
  isLight: boolean;
} {
  const r = cr / 255, g = cg / 255, b = cb / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (d !== 0) {
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) * 60; break;
      case g: h = ((b - r) / d + 2) * 60; break;
      default: h = ((r - g) / d + 4) * 60;
    }
  }
  h = ((h % 360) + 360) % 360;

  // 饱和度极低 → 灰色
  if (s < 0.08) {
    return {
      hex: "#333333",
      deep: shiftLightness([51, 51, 51], -0.07),
      light: shiftLightness([51, 51, 51], 0.07),
      rgb: [51, 51, 51],
      isLight: false,
    };
  }
  // 色相环找最近固定色（灰色 hue=-1 不参与匹配）
  let best = VIVID_PALETTE[0];
  let bestDist = 361;
  for (const c of VIVID_PALETTE) {
    if (c.hue < 0) continue;
    const dist = Math.min(Math.abs(h - c.hue), 360 - Math.abs(h - c.hue));
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return {
    hex: best.hex,
    deep: shiftLightness(best.rgb, -0.07),
    light: shiftLightness(best.rgb, 0.07),
    rgb: best.rgb,
    isLight: false,
  };
}

// 封面渐染样式：左侧满铺封面图层（伸到顶栏/控制栏下方），歌词条压在羽化区上。
// 右缘用 mask 羽化融入"封面最右缘主导色"背景——羽化末端的像素色与背景色天然一致，无接缝；
// 顶/底各叠一层与文字方案同向的轻渐变（浅缘配白雾、深缘配黑雾），保证悬浮图标可读
export function CoverBleedLayer({ coverUrl, scrim }: { coverUrl: string; scrim: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <Box
      position="absolute"
      top={0}
      bottom={0}
      left={0}
      w="58vw"
      zIndex={1}
      pointerEvents="none"
      sx={{
        maskImage: "linear-gradient(90deg, black 78%, transparent 98%)",
        WebkitMaskImage: "linear-gradient(90deg, black 78%, transparent 98%)",
      }}
    >
      <Box
        as="img"
        src={coverUrl}
        alt=""
        w="100%"
        h="100%"
        objectFit="cover"
        draggable={false}
        onLoad={() => setLoaded(true)}
        sx={{ opacity: loaded ? 1 : 0, transition: "opacity 0.45s ease" }}
      />
      <Box position="absolute" top={0} left={0} right={0} h="6.875rem"
        sx={{ background: `linear-gradient(180deg, ${scrim} 0%, transparent 100%)` }} />
      <Box position="absolute" bottom={0} left={0} right={0} h="8.125rem"
        sx={{ background: `linear-gradient(0deg, ${scrim} 0%, transparent 100%)` }} />
    </Box>
  );
}

export const ExpandedPlayer = memo(function ExpandedPlayer({ onClose }: ExpandedPlayerProps) {
  const currentSong = useMusicStore((s) => s.currentSong);
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const volume = useMusicStore((s) => s.volume);
  const playMode = useMusicStore((s) => s.playMode);
  const proxyPort = useMusicStore((s) => s.proxyPort);
  // 滚轮调节音量：上滚 +5%，下滚 -5%，四舍五入到 0.01，夹在 0~1 之间
  const handleWheelVolume = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    if (e.deltaY === 0) return;
    const step = 0.05;
    const cur = useMusicStore.getState().volume;
    const next = Math.round((cur + (e.deltaY < 0 ? step : -step)) * 100) / 100;
    useMusicStore.getState().setVolume(Math.min(1, Math.max(0, next)));
  }, []);
  const audioRef = useMusicStore((s) => s.audioRef);
  const currentLyrics = useMusicStore((s) => s.currentLyrics);
  const loadingLyrics = useMusicStore((s) => s.loadingLyrics);
  const likedSongIds = useMusicStore((s) => s.likedSongIds);
  const loginInfo = useMusicStore((s) => s.loginInfo);
  const playbackQuality = useMusicStore((s) => s.playbackQuality);
  const currentQuality = useMusicStore((s) => s.currentQuality);
  const currentBitrate = useMusicStore((s) => s.currentBitrate);
  const lyricsFontSize = useMusicStore((s) => s.lyricsFontSize);
  const lyricsHighlightColor = useMusicStore((s) => s.lyricsHighlightColor);
  const vinylColorMode = useMusicStore((s) => s.vinylColorMode);
  const vinylCustomColor = useMusicStore((s) => s.vinylCustomColor);
  const expandedStyle = useMusicStore((s) => s.expandedStyle);
  const dynamicEnabled = useMusicStore((s) => s.dynamicEnabled);
  const coverFilmEffect = useMusicStore((s) => s.coverFilmEffect);
  const desktopLyricsVisible = useMusicStore((s) => s.desktopLyricsVisible);
  const queuePanelOpen = useMusicStore((s) => s.queuePanelOpen);
  const playbackSpeed = useMusicStore((s) => s.playbackSpeed);
  const sleepMinutes = useMusicStore((s) => s.sleepMinutes);
  const sleepRemainingSec = useMusicStore((s) => s.sleepRemainingSec);
  const sleepAfterTrack = useMusicStore((s) => s.sleepAfterTrack);
  const [isClosing, setIsClosing] = useState(false);
  // 关闭动画定时器，防止组件卸载后定时器仍触发
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);
  const [rightTab, setRightTab] = useState<"lyrics" | "comments">("lyrics");
  // 页面级全屏：播放器放大铺满整个窗口，其他组件被覆盖淡出（非系统窗口全屏）
  const [pageFullscreen, setPageFullscreen] = useState(false);

  // 光标无移动自动隐藏顶部/底部控制 UI（鼠标一动立即恢复）
  const [uiHidden, setUiHidden] = useState(false);
  const uiIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 样式预览菜单：点击按钮从主内容区左侧弹出三个预览图，点击预览图直接切换。
  // 弹层渲染在播放器容器内（absolute 垂直居中、固定宽度），不受底部控制栏 uiHidden 淡出影响
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);

  const toggleStyleMenu = useCallback(() => {
    setStyleMenuOpen((open) => !open);
  }, []);

  // 点击浮层与触发按钮之外任意位置时关闭预览菜单
  useEffect(() => {
    if (!styleMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-style-menu], [data-style-menu-trigger]")) return;
      setStyleMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [styleMenuOpen]);

  const scheduleUiHide = useCallback(() => {
    setUiHidden(false);
    if (uiIdleTimerRef.current) clearTimeout(uiIdleTimerRef.current);
    uiIdleTimerRef.current = setTimeout(() => setUiHidden(true), 3000);
  }, []);

  useEffect(() => {
    scheduleUiHide();
    const onAny = () => scheduleUiHide();
    window.addEventListener("mousemove", onAny);
    window.addEventListener("mousedown", onAny);
    window.addEventListener("touchstart", onAny);
    return () => {
      window.removeEventListener("mousemove", onAny);
      window.removeEventListener("mousedown", onAny);
      window.removeEventListener("touchstart", onAny);
      if (uiIdleTimerRef.current) clearTimeout(uiIdleTimerRef.current);
    };
  }, [scheduleUiHide]);

  // 用 ref 持有最新全屏状态，连点也能基于最新值翻转（避免闭包陈旧值）
  const pageFullscreenRef = useRef(pageFullscreen);
  pageFullscreenRef.current = pageFullscreen;

  const handleToggleFullscreen = useCallback(() => {
    const next = !pageFullscreenRef.current;
    pageFullscreenRef.current = next;
    setPageFullscreen(next);
    // 广播给标题栏：全屏时淡出搜索框/游戏模式、左上角显示"缩小"按钮
    window.dispatchEvent(new CustomEvent("immersive-page-fullscreen", { detail: next }));
  }, []);

  // 监听标题栏"缩小"按钮等外部触发，双向同步页面全屏状态
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<boolean>).detail;
      pageFullscreenRef.current = detail;
      setPageFullscreen(detail);
    };
    window.addEventListener("immersive-page-fullscreen", handler as EventListener);
    return () => {
      window.removeEventListener("immersive-page-fullscreen", handler as EventListener);
    };
  }, []);

  const handleCloseWithAnimation = useCallback(() => {
    setIsClosing(true);
    setPageFullscreen(false);
    // 同步标题栏：退出全屏恢复搜索框/游戏模式
    window.dispatchEvent(new CustomEvent("immersive-page-fullscreen", { detail: false }));
    closeTimerRef.current = setTimeout(() => onClose(), 300);
  }, [onClose]);

  // Esc 关闭展开播放器：浮层比全局 Esc 返回更上层，优先响应；
  // 有弹窗/菜单打开时让位给它们自己的 Esc 处理
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (isOverlayOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      handleCloseWithAnimation();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleCloseWithAnimation]);

  // 音乐控制热键（用于按钮 tooltip 展示）
  const { musicPrevHotkey, musicNextHotkey, musicPlayPauseHotkey } = useAppStartup();

  const { getActiveColor, getHoverColor, getContrastTextColor } = useThemeColor();
  const activeColor = getActiveColor();
  const contrastText = getContrastTextColor();
  const hoverBg = getHoverColor(false);

  // 封面主色提取
  const coverUrl = currentSong ? coverProxyUrl(currentSong.cover, proxyPort) : "";
  const coverColor = useCoverColor(coverUrl);

  // 现代模式：根据封面颜色决定文字色和背景
  const [cr, cg, cb] = coverColor.rgb;
  // 沉浸模式：封面色匹配固定色板，左略深右略浅的柔和渐变背景
  const vividBg = useMemo(() => makeVividColor(cr, cg, cb), [cr, cg, cb]);
  const immersiveBgGradient = `linear-gradient(90deg, ${vividBg.deep} 0%, ${vividBg.hex} 50%, ${vividBg.light} 100%)`;
  const modernBgSolid = coverColor.hex;
  const modernBgDark = `rgb(${Math.round(cr * 0.25)},${Math.round(cg * 0.25)},${Math.round(cb * 0.25)})`;
  const modernBgGradient = dynamicEnabled
    ? `linear-gradient(135deg, ${modernBgSolid} 0%, ${modernBgSolid} 40%, ${modernBgDark} 100%)`
    : `linear-gradient(135deg, ${modernBgSolid} 0%, ${modernBgSolid} 40%, ${modernBgDark} 100%)`;
  // 动态模式通过 CSS animation 实现渐变色流动
  const modernBgDynamic = `linear-gradient(45deg, ${modernBgSolid}, ${modernBgDark}, ${modernBgSolid})`;
  const modernBgFinal = dynamicEnabled ? modernBgDynamic : modernBgGradient;
  const modernTextColor = coverColor.isLight ? "#1a1a2e" : "#f0f0f0";
  const modernSubTextColor = coverColor.isLight ? "#4a4a5e" : "#b0b0b0";
  const modernBorderColor = coverColor.isLight ? "rgba(0,0,0,0.12)" : "rgba(255,255,255,0.15)";
  const modernHoverBg = coverColor.isLight ? "rgba(0,0,0,0.06)" : "rgba(255,255,255,0.12)";

  // 本地导入歌曲没有沉浸模式：沉浸样式对无歌词的本地歌曲回退为通透；
  // 有歌词的本地歌曲与在线歌曲一致，可正常使用沉浸歌词可视化
  const isLocalSong = currentSong?.provider === "local";
  const currentLyricsSongId = useMusicStore((s) => s.currentLyricsSongId);
  // 歌词解析：优先 YRC 逐字歌词，降级为 LRC 逐行歌词（无时间轴文本解析为 0 行）
  const karaokeLines = useMemo(() => {
    return buildKaraokeLines(currentLyrics);
  }, [currentLyrics]);
  // 本地歌曲是否有歌词：仅当歌词已为该歌曲加载完成（currentLyricsSongId 匹配）且
  // 解析出带时间轴的内容时才显示歌词面板；否则维持旧的居中封面布局
  const hasLocalLyrics =
    isLocalSong && karaokeLines.length > 0 && currentLyricsSongId === currentSong?.id;
  // 是否显示右侧歌词面板：在线歌曲恒显示；本地歌曲仅在解析出歌词时显示（无歌词保持居中布局）
  const showLyricsPanel = !isLocalSong || hasLocalLyrics;
  // 歌词视图是否激活：评论 Tab 仅网易云可用，其它平台（含本地歌）恒为歌词视图
  const lyricsTabActive = rightTab === "lyrics" || currentSong?.provider !== "netease";
  const currentStyle =
    isLocalSong && !hasLocalLyrics && expandedStyle === "immersive" ? "glass" : expandedStyle;
  const isModern = currentStyle === "modern";
  const isImmersive = currentStyle === "immersive";
  const isSpectrum = currentStyle === "spectrum";
  const isVinyl = currentStyle === "vinyl";
  const isCover = currentStyle === "cover";
  // 封面渐染专用：封面最右缘主导色做右侧背景（与封面右缘相融，网易云做法）；非该样式不加载图片
  const coverEdge = useCoverEdgeColor(isCover && coverUrl ? coverUrl : "");
  const coverTextColor = coverEdge.isLight ? "#1a1a2e" : "#f0f0f0";
  const coverSubTextColor = coverEdge.isLight ? "#4a4a5e" : "#b0b0b0";
  const coverHoverBg = coverEdge.isLight ? "rgba(0,0,0,0.06)" : "rgba(255,255,255,0.12)";
  // 无歌词的本地歌曲跳过沉浸预览（音域回响/透明彩胶与是否有歌词无关，不过滤）
  const availableStylePreviews = isLocalSong && !hasLocalLyrics
    ? STYLE_PREVIEWS.filter((s) => s.key !== "immersive")
    : STYLE_PREVIEWS;

  // 透明彩胶主色：auto 跟随封面提取色（钳制饱和/亮度保证白底上可读），custom 用手动固定色
  const vinylAccent = useMemo(() => {
    if (vinylColorMode === "custom") return vinylCustomColor;
    const { h, s, v } = hexToHsv(coverColor.hex);
    return hsvToHex(h, Math.min(92, Math.max(48, s)), Math.min(66, Math.max(34, v)));
  }, [vinylColorMode, vinylCustomColor, coverColor.hex]);

  const bgColor = useColorModeValue("rgba(255,255,255,0.25)", "rgba(0,0,0,0.25)");
  const glassBorderColor = useColorModeValue("rgba(255,255,255,0.2)", "rgba(255,255,255,0.1)");
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#ffffff");
  const sliderTrackBg = useColorModeValue("rgba(0,0,0,0.1)", "rgba(255,255,255,0.9)");

  // 文字颜色覆写（现代/封面渐染/音域回响；封面渐染按封面右缘色判断明暗，音域回响固定亮色，透明彩胶固定深灰）
  const effectiveTextColor = isModern ? modernTextColor : isCover ? coverTextColor : isSpectrum ? "#f0f0f0" : isVinyl ? "#333338" : textColor;
  const effectiveSubTextColor = isModern ? modernSubTextColor : isCover ? coverSubTextColor : isSpectrum ? "rgba(255,255,255,0.6)" : isVinyl ? "rgba(51,51,56,0.55)" : subTextColor;
  const effectiveHoverBg = isModern ? modernHoverBg : isCover ? coverHoverBg : isSpectrum ? "rgba(255,255,255,0.12)" : isVinyl ? "rgba(0,0,0,0.07)" : hoverBg;

  // 下拉菜单配色：白底黑字
  const menuBg = "white";
  const menuBorder = "rgba(0,0,0,0.1)";
  const menuText = "#1a1a2e";
  const menuMuted = "#666";

  const ModeIcon = playMode === "one" ? Repeat1 : playMode === "shuffle" ? Shuffle : playMode === "heartbeat" ? HeartPulse : Repeat;

  // memoize scrollbarSx，避免每次渲染创建新对象导致 KaraokeLyricsView 不必要重渲染
  const memoScrollbarSx = useMemo(() => scrollbarSx(activeColor), [activeColor]);

  // 歌词加载由 playSong 在 URL 获取前并行触发，不再需要此处 useEffect 重复加载

  if (!currentSong) return null;

  const isLiked = likedSongIds.has(currentSong.id);

  const playerEl = (
    <Box
      position={pageFullscreen ? "fixed" : "absolute"}
      top={0}
      left={0}
      right={0}
      bottom={0}
      pt={pageFullscreen ? "48px" : 0}
      // 非全屏时原来是 9999，会把 Chakra Modal（Modal=1400/ModalContent=1401）压在下面，
      // 点头像切平台时登录弹窗看不见。降到 overlay 层 1300：仍压住页内所有元素，
      // 又与全屏分支(950)一起待在弹窗之下，弹窗始终在最上层
      zIndex={pageFullscreen ? 950 : 1300}
      bg={isModern
        ? modernBgFinal
        : isCover
          ? (coverUrl ? coverEdge.hex : modernBgFinal)
          : isSpectrum
            ? "#05070c"
            : isImmersive
              ? immersiveBgGradient
              : isVinyl
                ? "linear-gradient(160deg, #dfdfe2 0%, #d8d8dc 55%, #d1d1d6 100%)"
                : bgColor}
      backdropFilter={isModern || isCover || isImmersive || isSpectrum || isVinyl ? "none" : "blur(20px)"}
      borderRadius={pageFullscreen ? 0 : "xl"}
      overflow="hidden"
      boxShadow={pageFullscreen ? "none" : "xl"}
      sx={{
        "@keyframes expandedPlayerSlideUp": {
          from: { transform: "translateY(100%)", opacity: 0 },
          to: { transform: "translateY(0)", opacity: 1 },
        },
        "@keyframes expandedPlayerSlideDown": {
          from: { transform: "translateY(0)", opacity: 1 },
          to: { transform: "translateY(100%)", opacity: 0 },
        },
        // 页面级全屏入场：放大铺满窗口 + 淡入
        "@keyframes immersiveFullscreenIn": {
          from: { transform: "scale(0.93)", opacity: 0.75 },
          to: { transform: "scale(1)", opacity: 1 },
        },
        display: "flex",
        flexDirection: "column",
        WebkitBackdropFilter: isModern || isCover || isImmersive || isSpectrum || isVinyl ? "none" : "blur(20px)",
        animation: (() => {
          const slide = isClosing
            ? "expandedPlayerSlideDown 0.3s cubic-bezier(0.4, 0, 0.2, 1) forwards"
            : "expandedPlayerSlideUp 0.35s cubic-bezier(0.4, 0, 0.2, 1)";
          // 进入页面全屏时叠加放大淡入动画
          const full = pageFullscreen && !isClosing
            ? ", immersiveFullscreenIn 0.35s cubic-bezier(0.25, 0.8, 0.35, 1)"
            : "";
          const dynamic = (dynamicEnabled && (isModern || isImmersive)) ? ", dynamicBg 8s ease infinite" : "";
          return `${slide}${full}${dynamic}`;
        })(),
        ...(dynamicEnabled && (isModern || isImmersive) ? {
          backgroundSize: "400% 400%",
          "@keyframes dynamicBg": {
            "0%": { backgroundPosition: "0% 50%" },
            "50%": { backgroundPosition: "100% 50%" },
            "100%": { backgroundPosition: "0% 50%" },
          },
        } : {}),
      }}
    >
      {/* 沉浸模式全屏水波层：铺满整个播放器（z=1），上下栏与歌词在其上层 */}
      {isImmersive && (
        <ImmersiveRippleField isPlaying={isPlaying} bgRgb={vividBg.rgb} />
      )}
      {/* 透明彩胶：右上角伸出的半透明彩色胶片 + 光晕（z=1），歌词与控制栏在其上层 */}
      {isVinyl && (
        <VinylDisc isPlaying={isPlaying} accentColor={vinylAccent} coverUrl={coverUrl} />
      )}
      {/* 封面渐染：左侧满铺封面原图（z=1，伸到顶栏/控制栏下方），右缘羽化融入右缘主导色背景 */}
      {isCover && coverUrl && (
        <CoverBleedLayer
          coverUrl={coverUrl}
          scrim={coverEdge.isLight ? "rgba(255,255,255,0.3)" : "rgba(0,0,0,0.32)"}
        />
      )}
      {/* 音域回响全屏 3D 地形场景：铺满整个播放器（含顶部/底部栏区域，z=1），
          控制栏透明悬浮其上不遮挡。常驻渲染（active 控制显隐），避免切换样式时
          反复销毁/重建 WebGL context 导致切回无效果。
          Suspense 只包住这一层：chunk 到位前其余播放器界面照常出现，不整页白屏。 */}
      <Suspense fallback={null}>
        <SpectrumScene audioRef={audioRef} isPlaying={isPlaying} coverColor={vividBg} active={isSpectrum} />
      </Suspense>
      {/* 顶部栏：关闭按钮 + 沉浸模式全屏按钮（光标无移动自动隐藏） */}
      <HStack
        justify="space-between"
        p={4}
        flexShrink={0}
        position="relative"
        zIndex={2}
        opacity={uiHidden ? 0 : 1}
        transform={uiHidden ? "translateY(-10px)" : "translateY(0)"}
        pointerEvents={uiHidden ? "none" : "auto"}
        visibility={uiHidden ? "hidden" : "visible"}
        sx={{ transition: "opacity 0.35s ease, transform 0.35s ease, visibility 0.35s ease" }}
      >
        <HStack spacing={3}>
          <Tooltip label="收起">
            <IconButton
              aria-label="Close"
              icon={<ChevronDown size={24} />}
              size="sm"
              variant="ghost"
              onClick={handleCloseWithAnimation}
              sx={{ color: effectiveTextColor, _hover: { bg: effectiveHoverBg } }}
            />
          </Tooltip>
          <Tooltip label={pageFullscreen ? "退出全屏" : "进入全屏"}>
            <IconButton
              aria-label="Fullscreen"
              icon={pageFullscreen ? <Minimize2 size={20} /> : <Maximize2 size={20} />}
              size="sm"
              variant="ghost"
              onClick={handleToggleFullscreen}
              sx={{
                color: pageFullscreen ? activeColor : effectiveTextColor,
                _hover: { bg: effectiveHoverBg },
              }}
            />
          </Tooltip>
        </HStack>
      </HStack>

      {/* 主体：音域回响为全屏 3D 地形律动场景（在播放器容器层渲染，此处留空）；
          沉浸模式为全屏歌词可视化；否则左（封面+信息）+ 右（歌词）。
          外层 wrapper 同时承载样式预览弹层（以主内容区为基准垂直居中，不含底部控制栏） */}
      <Box flex={1} minH={0} position="relative" overflow="hidden" display="flex" flexDirection="column">
      {isSpectrum ? null : isImmersive ? (
        <Box flex={1} minH={0} px={6} pb={2} overflow="hidden" display="flex" flexDirection="column">
          <ImmersiveLyricsView
            lines={karaokeLines}
            loading={loadingLyrics}
            audioRef={audioRef}
            isPlaying={isPlaying}
            coverColor={vividBg}
            baseFontSize={lyricsFontSize}
          />
        </Box>
      ) : isVinyl ? (
        // 透明彩胶：左侧歌名 + 歌词列表（当前行高亮色 = 胶片颜色），右侧留给胶片
        <Box
          flex={1}
          minH={0}
          position="relative"
          zIndex={2}
          px={{ base: 10, lg: "8vw" }}
          pb={2}
          pt={2}
          overflow="hidden"
          display="flex"
          flexDirection="column"
          w="52%"
        >
          <VStack spacing={1} align="flex-start" mb={4} flexShrink={0}>
            <Text
              fontSize={{ base: "26px", lg: "32px" }}
              fontWeight="900"
              color={effectiveTextColor}
              lineHeight={1.25}
              noOfLines={1}
            >
              {currentSong.name}
            </Text>
            <Text fontSize="md" color={effectiveSubTextColor} noOfLines={1}>
              {currentSong.artist}
            </Text>
          </VStack>
          <KaraokeLyricsView
            lines={karaokeLines}
            loading={loadingLyrics}
            fontSize={lyricsFontSize}
            activeColor={vinylAccent}
            highlightColor={vinylAccent}
            textColor="#45454c"
            subTextColor="rgba(66,66,74,0.5)"
            scrollbarSx={memoScrollbarSx}
            audioRef={audioRef}
            isPlaying={isPlaying}
            maxHeight="100%"
            align="left"
            lineScale={false}
          />
        </Box>
      ) : isCover ? (
        // 封面渐染：左侧为满铺封面图层（在容器层渲染），歌名 + 左对齐歌词压在封面羽化区上
        <Box
          flex={1}
          minH={0}
          position="relative"
          zIndex={2}
          ml="auto"
          w="50%"
          pr={{ base: 8, lg: "5vw" }}
          pl={2}
          pt={2}
          pb={2}
          overflow="hidden"
          display="flex"
          flexDirection="column"
        >
          <VStack spacing={1} align="flex-start" mb={4} flexShrink={0}>
            <Text
              fontSize={{ base: "26px", lg: "32px" }}
              fontWeight="900"
              color={effectiveTextColor}
              lineHeight={1.25}
              noOfLines={1}
            >
              {currentSong.name}
            </Text>
            <Text fontSize="md" color={effectiveSubTextColor} noOfLines={1}>
              {currentSong.artist}
            </Text>
          </VStack>
          <KaraokeLyricsView
            lines={karaokeLines}
            loading={loadingLyrics}
            fontSize={lyricsFontSize}
            activeColor={activeColor}
            highlightColor={lyricsHighlightColor}
            textColor={effectiveTextColor}
            subTextColor={effectiveSubTextColor}
            scrollbarSx={memoScrollbarSx}
            audioRef={audioRef}
            isPlaying={isPlaying}
            maxHeight="100%"
            align="left"
            lineScale={false}
          />
        </Box>
      ) : (
      <HStack
        flex={1}
        spacing={8}
        px={8}
        pb={2}
        align="stretch"
        overflow="hidden"
        minH={0}
        justify={showLyricsPanel ? undefined : "center"}
      >
        {/* 左侧：封面 + 歌曲信息 */}
        <VStack
          spacing={6}
          align="center"
          justify="center"
          flex={showLyricsPanel ? 1 : "0 0 auto"}
          flexShrink={showLyricsPanel ? undefined : 0}
          minW={0}
          w={showLyricsPanel ? undefined : "400px"}
          maxW={showLyricsPanel ? undefined : "460px"}
        >
          {/* 碟片模式 */}
          {coverFilmEffect ? (
            <Box
              position="relative"
              w={{ base: "240px", md: "320px", lg: "360px" }}
              h={{ base: "240px", md: "320px", lg: "360px" }}
            >
              {/* 唱臂（磁头）— SVG 弯臂 + 圆点支座 + 数据线接头 */}
              <Box
                position="absolute"
                top={{ base: "-15px", md: "-18px", lg: "-20px" }}
                right={{ base: "-8px", md: "-10px", lg: "-12px" }}
                w={{ base: "48px", md: "56px", lg: "62px" }}
                h={{ base: "180px", md: "220px", lg: "250px" }}
                zIndex={5}
                sx={{
                  transformOrigin: "top right",
                  transform: isPlaying
                    ? "rotate(30deg)"
                    : "rotate(-10deg)",
                  transition: "transform 0.6s cubic-bezier(0.4, 0, 0.2, 1)",
                }}
              >
                <svg
                  viewBox="0 0 48 220"
                  style={{
                    overflow: "visible",
                    width: "100%",
                    height: "100%",
                  }}
                  preserveAspectRatio="xMidYMid meet"
                >
                  {/* 圆点支座（旋转轴） */}
                  <circle cx="42" cy="8" r="7" fill="url(#pivotGrad)" stroke="rgba(255,255,255,0.2)" strokeWidth="0.5" />
                  <circle cx="40" cy="6" r="2" fill="rgba(255,255,255,0.3)" />
                  {/* 唱臂杆 — 垂直段 + 30° 弯折 */}
                  <path
                    d="M 42 14 L 42 135 Q 42 145, 30 155 L 18 175"
                    fill="none"
                    stroke="url(#armGrad)"
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {/* 唱臂内层高光 */}
                  <path
                    d="M 42 14 L 42 135 Q 42 145, 30 155 L 18 175"
                    fill="none"
                    stroke="rgba(255,255,255,0.12)"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {/* 数据线接头磁头 — 金属外壳 + 插槽 + 触点 */}
                  {/* 金属外壳主体 */}
                  <rect
                    x="9" y="170" width="18" height="22" rx="4"
                    fill="url(#headShellGrad)"
                    stroke="rgba(0,0,0,0.3)"
                    strokeWidth="0.5"
                  />
                  {/* 外壳顶部高光 */}
                  <rect x="10.5" y="171.5" width="15" height="4" rx="2" fill="url(#headTopShine)" />
                  {/* 左右金属侧面高光 */}
                  <rect x="9.5" y="172" width="1.5" height="18" rx="0.75" fill="rgba(255,255,255,0.25)" />
                  <rect x="25" y="172" width="1.5" height="18" rx="0.75" fill="rgba(0,0,0,0.15)" />
                  {/* 底部插槽开口（黑色凹槽） */}
                  <rect x="12" y="184" width="12" height="6" rx="1.5" fill="#000" />
                  {/* 插槽内的金属触点条 */}
                  <rect x="13" y="185.5" width="10" height="1" rx="0.5" fill="#555" />
                  <rect x="13" y="187.5" width="10" height="1" rx="0.5" fill="#444" />
                  {/* 底部连接处缩窄颈 */}
                  <rect x="14" y="192" width="8" height="4" rx="1" fill="url(#neckGrad)" />
                  {/* 唱针针尖 */}
                  <path d="M 18 196 L 18 202 L 16.5 204" fill="none" stroke="#999" strokeWidth="0.8" strokeLinecap="round" />

                  {/* 渐变定义 */}
                  <defs>
                    <radialGradient id="pivotGrad" cx="35%" cy="30%">
                      <stop offset="0%" stopColor="#aaa" />
                      <stop offset="60%" stopColor="#555" />
                      <stop offset="100%" stopColor="#222" />
                    </radialGradient>
                    <linearGradient id="armGrad" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#666" />
                      <stop offset="50%" stopColor="#3a3a3a" />
                      <stop offset="100%" stopColor="#222" />
                    </linearGradient>
                    <linearGradient id="headShellGrad" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#e8e8e8" />
                      <stop offset="35%" stopColor="#aaa" />
                      <stop offset="65%" stopColor="#888" />
                      <stop offset="100%" stopColor="#555" />
                    </linearGradient>
                    <linearGradient id="headTopShine" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="rgba(255,255,255,0.1)" />
                      <stop offset="40%" stopColor="rgba(255,255,255,0.45)" />
                      <stop offset="60%" stopColor="rgba(255,255,255,0.45)" />
                      <stop offset="100%" stopColor="rgba(255,255,255,0.05)" />
                    </linearGradient>
                    <linearGradient id="neckGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#666" />
                      <stop offset="100%" stopColor="#333" />
                    </linearGradient>
                  </defs>
                </svg>
              </Box>

              {/* 黑胶碟片底盘 */}
              <Box
                position="absolute"
                top={0}
                left={0}
                w="100%"
                h="100%"
                borderRadius="50%"
                sx={{
                  background:
                    "radial-gradient(circle at center, #1a1a1a 0%, #0a0a0a 100%)",
                  boxShadow:
                    "0 4px 16px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.05)",
                }}
              />
              {/* 碟片同心圆纹理 — 预渲染为伪元素避免重绘 */}
              <Box
                position="absolute"
                top={0}
                left={0}
                w="100%"
                h="100%"
                borderRadius="50%"
                pointerEvents="none"
                sx={{
                  background:
                    "repeating-radial-gradient(circle at center, transparent 0px, transparent 3px, rgba(255,255,255,0.02) 3px, rgba(255,255,255,0.02) 4px)",
                  willChange: "auto",
                }}
              />
              {/* 旋转的封面区域 — 用包裹层居中，内层只做旋转 */}
              <Box
                position="absolute"
                top="50%"
                left="50%"
                sx={{
                  transform: "translate(-50%, -50%)",
                }}
              >
                <Box
                  w={{ base: "150px", md: "200px", lg: "220px" }}
                  h={{ base: "150px", md: "200px", lg: "220px" }}
                  borderRadius="50%"
                  overflow="hidden"
                  sx={{
                    animation: "vinylSpin 12s linear infinite",
                    animationPlayState: isPlaying ? "running" : "paused",
                    boxShadow: "0 0 0 2px rgba(255,255,255,0.08)",
                    willChange: "transform",
                    backfaceVisibility: "hidden",
                  }}
                >
                  <ChakraImage
                    src={coverProxyUrl(currentSong.cover, proxyPort)}
                    alt=""
                    w="100%"
                    h="100%"
                    objectFit="cover"
                    fallback={<Box w="100%" h="100%" bg="gray.700" />}
                  />
                  {/* 封面上的高光反射 */}
                  <Box
                    position="absolute"
                    top={0}
                    left={0}
                    w="100%"
                    h="100%"
                    pointerEvents="none"
                    sx={{
                      background:
                        "linear-gradient(135deg, rgba(255,255,255,0.15) 0%, transparent 40%, transparent 60%, rgba(0,0,0,0.2) 100%)",
                    }}
                  />
                </Box>
              </Box>
            </Box>
          ) : (
            /* 普通模式 */
            <Box
              position="relative"
              borderRadius="2xl"
              overflow="hidden"
              boxShadow="2xl"
              sx={{
                transition: "transform 0.3s ease",
                _hover: { transform: "scale(1.02)" },
              }}
            >
              <ChakraImage
                src={coverProxyUrl(currentSong.cover, proxyPort)}
                alt=""
                w={{ base: "200px", md: "280px", lg: "320px" }}
                h={{ base: "200px", md: "280px", lg: "320px" }}
                objectFit="cover"
                fallback={<Box w="min(17.5rem, 100%)" h="280px" bg="gray.700" borderRadius="2xl" />}
              />
            </Box>
          )}

          <VStack spacing={1} align="center" maxW="min(25rem, 100%)">
            <Text color={effectiveTextColor} fontSize="xl" fontWeight="bold" noOfLines={1} textAlign="center">
              {currentSong.name}
            </Text>
            <Text color={effectiveSubTextColor} fontSize="md" noOfLines={1} textAlign="center">
              {currentSong.artist}
            </Text>
            {currentSong.album && (
              <Text color={effectiveSubTextColor} fontSize="sm" noOfLines={1} textAlign="center">
                {currentSong.album}
              </Text>
            )}
          </VStack>
        </VStack>

        {/* 右侧：歌词 / 评论（本地歌曲仅在存在歌词文件时显示） */}
        {showLyricsPanel && (
        <VStack flex={1} align="stretch" minW={0} h="100%" overflow="hidden" justify="flex-start" spacing={2}>
          {/* Tab 切换 */}
          <HStack spacing={1} flexShrink={0} justify="center">
            <Button
              size="xs"
              variant={lyricsTabActive ? "solid" : "ghost"}
              onClick={() => setRightTab("lyrics")}
              leftIcon={<MusicIcon size={13} />}
              sx={
                lyricsTabActive
                  ? { bg: activeColor, color: "white", _hover: { opacity: 0.85 } }
                  : { color: effectiveSubTextColor, _hover: { bg: effectiveHoverBg } }
              }
              borderRadius="full"
            >
              歌词
            </Button>
            {currentSong.provider === "netease" && (
              <Button
                size="xs"
                variant={rightTab === "comments" ? "solid" : "ghost"}
                onClick={() => setRightTab("comments")}
                leftIcon={<MessageCircle size={13} />}
                sx={
                  rightTab === "comments"
                    ? { bg: activeColor, color: "white", _hover: { opacity: 0.85 } }
                    : { color: effectiveSubTextColor, _hover: { bg: effectiveHoverBg } }
                }
                borderRadius="full"
              >
                评论
              </Button>
            )}
          </HStack>

          {/* 评论 Tab 仅网易云可用；非网易云歌曲（含本地歌）始终渲染歌词面板，
              避免从网易云"评论"Tab 切换歌曲时误渲染评论面板 */}
          {lyricsTabActive ? (
            <KaraokeLyricsView
              lines={karaokeLines}
              loading={loadingLyrics}
              fontSize={lyricsFontSize}
              activeColor={activeColor}
              highlightColor={lyricsHighlightColor}
              textColor={effectiveTextColor}
              subTextColor={effectiveSubTextColor}
              scrollbarSx={memoScrollbarSx}
              audioRef={audioRef}
              isPlaying={isPlaying}
            />
          ) : (
            <CommentPanel
              song={currentSong}
              proxyPort={proxyPort}
              activeColor={activeColor}
              subTextColor={effectiveSubTextColor}
              textColor={effectiveTextColor}
              hoverBg={effectiveHoverBg}
              loginInfo={loginInfo}
              scrollbarSx={memoScrollbarSx}
            />
          )}
        </VStack>
        )}
      </HStack>
      )}

      {/* 样式预览弹层：贴主内容区左侧、flex 垂直居中；宽度随窗口收缩（最多 248px）。
          外层 top:0/bottom:0 拉伸提供明确高度基准，卡片超出时内部滚动——窗口小则弹窗整体缩小，不裁剪 */}
      <Box
        position="absolute"
        top={0}
        bottom={0}
        left={12}
        zIndex={30}
        w="min(248px, calc(100% - 24px))"
        display="flex"
        alignItems="center"
        pointerEvents="none"
        data-style-menu
      >
        <AnimatePresence>
          {styleMenuOpen && (
            <motion.div
              key="style-menu"
              initial={{ opacity: 0, x: -28 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -18 }}
              transition={{ duration: 0.24, ease: "easeOut" }}
              style={{ width: "100%", maxHeight: "100%", display: "flex", flexDirection: "column" }}
            >
              <Box
                bg="rgba(18,18,26,0.92)"
                border="1px solid rgba(255,255,255,0.08)"
                color="white"
                borderRadius="xl"
                p={1.5}
                w="100%"
                maxH="100%"
                overflowY="auto"
                pointerEvents="auto"
                sx={{
                  backdropFilter: "blur(14px)",
                  WebkitBackdropFilter: "blur(14px)",
                  // 隐藏滚动条（仍可滚动），避免视觉干扰
                  scrollbarWidth: "none",
                  "&::-webkit-scrollbar": { display: "none" },
                }}
              >
                <VStack spacing={1.5} align="stretch">
                  {availableStylePreviews.map((s) => {
                    const active = currentStyle === s.key;
                    return (
                      <Box
                        key={s.key}
                        as="button"
                        type="button"
                        aria-label={s.label}
                        onClick={() => {
                          useMusicStore.getState().setExpandedStyle(s.key);
                          setStyleMenuOpen(false);
                        }}
                        cursor="pointer"
                        borderRadius="lg"
                        p="3px"
                        bg={active ? "rgba(255,255,255,0.1)" : "transparent"}
                        transition="background 0.2s ease"
                        _hover={{ bg: "rgba(255,255,255,0.14)" }}
                        sx={{
                          outline: active ? `2px solid ${activeColor}` : "2px solid transparent",
                          outlineOffset: "1px",
                        }}
                      >
                        <ChakraImage
                          src={s.src}
                          alt={s.label}
                          w="100%"
                          aspectRatio={16 / 10}
                          borderRadius="lg"
                          objectFit="cover"
                          display="block"
                          pointerEvents="none"
                        />
                        <Text
                          fontSize="xs"
                          textAlign="center"
                          mt={1}
                          color={active ? activeColor : "whiteAlpha.700"}
                          fontWeight={active ? "semibold" : "normal"}
                        >
                          {s.label}
                        </Text>
                      </Box>
                    );
                  })}
                </VStack>
              </Box>
            </motion.div>
          )}
        </AnimatePresence>
      </Box>
      </Box>

      {/* 底部：播放控制 + 进度条（全宽居中，光标无移动自动隐藏） */}
      <VStack
        spacing={4}
        w="100%"
        flexShrink={0}
        pb={4}
        px={8}
        position="relative"
        zIndex={2}
        opacity={uiHidden ? 0 : 1}
        transform={uiHidden ? "translateY(14px)" : "translateY(0)"}
        pointerEvents={uiHidden ? "none" : "auto"}
        visibility={uiHidden ? "hidden" : "visible"}
        sx={{ transition: "opacity 0.35s ease, transform 0.35s ease, visibility 0.35s ease" }}
      >
        {/* 控制按钮：主按钮居中，红心在左侧，音质在右侧 */}
        <Box position="relative" w="100%">
          {/* 左下方红心 + 样式切换 */}
          <Box position="absolute" left={0} top="50%" transform="translateY(-50%)" zIndex={1} display="flex" alignItems="center" gap={1}>
            {loginInfo?.logged_in && (
              <Tooltip label={isLiked ? "取消红心" : "红心"}>
                <IconButton
                  aria-label="Like"
                  icon={<Heart size={20} fill={isLiked ? "#e53e3e" : "none"} />}
                  size="md"
                  variant="ghost"
                  onClick={() => useMusicStore.getState().toggleLike(currentSong.id)}
                  sx={{
                    color: isLiked ? "#e53e3e" : effectiveTextColor,
                    _hover: { bg: effectiveHoverBg },
                  }}
                />
              </Tooltip>
            )}
            {/* 碟片模式按钮：沉浸/音域回响（全屏场景无封面）、透明彩胶（自带胶片）与封面渐染（左侧已是满铺封面）下隐藏 */}
            {!isImmersive && !isSpectrum && !isVinyl && !isCover && (
            <Tooltip label={coverFilmEffect ? "关闭碟片模式" : "开启碟片模式"}>
              <IconButton
                aria-label="Toggle film effect"
                icon={<Film size={18} />}
                size="sm"
                variant="ghost"
                onClick={() => useMusicStore.getState().setCoverFilmEffect(!coverFilmEffect)}
                sx={{
                  color: coverFilmEffect ? activeColor : effectiveTextColor,
                  _hover: { bg: effectiveHoverBg },
                }}
              />
            </Tooltip>
            )}
            <Box position="relative" display="inline-flex" data-style-menu-trigger>
              <Tooltip label="切换样式" placement="top">
                <Button
                  aria-label="Toggle style"
                  size="sm"
                  variant="ghost"
                  leftIcon={
                    currentStyle === "glass" ? <Droplets size={16} /> :
                    currentStyle === "modern" ? <Palette size={16} /> :
                    currentStyle === "spectrum" ? <AudioWaveform size={16} /> :
                    currentStyle === "vinyl" ? <Disc3 size={16} /> :
                    currentStyle === "cover" ? <ImageIcon size={16} /> :
                    <Waves size={16} />
                  }
                  onClick={toggleStyleMenu}
                  borderRadius="lg"
                  px={3}
                  sx={{ color: effectiveTextColor, _hover: { bg: effectiveHoverBg } }}
                >
                  {currentStyle === "glass" ? "通透" : currentStyle === "modern" ? "现代" : currentStyle === "spectrum" ? "音域回响" : currentStyle === "vinyl" ? "透明彩胶" : currentStyle === "cover" ? "封面渐染" : "沉浸"}
                </Button>
              </Tooltip>
              {/* 样式切换按钮右上角红色 NEW 标签 */}
              <Box
                position="absolute"
                top="-6px"
                right="-11px"
                zIndex={3}
                bg="red.500"
                color="white"
                fontSize="0.5625rem"
                fontWeight="bold"
                lineHeight="1.4"
                px={1}
                borderRadius="full"
                pointerEvents="none"
                boxShadow="0 1px 3px rgba(0,0,0,0.35)"
              >
                NEW
              </Box>
            </Box>
            {isModern && (
              <HStack spacing={1}>
                <Text fontSize="xs" color={effectiveSubTextColor} fontWeight="medium">动态</Text>
                <Switch
                  size="sm"
                  isChecked={dynamicEnabled}
                  onChange={(e) => useMusicStore.getState().setDynamicEnabled(e.target.checked)}
                  sx={{
                    "& .chakra-switch__track": { bg: "rgba(255,255,255,0.3)" },
                    "& .chakra-switch__track[data-checked]": { bg: `${activeColor} !important` },
                  }}
                />
              </HStack>
            )}
          </Box>
          <HStack spacing={4} justify="center">
          <Tooltip label={playMode === "one" ? "单曲循环" : playMode === "shuffle" ? "随机播放" : playMode === "heartbeat" ? "心动模式" : "列表循环"}>
            <IconButton
              aria-label="Play mode"
              icon={<ModeIcon size={20} />}
              size="md"
              variant="ghost"
              sx={{ color: playMode !== "list" ? activeColor : effectiveSubTextColor, _hover: { bg: effectiveHoverBg } }}
              onClick={() => useMusicStore.getState().togglePlayMode()}
            />
          </Tooltip>
          <Tooltip label={`上一曲 (${musicPrevHotkey})`}>
          <IconButton
            aria-label="Prev"
            icon={<SkipBackBtn size={24} />}
            size="md"
            variant="ghost"
            onClick={() => useMusicStore.getState().prevTrack()}
            sx={{ color: effectiveTextColor, _hover: { bg: effectiveHoverBg } }}
          />
          </Tooltip>
          <Tooltip label={`播放/暂停 (${musicPlayPauseHotkey})`}>
          <IconButton
            aria-label="Play/Pause"
            icon={isPlaying ? <PauseIcon size={24} /> : <PlayBtn size={24} />}
            size="md"
            variant="ghost"
            sx={{ color: effectiveTextColor, _hover: { bg: activeColor, color: contrastText } }}
            onClick={() => useMusicStore.getState().togglePlay()}
          />
          </Tooltip>
          <Tooltip label={`下一曲 (${musicNextHotkey})`}>
          <IconButton
            aria-label="Next"
            icon={<SkipForwardBtn size={24} />}
            size="md"
            variant="ghost"
            onClick={() => useMusicStore.getState().nextTrack()}
            sx={{ color: effectiveTextColor, _hover: { bg: effectiveHoverBg } }}
          />
          </Tooltip>
          {/* 音量控制：悬停向右展开滑块 */}
          <Box
            role="group"
            position="relative"
            onWheel={handleWheelVolume}
            sx={{
              "&:hover .volume-slider": {
                width: "80px",
                opacity: 1,
                ml: "6px",
              },
            }}
          >
            <IconButton
              aria-label="Mute"
              icon={volume === 0 ? <VolumeX size={20} /> : <Volume2 size={20} />}
              size="md"
              variant="ghost"
              onClick={() => {
                const s = useMusicStore.getState();
                s.setVolume(volume === 0 ? s.prevVolume : 0);
              }}
              sx={{ color: effectiveTextColor, _hover: { bg: effectiveHoverBg } }}
            />
            <Box
              className="volume-slider"
              as="input"
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => useMusicStore.getState().setVolume(parseFloat((e.target as HTMLInputElement).value))}
              tabIndex={-1}
              style={sliderBgStyle(activeColor, volume * 100, sliderTrackBg)}
              sx={{
                ...rangeSliderSx,
                position: "absolute",
                left: "100%",
                top: "50%",
                transform: "translateY(-50%)",
                width: "0px",
                opacity: 0,
                ml: "0px",
                transition: "width 0.25s ease, opacity 0.2s ease, margin-left 0.25s ease",
                cursor: "pointer",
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
          </Box>
        </HStack>

          {/* 歌词高亮颜色 + 歌词字体大小 + 音质选择 - 右侧（沉浸/音域回响模式隐藏歌词高亮/字号） */}
          <Box position="absolute" right={0} top="50%" transform="translateY(-50%)">
            <HStack spacing={2} align="center">
              {!isImmersive && !isSpectrum && (
              <>
              {/* 歌词高亮颜色选择器（透明彩胶下联动胶片颜色：选色即固定为手动色） */}
              <Tooltip label={isVinyl ? "胶片/歌词颜色" : "歌词高亮颜色"}>
                <Box>
                  <CustomColorPicker
                    color={isVinyl ? (vinylColorMode === "custom" ? vinylCustomColor : vinylAccent) : lyricsHighlightColor}
                    onChange={(c) => {
                      if (isVinyl) {
                        const st = useMusicStore.getState();
                        st.setVinylCustomColor(c);
                        st.setVinylColorMode("custom");
                      } else {
                        useMusicStore.getState().setLyricsHighlightColor(c);
                      }
                    }}
                    compact
                  />
                </Box>
              </Tooltip>
              {/* 透明彩胶：手动颜色模式下提供一键切回跟随封面 */}
              {isVinyl && vinylColorMode === "custom" && (
                <Tooltip label="跟随封面颜色">
                  <IconButton
                    aria-label="Follow cover color"
                    icon={<Aperture size={16} />}
                    size="sm"
                    variant="ghost"
                    onClick={() => useMusicStore.getState().setVinylColorMode("auto")}
                    sx={{ color: effectiveSubTextColor, _hover: { bg: effectiveHoverBg, color: effectiveTextColor } }}
                  />
                </Tooltip>
              )}
              <Tooltip label={`歌词字号: ${lyricsFontSize}px`}>
                <HStack spacing={1} align="center">
                  <Text fontSize="xs" color={effectiveSubTextColor} fontWeight="bold" flexShrink={0}>A</Text>
                  <Box
                    as="input"
                    type="range"
                    min={17}
                    max={48}
                    step={1}
                    value={lyricsFontSize}
                    onChange={(e) => useMusicStore.getState().setLyricsFontSize(parseInt((e.target as HTMLInputElement).value))}
                    tabIndex={-1}
                    w="3.75rem"
                    style={sliderBgStyle(activeColor, ((lyricsFontSize - 17) / 31) * 100, sliderTrackBg)}
                    sx={{
                      ...rangeSliderSx,
                      "&::-webkit-slider-thumb": { ...rangeSliderSx["&::-webkit-slider-thumb"], background: activeColor },
                      "&::-moz-range-thumb": { ...rangeSliderSx["&::-moz-range-thumb"], background: activeColor },
                      "&::-webkit-slider-runnable-track": { ...rangeSliderSx["&::-webkit-slider-runnable-track"], background: "transparent" },
                      "&::-moz-range-track": { ...rangeSliderSx["&::-moz-range-track"], background: "transparent" },
                    }}
                  />
                </HStack>
              </Tooltip>
              </>
              )}
              {/* 倍速播放：0.5x~2x，写进 <audio>.playbackRate 并持久化 */}
              <Popover placement="top-end" isLazy strategy="fixed">
                <Tooltip label="播放倍速">
                  <PopoverTrigger>
                    <IconButton
                      aria-label="Playback speed"
                      icon={<Box as="span" fontSize="0.6875rem" fontWeight="bold">{playbackSpeed}x</Box>}
                      size="md"
                      variant="ghost"
                      sx={{ color: playbackSpeed === 1 ? effectiveTextColor : activeColor, minW: "auto", px: 1.5, _hover: { bg: effectiveHoverBg } }}
                    />
                  </PopoverTrigger>
                </Tooltip>
                <Portal>
                  <Fade in>
                    <PopoverContent w="min(9.375rem, 100%)" bg={menuBg} border="1px solid" borderColor={menuBorder} borderRadius="lg" boxShadow="lg">
                      <PopoverBody p={1}>
                        {SPEED_OPTIONS.map((sp) => (
                          <HStack
                            key={sp}
                            spacing={2}
                            px={3}
                            py={1.5}
                            cursor="pointer"
                            borderRadius="md"
                            bg={sp === playbackSpeed ? `${activeColor}22` : "transparent"}
                            _hover={{ bg: "rgba(0,0,0,0.05)" }}
                            onClick={() => useMusicStore.getState().setPlaybackSpeed(sp)}
                          >
                            <Text fontSize="sm" fontWeight={sp === playbackSpeed ? "bold" : "normal"} color={menuText}>{sp}x</Text>
                            {sp === 1 && <Text fontSize="xs" color={menuMuted}>原速</Text>}
                          </HStack>
                        ))}
                      </PopoverBody>
                    </PopoverContent>
                  </Fade>
                </Portal>
              </Popover>
              {/* 睡眠定时：到点淡出暂停，或播完当前歌曲停止 */}
              <Popover placement="top-end" isLazy strategy="fixed">
                <Tooltip
                  label={
                    sleepAfterTrack
                      ? "播完当前歌曲后停止"
                      : sleepMinutes
                        ? `${sleepMinutes} 分钟定时，剩余 ${formatSleepLeft(sleepRemainingSec)}`
                        : "睡眠定时"
                  }
                >
                  <PopoverTrigger>
                    <HStack spacing={0}>
                      <IconButton
                        aria-label="Sleep timer"
                        icon={<Timer size={20} />}
                        size="md"
                        variant="ghost"
                        sx={{
                          color: sleepMinutes || sleepAfterTrack ? activeColor : effectiveTextColor,
                          _hover: { bg: effectiveHoverBg },
                          opacity: sleepMinutes || sleepAfterTrack ? 1 : 0.7,
                        }}
                      />
                      {sleepMinutes && (
                        <Text fontSize="xs" color={activeColor} fontWeight="bold" mr={1}>
                          {formatSleepLeft(sleepRemainingSec)}
                        </Text>
                      )}
                    </HStack>
                  </PopoverTrigger>
                </Tooltip>
                <Portal>
                  <Fade in>
                    <PopoverContent w="min(11.875rem, 100%)" bg={menuBg} border="1px solid" borderColor={menuBorder} borderRadius="lg" boxShadow="lg">
                      <PopoverBody p={1}>
                        {SLEEP_OPTIONS.map((m) => (
                          <HStack
                            key={m}
                            spacing={2}
                            px={3}
                            py={1.5}
                            cursor="pointer"
                            borderRadius="md"
                            bg={m === sleepMinutes ? `${activeColor}22` : "transparent"}
                            _hover={{ bg: "rgba(0,0,0,0.05)" }}
                            onClick={() => useMusicStore.getState().setSleepTimer(m)}
                          >
                            <Text fontSize="sm" fontWeight={m === sleepMinutes ? "bold" : "normal"} color={menuText}>{m} 分钟后停止</Text>
                          </HStack>
                        ))}
                        <Box my={1} borderTop="1px solid" borderColor={menuBorder} />
                        <HStack
                          spacing={2}
                          px={3}
                          py={1.5}
                          cursor="pointer"
                          borderRadius="md"
                          bg={sleepAfterTrack ? `${activeColor}22` : "transparent"}
                          _hover={{ bg: "rgba(0,0,0,0.05)" }}
                          onClick={() => useMusicStore.getState().setSleepAfterTrack(!sleepAfterTrack)}
                        >
                          <Text fontSize="sm" fontWeight={sleepAfterTrack ? "bold" : "normal"} color={menuText}>播完当前歌曲</Text>
                          {sleepAfterTrack && <Text fontSize="xs" color={menuMuted}>已开启</Text>}
                        </HStack>
                        {(sleepMinutes || sleepAfterTrack) && (
                          <>
                            <Box my={1} borderTop="1px solid" borderColor={menuBorder} />
                            <HStack
                              spacing={2}
                              px={3}
                              py={1.5}
                              cursor="pointer"
                              borderRadius="md"
                              _hover={{ bg: "rgba(0,0,0,0.05)" }}
                              onClick={() => {
                                const s = useMusicStore.getState();
                                s.setSleepTimer(null);
                                s.setSleepAfterTrack(false);
                              }}
                            >
                              <Text fontSize="sm" color={menuText}>关闭定时</Text>
                            </HStack>
                          </>
                        )}
                      </PopoverBody>
                    </PopoverContent>
                  </Fade>
                </Portal>
              </Popover>
              <Popover placement="top-end" isLazy strategy="fixed">
                <Tooltip label="音质选择">
                  <PopoverTrigger>
                    <IconButton
                      aria-label="Quality"
                      icon={<Box as="span" fontSize="0.6875rem" fontWeight="bold">{currentQuality || QUALITY_OPTIONS.find((o) => o.value === playbackQuality)?.label || "高清臻音"}</Box>}
                      size="md"
                      variant="ghost"
                      sx={{ color: activeColor, minW: "auto", px: 2, _hover: { bg: effectiveHoverBg } }}
                    />
                  </PopoverTrigger>
                </Tooltip>
                <Portal>
                  <Fade in>
                    <PopoverContent w="min(11.25rem, 100%)" bg={menuBg} border="1px solid" borderColor={menuBorder} borderRadius="lg" boxShadow="lg">
                      <PopoverBody p={1}>
                        {QUALITY_OPTIONS.map((opt) => {
                          const isSvip = loginInfo?.is_svip ?? false;
                          const locked = opt.svip && !isSvip;
                          return (
                            <HStack
                              key={opt.value}
                              spacing={3}
                              px={3}
                              py={1.5}
                              cursor={locked ? "not-allowed" : "pointer"}
                              opacity={locked ? 0.4 : 1}
                              bg={opt.value === playbackQuality ? `${activeColor}22` : "transparent"}
                              _hover={locked ? {} : { bg: "rgba(0,0,0,0.05)" }}
                              borderRadius="md"
                              onClick={() => { if (!locked) useMusicStore.getState().setPlaybackQuality(opt.value); }}
                            >
                              <Text fontSize="sm" fontWeight={opt.value === playbackQuality ? "bold" : "normal"} color={menuText}>{opt.label}</Text>
                              <Text fontSize="xs" color={menuMuted}>{opt.desc}</Text>
                            </HStack>
                          );
                        })}
                      </PopoverBody>
                    </PopoverContent>
                  </Fade>
                </Portal>
              </Popover>
            <Tooltip label={desktopLyricsVisible ? "关闭桌面歌词" : "开启桌面歌词"}>
              <IconButton
                aria-label="Desktop lyrics"
                icon={<MonitorSpeaker size={20} />}
                size="md"
                variant="ghost"
                onClick={() => useMusicStore.getState().toggleDesktopLyrics()}
                sx={{
                  color: desktopLyricsVisible ? activeColor : effectiveTextColor,
                  _hover: { bg: effectiveHoverBg },
                  opacity: desktopLyricsVisible ? 1 : 0.7,
                }}
              />
            </Tooltip>
            <Tooltip label="播放队列" isDisabled={queuePanelOpen}>
              <IconButton
                aria-label="Queue"
                icon={<ListMusic size={20} />}
                size="md"
                variant="ghost"
                onClick={() => useMusicStore.getState().setQueuePanelOpen(true)}
                sx={{ color: effectiveTextColor, _hover: { bg: effectiveHoverBg } }}
              />
            </Tooltip>
            </HStack>
          </Box>
        </Box>

        {/* 进度条 — 独立组件，自己管理 timeupdate，不触发 ExpandedPlayer 重渲染 */}
        <ProgressSection
          activeColor={activeColor}
          subTextColor={effectiveSubTextColor}
          sliderTrackBg={sliderTrackBg}
          audioRef={audioRef}
          currentSongId={currentSong.id}
        />
      </VStack>
    </Box>
  );

  // 页面级全屏：将播放器挂载到 body 根部（脱离带 transform 的页面祖先），
  // 确保 fixed 相对整个视口铺满窗口
  return pageFullscreen
    ? createPortal(playerEl, document.body)
    : playerEl;
});
