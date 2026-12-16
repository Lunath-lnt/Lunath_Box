"use client";

import { Box, BoxProps, useColorModeValue } from "@chakra-ui/react";
import { useBackground } from "@/contexts/background-context";
import { getBorderGlowStyle } from "@/hooks/use-glow-effect";
import { useLiquidGlassRefraction } from "@/components/special/liquid-glass-svg-filter";
import { useCardFrost } from "@/components/ui/shells/shared";
import { useMemo } from "react";

interface LiquidGlassCardProps extends BoxProps {
  children: React.ReactNode;
  className?: string;
  isDashed?: boolean;
  /** 强制启用液态玻璃效果（忽略全局开关） */
  forceGlass?: boolean;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
}

export function LiquidGlassCard({
  children,
  className,
  isDashed = false,
  forceGlass = false,
  disabled = false,
  onClick,
  ...props
}: LiquidGlassCardProps) {
  const { liquidGlassEnabled, liquidGlassBlur, liquidGlassMode } = useBackground();
  const glassOn = forceGlass || liquidGlassEnabled;
  const { svgSupported } = useLiquidGlassRefraction(glassOn && liquidGlassMode === "real");

  // 强制玻璃时使用明显的模糊值，避免全局默认 1px 看起来像没有效果
  const effectiveGlassBlur = forceGlass && !liquidGlassEnabled ? 16 : liquidGlassBlur;

  // 强制玻璃时背景稍微加一点不透明度，保证内容可读、不会透到看不清
  const glassBgColor = useColorModeValue(
    forceGlass ? "rgba(255,255,255,0.72)" : "rgba(255,255,255,0.58)",
    forceGlass ? "rgba(12,12,14,0.78)" : "rgba(12,12,14,0.52)"
  );
  const glassBorderColor = useColorModeValue(
    forceGlass ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.2)",
    forceGlass ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.1)"
  );
  const glowColor = useColorModeValue("rgba(255,255,255,0.8)", "rgba(255,255,255,0.5)");
  const defaultBg = useColorModeValue("white", "#111111");
  const defaultBorder = useColorModeValue("gray.200", "#333333");

  // 模糊立即生效
  const effectiveBlur = glassOn ? effectiveGlassBlur : 0;
  const isReal = glassOn && liquidGlassMode === "real" && !isDashed;

  // 卡片主体：零滤镜
  const backdropFilter = useMemo(() => {
    if (!glassOn) return "none";
    if (isReal) return "none";
    return `blur(${effectiveBlur}px) saturate(1.3)`;
  }, [glassOn, isReal, effectiveBlur]);

  // 边缘折射条用的 filter
  const edgeFilter = svgSupported ? "url(#lunathbox-liquid-glass-filter)" : "none";

  // 「液态玻璃」开关关掉时，原来一律退回不透明白卡 —— 在次元玻璃壳里就成了
  // /tools 那种"整屏白卡"，和硬件页/应用管理页的半透明卡对不上（#37 看图发现）。
  // 这里让不透明白底也走 useCardFrost：只有次元玻璃壳会换成半透明 + 毛玻璃，
  // 其余五种风格拿到的还是原来的 baseBg，行为不变。
  const frost = useCardFrost(defaultBg);

  const cardStyles = useMemo(() => {
    const ease = "var(--lb-motion-ease, cubic-bezier(0.2, 0, 0, 1))";
    const baseMs = "var(--lb-motion-base, 240ms)";
    const base: BoxProps & { WebkitBackdropFilter?: string } = {
      bg: glassOn ? glassBgColor : frost.bg,
      borderRadius: "xl" as const,
      border: isDashed ? "1px dashed" : "1px solid",
      borderColor: isReal ? "rgba(255,255,255,0.06)" : (glassOn ? glassBorderColor : defaultBorder),
      transition: `background-color ${baseMs} ${ease}, border-color ${baseMs} ${ease}, box-shadow ${baseMs} ${ease}`,
    };
    // 关键：走毛玻璃这条路时**不能**把 backdropFilter 写成内联 "none"，
    // 内联样式压过 class，`.lunath-frost` 的 blur(12px) 就废了（硬件页那套是纯 class，没这个问题）。
    if (glassOn) {
      base.backdropFilter = backdropFilter;
      base.WebkitBackdropFilter = backdropFilter;
    }
    return base;
  }, [backdropFilter, glassOn, glassBgColor, glassBorderColor, frost.bg, defaultBorder, isDashed, isReal, forceGlass]);

  const borderGlowStyle = useMemo(() => getBorderGlowStyle(glowColor), [glowColor]);
  const disabledProps = props.as === "button" && disabled ? { disabled: true } : {};
  const interactive =
    !disabled &&
    Boolean(
      onClick ||
        props.as === "button" ||
        props.as === "a" ||
        props.role === "button" ||
        props.tabIndex !== undefined,
    );

  return (
    <Box
      className={`jelly-bounce-card${isReal ? " real-liquid-glass" : ""}${!glassOn && frost.className ? ` ${frost.className}` : ""}${className ? ` ${className}` : ""}`}
      {...cardStyles}
      position="relative"
      overflow="visible"
      aria-disabled={disabled || undefined}
      data-disabled={disabled ? "1" : undefined}
      data-interactive={interactive ? "1" : undefined}
      onClick={disabled ? undefined : onClick}
      {...disabledProps}
      {...props}
    >
      {/* 边缘折射条 —— 独立叠加层，仅覆盖边缘 10px，卡片内部完全不受影响 */}
      {isReal && svgSupported && (
        <>
          <Box position="absolute" top={0} left={0} w="100%" h="0.625rem" zIndex={0}
            backdropFilter={edgeFilter} sx={{ WebkitBackdropFilter: edgeFilter }}
            bg="transparent" pointerEvents="none" />
          <Box position="absolute" bottom={0} left={0} w="100%" h="0.625rem" zIndex={0}
            backdropFilter={edgeFilter} sx={{ WebkitBackdropFilter: edgeFilter }}
            bg="transparent" pointerEvents="none" />
          <Box position="absolute" left={0} top={0} w="0.625rem" h="100%" zIndex={0}
            backdropFilter={edgeFilter} sx={{ WebkitBackdropFilter: edgeFilter }}
            bg="transparent" pointerEvents="none" />
          <Box position="absolute" right={0} top={0} w="0.625rem" h="100%" zIndex={0}
            backdropFilter={edgeFilter} sx={{ WebkitBackdropFilter: edgeFilter }}
            bg="transparent" pointerEvents="none" />
        </>
      )}

      {!isReal && (
        <Box
          style={borderGlowStyle}
          opacity={glassOn ? 1 : 0}
          transition="opacity var(--lb-motion-base, 240ms) var(--lb-motion-ease, cubic-bezier(0.2, 0, 0, 1))"
        />
      )}
      {children}
    </Box>
  );
}
