// 自 DisplayFilterPage.tsx 拆出：ICC 色彩配置文件区块（列表 + 导入按钮）
// JSX 原样搬移，样式与文案不变；仅将原闭包变量改为 props/hooks 注入。
import { Box, Button, HStack, IconButton, SimpleGrid, Text, Tooltip, VStack } from "@chakra-ui/react";
import { FileImage, Trash2, Upload } from "lucide-react";
import { getBorderGlowStyle } from "@/hooks/use-glow-effect";
import { hexToRgba } from "@/lib/color-utils";
import { useTranslation } from "react-i18next";
import type { IccPresetInfo } from "./types";
import { useDisplayFilterStyles } from "./styles";

export function IccProfilesSection({
  iccPresets,
  activeIccId,
  multiFilterEnabled,
  selectedStackIds,
  toggleStackSelection,
  handleApplyIcc,
  handleImportIcc,
  isLoading,
  setDeleteIccId,
}: {
  iccPresets: IccPresetInfo[];
  activeIccId: string | null;
  multiFilterEnabled: boolean;
  selectedStackIds: string[];
  toggleStackSelection: (id: string) => void;
  handleApplyIcc: (id: string) => Promise<void> | void;
  handleImportIcc: () => Promise<void> | void;
  isLoading: boolean;
  setDeleteIccId: (id: string | null) => void;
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
        <HStack justify="space-between" w="full">
          <HStack>
            <FileImage size={20} color={textColor} />
            <Text color={textColor} fontSize="md" fontWeight="600">
              {t("displayFilter.iccProfiles")}
            </Text>
          </HStack>
          <Button
            size="sm"
            leftIcon={<Upload size={16} />}
            variant="outline"
            borderColor={primaryColor}
            color={primaryColor}
            _hover={{ bg: `${primaryColor}15` }}
            onClick={handleImportIcc}
            isLoading={isLoading}
          >
            {t("displayFilter.importIcc")}
          </Button>
        </HStack>
        {iccPresets.length === 0 ? (
          <Text color={subTextColor} fontSize="sm" py={2}>
            {t("displayFilter.noIccProfiles")}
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
            {iccPresets.map((icc) => {
              // 多选模式：选中态由 selectedStackIds 驱动；单选模式保持原有 activeIccId 高亮
              const isActive = multiFilterEnabled
                ? selectedStackIds.includes(icc.id)
                : activeIccId === icc.id;
              const accentColor = "#38B2AC";
              return (
                <Box
                  key={icc.id}
                  bg={liquidGlassEnabled
                    ? (isActive ? hexToRgba(accentColor, 0.2) : miniGlassBg)
                    : (isActive ? `${accentColor}20` : sliderBg)}
                  borderRadius="xl"
                  p={4}
                  cursor="pointer"
                  onClick={() => (multiFilterEnabled ? toggleStackSelection(icc.id) : handleApplyIcc(icc.id))}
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
                    <Tooltip label={icc.description} placement="top">
                      <IconButton
                        aria-label={t("displayFilter.deleteIcc")}
                        icon={<Trash2 size={14} />}
                        size="xs"
                        variant="ghost"
                        position="absolute"
                        top={1}
                        right={1}
                        color="red.400"
                        _hover={{ bg: "red.50" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteIccId(icc.id);
                        }}
                      />
                    </Tooltip>
                  )}
                  <VStack spacing={2}>
                    <FileImage size={24} color={accentColor} />
                    <Text color={textColor} fontSize="sm" fontWeight="600" noOfLines={1}>
                      {icc.name}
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
