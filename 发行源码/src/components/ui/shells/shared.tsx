import { Box, Flex, Image, Text, useColorMode } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import type { NavItem } from "@/config/nav-items";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useUiStyle } from "@/contexts/ui-style-context";
import { accentTextColor } from "@/lib/accent-text";
import { resolveNavGlyphColor } from "@/lib/nav-glyph-color";

/** 导航图标：lucide 组件与自定义 webp 图标两种来源统一出口 */
export function NavGlyph({
  item,
  size = 20,
  active = false,
  accent,
  onAccent,
}: {
  item: NavItem;
  size?: number;
  active?: boolean;
  accent?: string;
  onAccent?: string;
}) {
  const { colorMode } = useColorMode();
  if (item.icon) {
    const Icon = item.icon;
    const color = resolveNavGlyphColor(true, active, accent, onAccent);
    return (
      <span style={{ color, display: "inline-flex", flexShrink: 0 }}>
        <Icon size={size} strokeWidth={1.75} />
      </span>
    );
  }
  const src = colorMode === "dark" && item.customIconDark ? item.customIconDark : item.customIcon;
  if (!src) return null;
  return (
    <Image src={src} alt="" boxSize={item.customIconSize ?? "20px"} fallbackSrc={item.customIcon} />
  );
}

interface ContentFrameProps {
  children: ReactNode;
  /** 给固定导航让位的内边距 */
  paddingTop?: string;
  paddingBottom?: string;
  paddingLeft?: string;
  paddingRight?: string;
  maxWidth?: string;
  centerContent?: boolean;
}

/**
 * 换页时重放 .lunathbox-page 进入动画，但不重挂载子树。
 * 早先的做法是给内容层加 key={pathname} 触发重挂载，代价是 App.tsx 里
 * "主页/工具页常驻挂载"的设计被整个抵消——每次换路由都要把主页与工具页
 * 连同十几张卡片重新渲染一遍。这里只重置 CSS 动画，DOM 节点保持不动。
 */
export function usePageReplay(pathname: string) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.classList.remove("lunathbox-page");
    // 读一次布局属性让浏览器认账，否则同一帧内加回同名 class 不会重新播放动画
    void el.offsetWidth;
    el.classList.add("lunathbox-page");
  }, [pathname]);
  return ref;
}

/**
 * 内容滚动容器。id 必须是 app-main-scroll：FloatingScrollbar、use-esc-back
 * 以及各页面的滚动定位都挂在它上面，换风格不能改这个契约。
 */
export function ContentFrame({
  children,
  paddingTop = "56px",
  paddingBottom = "32px",
  paddingLeft = "32px",
  paddingRight = "40px",
  maxWidth,
  centerContent,
}: ContentFrameProps) {
  const { config } = useThemeColor();
  const { pathname } = useLocation();
  const pageRef = usePageReplay(pathname);
  return (
    <Box
      id="app-main-scroll"
      tabIndex={-1}
      outline="none"
      position="relative"
      zIndex={1}
      pt={paddingTop}
      pb={paddingBottom}
      pl={paddingLeft}
      pr={paddingRight}
      overflowY="auto"
      overflowX="hidden"
      h="100vh"
      sx={{
        scrollbarGutter: "stable",
        "&::-webkit-scrollbar": { width: "6px", height: "6px" },
        "&::-webkit-scrollbar-track": { background: "transparent", margin: "10px 0" },
        "&::-webkit-scrollbar-thumb": {
          background: config.primaryColor,
          borderRadius: "3px",
          minHeight: "40px",
        },
      }}
    >
      <Box
        ref={pageRef}
        position="relative"
        minHeight="100%"
        maxWidth={maxWidth}
        mx={centerContent ? "auto" : undefined}
        className="lunathbox-page"
      >
        {children}
      </Box>
    </Box>
  );
}

/** 顶栏下方固定条的通用外观（坞/分段导航/状态栏共用） */
export function useSurface() {
  const { colorMode } = useColorMode();
  const { config } = useThemeColor();
  const dark = colorMode === "dark";
  return {
    dark,
    /** 可读文字色：亮色模式下压暗到足够对比度。 */
    accent: accentTextColor(config.primaryColor, colorMode),
    /** 实心填充/描边/阴影仍使用原始主题色。 */
    accentFill: config.primaryColor,
    panel: dark ? "rgba(17,17,17,0.72)" : "rgba(255,255,255,0.78)",
    border: dark ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.10)",
    text: dark ? "rgba(255,255,255,0.86)" : "rgba(15,23,42,0.86)",
    muted: dark ? "rgba(255,255,255,0.5)" : "rgba(15,23,42,0.52)",
  };
}

/**
 * 卡片表面。次元玻璃风格下把页面自己的不透明底色换成"半透明 + 毛玻璃"，
 * 让壁纸从每张卡片后面透出来（参考图的核心观感）；其余风格保持原样。
 * 毛玻璃本身由 index.css 的 .lunath-frost 提供，并且只在 data-bg-on="1" 时启用，
 * 没有壁纸时退回纯半透明会看不清字，所以那一层带门控。
 */
export function useCardFrost(baseBg: string) {
  const { colorMode } = useColorMode();
  const { style } = useUiStyle();
  if (style !== "glass") return { bg: baseBg, className: undefined };
  return {
    bg: colorMode === "dark" ? "rgba(17,17,17,0.55)" : "rgba(255,255,255,0.58)",
    className: "lunath-frost",
  };
}

/**
 * 风格底纹：夹在背景层(zIndex 0，先渲染)与内容(zIndex 1)之间，
 * 让各套风格即使共用同一张背景图也有各自的质感。
 */
export function StyleWash({ kind }: { kind: "dock" | "console" | "mosaic" | "paper" | "glass" | "aurora" }) {
  const s = useSurface();
  const wash: Record<typeof kind, string> = {
    dock: s.dark
      ? "radial-gradient(120% 80% at 50% 120%, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0) 60%)"
      : "radial-gradient(120% 80% at 50% 120%, rgba(15,23,42,0.16) 0%, rgba(15,23,42,0) 60%)",
    console: s.dark
      ? "repeating-linear-gradient(0deg, rgba(148,163,184,0.06) 0 1px, rgba(0,0,0,0) 1px 4px)"
      : "repeating-linear-gradient(0deg, rgba(15,23,42,0.05) 0 1px, rgba(0,0,0,0) 1px 4px)",
    mosaic: s.dark
      ? "radial-gradient(70% 55% at 12% 0%, rgba(245,158,11,0.16) 0%, rgba(0,0,0,0) 70%)"
      : "radial-gradient(70% 55% at 12% 0%, rgba(245,158,11,0.18) 0%, rgba(0,0,0,0) 70%)",
    paper: s.dark
      ? "linear-gradient(180deg, rgba(250,250,249,0.05) 0%, rgba(250,250,249,0.02) 100%)"
      : "linear-gradient(180deg, rgba(250,250,249,0.72) 0%, rgba(245,245,244,0.5) 100%)",
    // 次元玻璃只压一点点顶底，保证壁纸看得清、文字也不糊
    glass: s.dark
      ? "linear-gradient(180deg, rgba(8,10,16,0.34) 0%, rgba(8,10,16,0.1) 40%, rgba(8,10,16,0.42) 100%)"
      : "linear-gradient(180deg, rgba(255,255,255,0.28) 0%, rgba(255,255,255,0.05) 45%, rgba(255,255,255,0.34) 100%)",
    aurora: s.dark
      ? `linear-gradient(128deg, rgba(4,12,18,0.62) 0%, rgba(9,13,22,0.32) 42%, rgba(24,12,18,0.5) 100%), linear-gradient(52deg, transparent 30%, ${s.accentFill}12 64%, transparent 84%)`
      : `linear-gradient(128deg, rgba(247,251,255,0.62) 0%, rgba(255,255,255,0.24) 45%, rgba(255,247,250,0.46) 100%), linear-gradient(52deg, transparent 28%, ${s.accentFill}16 64%, transparent 86%)`,
  };
  return <Box position="fixed" inset="0" zIndex={0} pointerEvents="none" bg={wash[kind]} />;
}

export function NavLinkText({ item, active }: { item: NavItem; active: boolean }) {
  const s = useSurface();
  return (
    <Text
      as="span"
      fontSize="0.8125rem"
      fontWeight={active ? 600 : 400}
      color={active ? s.accent : s.text}
      whiteSpace="nowrap"
    >
      {item.shortLabel}
    </Text>
  );
}

export { Link };
