import { useColorMode } from "@chakra-ui/react";
import { useThemeColor } from "@/contexts/theme-color-context";
import { isValidHexColor, normalizeHexColor } from "@/lib/color-utils";

const TARGET_CONTRAST_VS_WHITE = 6.8;
const FALLBACK_DARK = "#1a1a1a";

function linearChannel(v: number): number {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function contrastOnWhite(hex: string): number {
  const clean = normalizeHexColor(hex).replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const luminance =
    0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
  return 1.05 / (luminance + 0.05);
}

function scaleHex(hex: string, k: number): string {
  const clean = normalizeHexColor(hex).replace("#", "");
  const ch = (s: string) =>
    Math.max(0, Math.min(255, Math.round(parseInt(s, 16) * k)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(clean.slice(0, 2))}${ch(clean.slice(2, 4))}${ch(clean.slice(4, 6))}`;
}

/** 亮色模式返回降暗后的强调色（白底对比度 >= 6.8:1）；深色模式原样返回。 */
export function accentTextColor(accent: string, colorMode: string): string {
  if (colorMode !== "light") return accent;
  const normalized = normalizeHexColor(accent);
  if (!isValidHexColor(normalized)) return accent;
  for (let k = 1; k >= 0.4; k -= 0.02) {
    const candidate = scaleHex(normalized, k);
    if (contrastOnWhite(candidate) >= TARGET_CONTRAST_VS_WHITE) return candidate;
  }
  return FALLBACK_DARK;
}

export function useAccentText(): string {
  const { colorMode } = useColorMode();
  const { getActiveColor } = useThemeColor();
  return accentTextColor(getActiveColor(), colorMode);
}
