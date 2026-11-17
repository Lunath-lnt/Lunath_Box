// 自 DisplayFilterPage.tsx 拆出：我的滤镜预设（用户预设）区块
// JSX 原样搬移，样式与文案不变；仅将原闭包变量改为 props/hooks 注入。
import { Box, HStack, IconButton, SimpleGrid, Text, VStack } from "@chakra-ui/react";
import { Bookmark, Trash2 } from "lucide-react";
import { getBorderGlowStyle } from "@/hooks/use-glow-effect";
import { hexToRgba } from "@/lib/color-utils";
import { useTranslation } from "react-i18next";
import type { UserFilterPresetInfo } from "./types";
import { useDisplayFilterStyles } from "./styles";

export function UserPresetsSection({
  userPresets,
  multiFilterEnabled,
  selectedStackIds,
  toggleStackSelection,
  applyUserFilterPreset,
  setDeleteUserPresetId,
}: {
  userPresets: UserFilterPresetInfo[];
  multiFilterEnabled: boolean;
  selectedStackIds: string[];
  toggleStackSelection: (id: string) => void;
  applyUserFilterPreset: (preset: UserFilterPresetInfo) => Promise<void> | void;
  setDeleteUserPresetId: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const {
    liquidGlassEnabled,
    effectiveBlur,
    textColor,
    subTextColor,
    sliderBg,
    miniGlassBg,
    miniGlassBorder,
    miniGlassGlow,
  } = useDisplayFilterStyles();

  return (
      <VStack align="start" spacing={4} w="full">
        <HStack justify="space-between" w="full">
          <HStack>
            <Bookmark size={20} color={textColor} />
            <Text color={textColor} fontSize="md" fontWeight="600">
              {t("displayFilter.myPresets")}
            </Text>
            {userPresets.length > 0 && (
              <Text color={subTextColor} fontSize="sm">
                ({userPresets.length})
              </Text>
            )}
          </HStack>
        </HStack>
        {userPresets.length === 0 ? (
          <Text color={subTextColor} fontSize="sm" py={2}>
            {t("displayFilter.noPresets")}
          </Text>
        ) : (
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
            {userPresets.map((preset) => {
              const accentColor = "#8B5CF6";
              const isActive = multiFilterEnabled ? selectedStackIds.includes(preset.id) : false;
              return (
                <Box
                  key={preset.id}
                  bg={liquidGlassEnabled
                    ? (isActive ? hexToRgba(accentColor, 0.2) : miniGlassBg)
                    : (isActive ? `${accentColor}20` : sliderBg)}
                  borderRadius="xl"
                  p={4}
                  cursor="pointer"
                  onClick={() => (multiFilterEnabled ? toggleStackSelection(preset.id) : applyUserFilterPreset(preset))}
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
                    <IconButton
                      aria-label={t("displayFilter.delete")}
                      icon={<Trash2 size={14} />}
                      size="xs"
                      variant="ghost"
                      position="absolute"
                      top={1}
                      right={1}
                      color={subTextColor}
                      opacity={0.5}
                      _hover={{ opacity: 1, color: "red.400" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteUserPresetId(preset.id);
                      }}
                    />
                  )}
                  <VStack spacing={2}>
                    <Bookmark size={24} color={accentColor} />
                    <Text color={textColor} fontSize="sm" fontWeight="600">
                      {preset.name}
                    </Text>
                  </VStack>
                </Box>
              );
            })}
          </SimpleGrid>
        )}
      </VStack>
  );
}
