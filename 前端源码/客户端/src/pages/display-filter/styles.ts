// 自 DisplayFilterPage.tsx 拆出：显示器滤镜页面共享的配色/液态玻璃样式（原值原样搬移）
import { useColorModeValue } from "@chakra-ui/react";
import { useBackground } from "@/contexts/background-context";
import { useThemeColor } from "@/contexts/theme-color-context";

/**
 * 页面级共享样式：各分组组件与主组件统一调用，
 * 返回值与原 DisplayFilterPage 内逐项声明的变量完全一致。
 */
export function useDisplayFilterStyles() {
  const { liquidGlassEnabled, liquidGlassBlur } = useBackground();
  const { getActiveColor, getHoverColor, getContrastTextColor } = useThemeColor();
  const primaryColor = getActiveColor();
  const contrastText = getContrastTextColor();

  const headingColor = useColorModeValue("gray.900", "#ffffff");
  const cardBg = useColorModeValue("white", "#111111");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const textColor = useColorModeValue("gray.700", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#ffffff");
  const sliderBg = useColorModeValue("gray.100", "#222222");
  const infoBg = useColorModeValue("gray.50", "#1a1a1a");
  const inputBg = useColorModeValue("white", "#1a1a1a");
  const miniGlassBg = useColorModeValue("rgba(255,255,255,0.25)", "rgba(0,0,0,0.25)");
  const miniGlassBorder = useColorModeValue("rgba(255,255,255,0.5)", "rgba(255,255,255,0.2)");
  const miniGlassGlow = useColorModeValue("rgba(255,255,255,0.8)", "rgba(255,255,255,0.45)");
  const hoverBg = useColorModeValue("gray.100", "#252525");
  const menuListBg = useColorModeValue("white", "#1a1a1a");

  // 模糊立即生效
  const effectiveBlur = liquidGlassEnabled ? liquidGlassBlur : 0;

  return {
    liquidGlassEnabled,
    effectiveBlur,
    primaryColor,
    contrastText,
    getHoverColor,
    headingColor,
    cardBg,
    cardBorder,
    textColor,
    subTextColor,
    sliderBg,
    infoBg,
    inputBg,
    miniGlassBg,
    miniGlassBorder,
    miniGlassGlow,
    hoverBg,
    menuListBg,
  };
}

export type DisplayFilterStyles = ReturnType<typeof useDisplayFilterStyles>;
