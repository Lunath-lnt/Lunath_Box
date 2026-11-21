"use client";

import { Box, HStack, Text, useColorModeValue } from "@chakra-ui/react";
import { useBackground } from "@/contexts/background-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useGlowEffect, getBorderGlowStyle } from "@/hooks/use-glow-effect";
import { useLiquidGlassRefraction } from "@/components/special/liquid-glass-svg-filter";
import { useCardFrost } from "@/components/ui/shells/shared";

interface LiquidGlassMenuItemProps {
  children: React.ReactNode;
  isActive?: boolean;
  onClick?: () => void;
  icon?: React.ElementType;
}

export function LiquidGlassMenuItem({
  children,
  isActive = false,
  onClick,
  icon: Icon
}: LiquidGlassMenuItemProps) {
  const { liquidGlassEnabled, liquidGlassBlur, liquidGlassMode } = useBackground();
  const { getActiveColor, getBorderColor, getContrastTextColor } = useThemeColor();
  const { mouseX, mouseY, isHovering, handleMouseMove, handleMouseLeave, handleMouseEnter } = useGlowEffect();
  const { svgSupported } = useLiquidGlassRefraction(liquidGlassEnabled && liquidGlassMode === "real");

  const activeBg = getActiveColor();
  const activeTextFinal = getContrastTextColor();
  // 关闭液态玻璃时：设置子菜单作为独立面板，背景/文字跟随主题（深色模式保持深色）
  const inactiveText = useColorModeValue("#000000", "#ffffff");
  const glassInactiveText = useColorModeValue("gray.900", "#ffffff");
  const defaultInactiveBg = useColorModeValue("#ffffff", "#1a1a1a");
  const hoverBg = useColorModeValue("#f0f0f0", "#2a2a2a");

  const glassInactiveBg = useColorModeValue("rgba(255,255,255,0.25)", "rgba(0,0,0,0.25)");
  const glassHoverBg = useColorModeValue("rgba(255,255,255,0.35)", "rgba(0,0,0,0.35)");
  const glassBorderColor = useColorModeValue("rgba(255,255,255,0.25)", "rgba(255,255,255,0.12)");
  const glassActiveBorder = getBorderColor();
  const outlineColor = getActiveColor();
  const glowColor = useColorModeValue("rgba(255,255,255,0.8)", "rgba(255,255,255,0.5)");

  // 模糊立即生效
  const effectiveBlur = liquidGlassEnabled ? liquidGlassBlur : 0;
  const transition = "background 0.45s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.45s cubic-bezier(0.4, 0, 0.2, 1)";
  const isReal = liquidGlassEnabled && liquidGlassMode === "real";

  const backdropFilter = isReal
    ? (svgSupported
        ? `url(#lunathbox-liquid-glass-filter) saturate(1.4)`
        : `saturate(1.4) brightness(1.05)`)
    : `blur(${effectiveBlur}px)`;

  // 工具页左侧栏在次元玻璃壳下原本是实心白块（关掉"液态玻璃"时走的就是这条），
  // 和卡片风格对不上。这里让它跟硬件页一样吃 .lunath-frost：
  // 注意必须**不写内联 backdropFilter**，否则内联 blur(0px) 会把 class 的 blur(12px) 压掉。
  const frost = useCardFrost(defaultInactiveBg);
  const frostOn = !liquidGlassEnabled && !!frost.className;
  const frostHoverBg = useColorModeValue("rgba(255,255,255,0.78)", "rgba(28,28,32,0.62)");
  const shownFilter = frostOn ? undefined : backdropFilter;

  return (
    <Box
      as="button"
      type="button"
      role="menuitem"
      tabIndex={0}
      className={`jelly-bounce-menu-item${isReal ? " real-liquid-glass" : ""}${frostOn ? ` ${frost.className}` : ""}`}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick?.();
        }
      }}
      cursor="pointer"
      borderRadius="lg"
      px={3}
      py={2.5}
      bg={isActive ? activeBg : (liquidGlassEnabled ? (isHovering ? glassHoverBg : glassInactiveBg) : (isHovering ? (frostOn ? frostHoverBg : hoverBg) : frost.bg))}
      border="1px solid"
      borderColor={isActive ? (liquidGlassEnabled ? glassActiveBorder : activeBg) : (liquidGlassEnabled ? glassBorderColor : "transparent")}
      backdropFilter={shownFilter}
      position="relative"
      color={isActive ? activeTextFinal : (liquidGlassEnabled ? glassInactiveText : inactiveText)}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onMouseEnter={handleMouseEnter}
      sx={{
        WebkitBackdropFilter: shownFilter,
        transform: "translateZ(0)",
        WebkitTransform: "translateZ(0)",
        WebkitBackfaceVisibility: "hidden",
        backfaceVisibility: "hidden",
        willChange: "auto",
        transition,
      }}
      _focusVisible={{
        outline: "2px solid",
        outlineColor: outlineColor,
        outlineOffset: "2px"
      }}
      _disabled={{ cursor: "not-allowed", opacity: 0.55 }}
    >
      {!isReal && (
        <Box
          style={getBorderGlowStyle(glowColor)}
          opacity={liquidGlassEnabled ? 1 : 0}
          transition="opacity 0.45s cubic-bezier(0.4, 0, 0.2, 1)"
        />
      )}
      <HStack position="relative" zIndex={1}>
        {Icon && <Icon size={18} />}
        <Text fontSize="sm" fontWeight={isActive ? "semibold" : "normal"}>
          {children}
        </Text>
      </HStack>
    </Box>
  );
}
