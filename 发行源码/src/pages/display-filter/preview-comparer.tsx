// 自 DisplayFilterPage.tsx 拆出：滤镜预览对比器（左 3/4 面板，含分割线拖拽、图片切换、SVG gamma 滤镜）
// JSX 与拖拽/推导逻辑原样搬移（splitPosition/previewImageIndex 状态与 refs 仅本区块使用，随区块下沉）；
// 样式与文案不变，仅将原闭包变量改为 props/hooks 注入。
import { Box, Flex, HStack, IconButton, Text } from "@chakra-ui/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { hexToRgba } from "@/lib/color-utils";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FilterSettings } from "./types";
import { modeParams, previewImages } from "./constants";
import { useDisplayFilterStyles } from "./styles";

export function PreviewComparer({
  settings,
  activeIccId,
  iccPreviewFilter,
  iccTintColor,
  iccTintOpacity,
}: {
  settings: FilterSettings;
  activeIccId: string | null;
  iccPreviewFilter: string | null;
  iccTintColor: string | null;
  iccTintOpacity: number;
}) {
  const { t } = useTranslation();
  const {
    primaryColor,
    textColor,
    sliderBg,
    cardBg,
    cardBorder,
  } = useDisplayFilterStyles();

  // 滤镜预览相关
  const [splitPosition, setSplitPosition] = useState(50);
  const previewContainerRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);

  // 预览图片切换
  const [previewImageIndex, setPreviewImageIndex] = useState(0);

  // RGB 通道独立 Gamma 的 SVG 滤镜（自定义模式下逐通道模拟伽马效果）
  const rgbGammaSvgFilter = useMemo(() => {
    const isCustom = settings.mode === 0;
    const hasPerChannel = isCustom && (
      Math.abs(settings.r_gamma - 1.0) > 0.001 ||
      Math.abs(settings.g_gamma - 1.0) > 0.001 ||
      Math.abs(settings.b_gamma - 1.0) > 0.001
    );
    if (!hasPerChannel) return null;

    // Rust 端 apply_gamma_curve: output = input ^ (1/gamma)
    // SVG feComponentTransfer gamma: C' = amplitude * C^exponent + offset
    // 所以 exponent = 1/gamma
    const rExp = (1.0 / settings.r_gamma).toFixed(4);
    const gExp = (1.0 / settings.g_gamma).toFixed(4);
    const bExp = (1.0 / settings.b_gamma).toFixed(4);

    return (
      <svg width="0" height="0" style={{ position: "absolute", pointerEvents: "none" }}>
        <filter id="lunathbox-rgb-gamma" colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="gamma" amplitude="1" exponent={rExp} offset="0" />
            <feFuncG type="gamma" amplitude="1" exponent={gExp} offset="0" />
            <feFuncB type="gamma" amplitude="1" exponent={bExp} offset="0" />
          </feComponentTransfer>
        </filter>
      </svg>
    );
  }, [settings.mode, settings.r_gamma, settings.g_gamma, settings.b_gamma]);

  // 计算 CSS filter 近似值（缓存结果，避免每次渲染触发浏览器重绘）
  const filterStyle = useMemo((): React.CSSProperties => {
    const t = settings.temperature;
    const b = settings.brightness / 100;
    const c = settings.contrast / 100;
    const s = settings.saturation / 100;
    const params = modeParams[settings.mode] || modeParams[0];

    // 判断是否使用逐通道 gamma（自定义模式且至少一个通道 gamma ≠ 1.0）
    const isCustom = settings.mode === 0;
    const hasPerChannelGamma = isCustom && (
      Math.abs(settings.r_gamma - 1.0) > 0.001 ||
      Math.abs(settings.g_gamma - 1.0) > 0.001 ||
      Math.abs(settings.b_gamma - 1.0) > 0.001
    );

    // 非自定义模式：gamma 通过加权亮度近似
    // 自定义模式：逐通道 gamma 由 SVG feComponentTransfer 处理，
    //            不再用 brightness 近似（否则无法呈现色彩偏移）
    const gammaBrightness = hasPerChannelGamma
      ? 1.0
      : 1.0 / params.gamma;

    // S-Curve 近似：增加或减少对比度
    const sCurveContrast = 1 + params.sCurve * 0.5;

    const filterParts: string[] = [];
    if (hasPerChannelGamma) {
      filterParts.push("url(#lunathbox-rgb-gamma)");
    }
    filterParts.push(
      `brightness(${(b * gammaBrightness).toFixed(3)})`,
      `contrast(${(c * sCurveContrast).toFixed(3)})`,
      `saturate(${s.toFixed(3)})`,
    );

    return { filter: filterParts.join(" ") } as React.CSSProperties;
  }, [settings.temperature, settings.brightness, settings.contrast, settings.saturation, settings.mode, settings.r_gamma, settings.g_gamma, settings.b_gamma]);

  // 色温覆盖层颜色（缓存结果）
  const temperatureOverlay = useMemo((): React.CSSProperties => {
    const t = settings.temperature;
    if (t >= 6400 && t <= 6600) return { display: "none" };
    let color: string;
    let opacity: number;
    if (t < 6500) {
      // 暖色（低色温）
      const warmth = Math.min((6500 - t) / 5500, 0.5);
      color = "#FF8C00";
      opacity = warmth;
    } else {
      // 冷色（高色温）
      const coolness = Math.min((t - 6500) / 3500, 0.4);
      color = "#4A90FF";
      opacity = coolness;
    }
    return {
      position: "absolute",
      inset: 0,
      backgroundColor: color,
      mixBlendMode: "overlay",
      opacity: opacity,
      pointerEvents: "none",
    } as React.CSSProperties;
  }, [settings.temperature]);

  // 拖拽分割线
  const handleSplitMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;
    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";

    const handleMouseMove = (ev: MouseEvent) => {
      if (!isDraggingRef.current || !previewContainerRef.current) return;
      const rect = previewContainerRef.current.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const pct = Math.max(5, Math.min(95, (x / rect.width) * 100));
      setSplitPosition(pct);
    };

    const handleMouseUp = () => {
      isDraggingRef.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
  }, []);

  // 触摸拖拽
  const handleSplitTouchStart = useCallback((e: React.TouchEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;

    const handleTouchMove = (ev: TouchEvent) => {
      if (!isDraggingRef.current || !previewContainerRef.current) return;
      const rect = previewContainerRef.current.getBoundingClientRect();
      const x = ev.touches[0].clientX - rect.left;
      const pct = Math.max(5, Math.min(95, (x / rect.width) * 100));
      setSplitPosition(pct);
    };

    const handleTouchEnd = () => {
      isDraggingRef.current = false;
      document.removeEventListener("touchmove", handleTouchMove);
      document.removeEventListener("touchend", handleTouchEnd);
    };

    document.addEventListener("touchmove", handleTouchMove, { passive: false });
    document.addEventListener("touchend", handleTouchEnd);
  }, []);

  return (
        <Box
          w={{ base: "full", lg: "75%" }}
          borderRadius="xl"
          overflow="hidden"
          position="relative"
          bg={sliderBg}
          border="1px solid"
          borderColor={cardBorder}
        >
          {/* RGB 通道独立 Gamma SVG 滤镜定义 */}
          {rgbGammaSvgFilter}

          <HStack justify="space-between" px={4} pt={3} pb={1}>
            <Text color={textColor} fontSize="sm" fontWeight="600">
              {t("displayFilter.previewTitle")}
            </Text>
            {!settings.is_active && (
              <Text color="#F1C40F" fontSize="xs" fontWeight="500" bg={hexToRgba("#F1C40F", 0.15)} px={2} py={0.5} borderRadius="full">
                {t("displayFilter.previewDisabledNote")}
              </Text>
            )}
            <HStack spacing={1}>
              <IconButton
                aria-label="Previous preview image"
                icon={<ChevronLeft size={16} />}
                size="sm"
                variant="outline"
                borderColor={primaryColor}
                color={primaryColor}
                bg={hexToRgba(primaryColor, 0.1)}
                isDisabled={previewImageIndex === 0}
                onClick={() => setPreviewImageIndex((i) => (i - 1 + previewImages.length) % previewImages.length)}
                _hover={{ bg: hexToRgba(primaryColor, 0.25), color: primaryColor }}
                _active={{ bg: hexToRgba(primaryColor, 0.35) }}
              />
              <Text color={textColor} fontSize="xs" fontWeight="700">
                {String(previewImageIndex + 1).padStart(2, "0")}/
                {String(previewImages.length).padStart(2, "0")}
              </Text>
              <IconButton
                aria-label="Next preview image"
                icon={<ChevronRight size={16} />}
                size="sm"
                variant="outline"
                borderColor={primaryColor}
                color={primaryColor}
                bg={hexToRgba(primaryColor, 0.1)}
                isDisabled={previewImageIndex === previewImages.length - 1}
                onClick={() => setPreviewImageIndex((i) => (i + 1) % previewImages.length)}
                _hover={{ bg: hexToRgba(primaryColor, 0.25), color: primaryColor }}
                _active={{ bg: hexToRgba(primaryColor, 0.35) }}
              />
            </HStack>
          </HStack>
          <Box
            ref={previewContainerRef}
            position="relative"
            w="full"
            h="min(23.75rem, 55vh)"
            overflow="hidden"
            cursor="ew-resize"
            onMouseDown={handleSplitMouseDown}
            onTouchStart={handleSplitTouchStart}
          >
            {/* 原始图（全宽） */}
            <Box position="absolute" inset={0}>
              <img loading="lazy"                 src={previewImages[previewImageIndex]}
                alt="Original"
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "cover",
                  objectPosition: "center",
                }}
                draggable={false}
               />
            </Box>

            {/* 滤镜图（从分割线开始向右裁剪） */}
            <Box
              position="absolute"
              inset={0}
              style={{ clipPath: `inset(0 0 0 ${splitPosition}%)` }}
            >
              <img loading="lazy"                 src={previewImages[previewImageIndex]}
                alt="Filtered"
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "cover",
                  objectPosition: "center",
                  willChange: "filter",
                  ...(activeIccId
                    ? { filter: iccPreviewFilter || "none" } as React.CSSProperties
                    : settings.stacked
                    ? { filter: settings.preview_filter_icc || "none" } as React.CSSProperties
                    : filterStyle),
                }}
                draggable={false}
               />
              {/* 色温/ICC/叠加 覆盖层 */}
              {activeIccId ? (
                iccTintColor ? (
                  <Box
                    position="absolute"
                    inset={0}
                    backgroundColor={iccTintColor}
                    mixBlendMode="overlay"
                    opacity={iccTintOpacity}
                    pointerEvents="none"
                  />
                ) : null
              ) : settings.stacked && settings.preview_tint_color_icc ? (
                <Box
                  position="absolute"
                  inset={0}
                  backgroundColor={settings.preview_tint_color_icc}
                  mixBlendMode="overlay"
                  opacity={settings.preview_tint_opacity_icc ?? 0}
                  pointerEvents="none"
                />
              ) : (
                <Box style={temperatureOverlay} />
              )}
            </Box>

            {/* 分割线 */}
            <Box
              position="absolute"
              top={0}
              bottom={0}
              left={`${splitPosition}%`}
              width="0.1875rem"
              bg={primaryColor}
              transform="translateX(-50%)"
              boxShadow={`0 0 12px ${hexToRgba(primaryColor, 0.6)}`}
              zIndex={2}
              pointerEvents="none"
            />

            {/* 拖拽手柄 */}
            <Box
              position="absolute"
              top="50%"
              left={`${splitPosition}%`}
              transform="translate(-50%, -50%)"
              w="2rem"
              h="2rem"
              borderRadius="full"
              bg={cardBg}
              border="2px solid"
              borderColor={primaryColor}
              boxShadow={`0 0 16px ${hexToRgba(primaryColor, 0.4)}`}
              zIndex={3}
              display="flex"
              alignItems="center"
              justifyContent="center"
              pointerEvents="none"
            >
              <Box fontSize="0.625rem" color={primaryColor} fontWeight="700" letterSpacing="-1px" userSelect="none">
                ◀▶
              </Box>
            </Box>

            {/* 底部标签 */}
            <HStack
              position="absolute"
              bottom={3}
              left={0}
              right={0}
              justify="space-between"
              px={4}
              zIndex={2}
              pointerEvents="none"
            >
              <Text
                color="#ffffff"
                fontSize="xs"
                fontWeight="600"
                bg="rgba(0,0,0,0.5)"
                px={2}
                py={0.5}
                borderRadius="md"
                backdropFilter="blur(4px)"
              >
                {t("displayFilter.previewOriginal")}
              </Text>
              <Text
                color="#ffffff"
                fontSize="xs"
                fontWeight="600"
                bg="rgba(0,0,0,0.5)"
                px={2}
                py={0.5}
                borderRadius="md"
                backdropFilter="blur(4px)"
              >
                {t("displayFilter.previewFiltered")}
              </Text>
            </HStack>
          </Box>
        </Box>
  );
}
