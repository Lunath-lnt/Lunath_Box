// 自 DisplayFilterPage.tsx 拆出：内置滤镜预设网格（含"自定义"卡片）
// JSX 原样搬移，样式与文案不变；仅将原闭包变量改为 props/hooks 注入。
import { Box, HStack, IconButton, SimpleGrid, Text, Tooltip, VStack } from "@chakra-ui/react";
import { Download, Monitor, Settings2 } from "lucide-react";
import { getBorderGlowStyle } from "@/hooks/use-glow-effect";
import { hexToRgba } from "@/lib/color-utils";
import { useTranslation } from "react-i18next";
import type { FilterPreset } from "./types";
import { presetColors, presetIcons } from "./constants";
import { useDisplayFilterStyles } from "./styles";

export function BuiltinPresetsSection({
  presets,
  activePresetId,
  multiFilterEnabled,
  selectedStackIds,
  toggleStackSelection,
  applyPreset,
  openCustom,
  handleExportIcc,
  handleExportCustom,
}: {
  presets: FilterPreset[];
  activePresetId: string;
  multiFilterEnabled: boolean;
  selectedStackIds: string[];
  toggleStackSelection: (id: string) => void;
  applyPreset: (preset: FilterPreset) => Promise<void> | void;
  openCustom: () => Promise<void> | void;
  handleExportIcc: (presetId: string, e: React.MouseEvent) => Promise<void> | void;
  handleExportCustom: (e: React.MouseEvent) => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const {
    liquidGlassEnabled,
    effectiveBlur,
    primaryColor,
    textColor,
    subTextColor,
    sliderBg,
    miniGlassBg,
    miniGlassBorder,
    miniGlassGlow,
  } = useDisplayFilterStyles();

  return (
      <VStack align="start" spacing={4} w="full">
        <Text color={textColor} fontSize="md" fontWeight="600">
          {t("displayFilter.presets")}
        </Text>
        <SimpleGrid
          columns={{
            base: 2,
            sm: 3,
            md: 4,
            lg: 5,
          }}
          spacing={3}
          w="full"
        >
          {presets.map((preset) => {
            const Icon = presetIcons[preset.id] || Monitor;
            // 多选模式：选中态由 selectedStackIds 驱动；单选模式保持原有 activePresetId 高亮
            const isActive = multiFilterEnabled
              ? selectedStackIds.includes(preset.id)
              : activePresetId === preset.id;
            const accentColor = presetColors[preset.id] || primaryColor;
            return (
              <Tooltip key={preset.id} label={preset.description} placement="top">
                <Box
                  bg={liquidGlassEnabled
                    ? (isActive ? hexToRgba(accentColor, 0.2) : miniGlassBg)
                    : (isActive ? `${accentColor}20` : sliderBg)}
                  borderRadius="xl"
                  p={4}
                  cursor="pointer"
                  onClick={() => (multiFilterEnabled ? toggleStackSelection(preset.id) : applyPreset(preset))}
                  border={liquidGlassEnabled ? "1px solid" : "2px solid"}
                  borderColor={liquidGlassEnabled
                    ? (isActive ? accentColor : miniGlassBorder)
                    : (isActive ? accentColor : "transparent")}
                  backdropFilter={`blur(${effectiveBlur}px)`}
                  sx={{
                    transform: "translateZ(0)",
                    WebkitTransform: "translateZ(0)",
                    WebkitBackfaceVisibility: "hidden",
                    backfaceVisibility: "hidden",
                    willChange: "backdrop-filter, transform",
                  }}
                  transition="background 0.45s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.45s cubic-bezier(0.4, 0, 0.2, 1)"
                  _hover={{
                    borderColor: accentColor,
                  }}
                  position="relative"
                  overflow="hidden"
                >
                  {liquidGlassEnabled && (
                    <Box
                      style={getBorderGlowStyle(
                        isActive ? hexToRgba(accentColor, 0.5) : miniGlassGlow
                      )}
                    />
                  )}

                  {multiFilterEnabled ? (
                    isActive && (
                      <HStack
                        position="absolute"
                        top={1.5}
                        right={1.5}
                        spacing={1}
                        bg={hexToRgba(accentColor, 0.9)}
                        color="#ffffff"
                        px={1.5}
                        py={0.5}
                        borderRadius="full"
                        fontSize="0.5625rem"
                        fontWeight="700"
                        pointerEvents="none"
                        zIndex={2}
                      >
                        <Box as="span">✓</Box>
                        <Text as="span">{t("displayFilter.multiFilterSelected")}</Text>
                      </HStack>
                    )
                  ) : (
                    <Tooltip label={t("displayFilter.exportIcc")} placement="top">
                      <IconButton
                        aria-label={t("displayFilter.exportIcc")}
                        icon={<Download size={14} />}
                        size="xs"
                        variant="ghost"
                        position="absolute"
                        top={1}
                        right={1}
                        color={subTextColor}
                        opacity={0.5}
                        _hover={{ opacity: 1, color: accentColor }}
                        onClick={(e) => handleExportIcc(preset.id, e)}
                      />
                    </Tooltip>
                  )}
                  <VStack spacing={2}>
                    <Icon size={24} color={accentColor} />
                    <Text color={textColor} fontSize="sm" fontWeight="600">
                      {preset.name}
                    </Text>
                  </VStack>
                </Box>
              </Tooltip>
            );
          })}

          <Tooltip label={t("displayFilter.customDescription")} placement="top">
            <Box
              bg={liquidGlassEnabled
                ? (activePresetId === "custom" ? hexToRgba(presetColors["custom"], 0.2) : miniGlassBg)
                : (activePresetId === "custom" ? `${presetColors["custom"]}20` : sliderBg)}
              borderRadius="xl"
              p={4}
              cursor="pointer"
              onClick={openCustom}
              border={liquidGlassEnabled ? "1px solid" : "2px solid"}
              borderColor={liquidGlassEnabled
                ? (activePresetId === "custom" ? presetColors["custom"] : miniGlassBorder)
                : (activePresetId === "custom" ? presetColors["custom"] : "transparent")}
              backdropFilter={`blur(${effectiveBlur}px)`}
              sx={{
                transform: "translateZ(0)",
                WebkitTransform: "translateZ(0)",
                WebkitBackfaceVisibility: "hidden",
                backfaceVisibility: "hidden",
                willChange: "backdrop-filter, transform",
              }}
              transition="background 0.45s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.45s cubic-bezier(0.4, 0, 0.2, 1)"
              _hover={{
                borderColor: presetColors["custom"],
              }}
              position="relative"
              overflow="hidden"
            >
              {liquidGlassEnabled && (
                <Box
                  style={getBorderGlowStyle(
                    activePresetId === "custom" ? hexToRgba(presetColors["custom"], 0.5) : miniGlassGlow
                  )}
                />
              )}

              <Tooltip label={t("displayFilter.exportIcc")} placement="top">
                <IconButton
                  aria-label={t("displayFilter.exportIcc")}
                  icon={<Download size={14} />}
                  size="xs"
                  variant="ghost"
                  position="absolute"
                  top={1}
                  right={1}
                  color={subTextColor}
                  opacity={0.5}
                  _hover={{ opacity: 1, color: presetColors["custom"] }}
                  onClick={(e) => handleExportCustom(e)}
                />
              </Tooltip>
              <VStack spacing={2}>
                <Settings2 size={24} color={presetColors["custom"]} />
                <Text color={textColor} fontSize="sm" fontWeight="600">
                  {t("displayFilter.custom")}
                </Text>
              </VStack>
            </Box>
          </Tooltip>
        </SimpleGrid>
      </VStack>
  );
}
