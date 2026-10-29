// 自 DisplayFilterPage.tsx 拆出：页面顶栏（返回、标题、重置、快捷键录制、滤镜主开关）
// JSX 原样搬移，样式与文案不变；仅将原闭包变量改为 props/hooks 注入。
import { Flex, Heading, HStack, IconButton, Text, Tooltip, VStack } from "@chakra-ui/react";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { ThemeSwitch } from "@/components/special/theme-switch";
import { HotkeyRecorder } from "@/components/hotkey-recorder";
import type { DynamicIslandToast } from "@/components/ui/dynamic-island";
import { hexToRgba } from "@/lib/color-utils";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { FilterSettings } from "./types";
import { useDisplayFilterStyles } from "./styles";

export function HeaderBar({
  isLoading,
  settings,
  toggleFilter,
  resetToDefault,
  filterHotkey,
  saveFilterHotkey,
  toast,
}: {
  isLoading: boolean;
  settings: FilterSettings;
  toggleFilter: () => Promise<void> | void;
  resetToDefault: () => Promise<void> | void;
  filterHotkey: string;
  saveFilterHotkey: (val: string) => Promise<string | null>;
  toast: DynamicIslandToast;
}) {
  const navigate = useNavigate();
  const adaptiveTitle = useAdaptiveTextColor();
  const { t } = useTranslation();
  const { headingColor, sliderBg, primaryColor, textColor } = useDisplayFilterStyles();

  return (
      <Flex justify="space-between" align="flex-start" w="full" gap={4}>
        <HStack flexShrink={0}>
          <IconButton
            aria-label={t("builtinTools.back")}
            icon={<ArrowLeft size={20} />}
            variant="ghost"
            onClick={() => navigate("/builtin-tools")}
            color={headingColor}
          />
          <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} fontWeight="700" whiteSpace="nowrap">
            {t("displayFilter.title")}
          </Heading>
        </HStack>
        <VStack align="flex-end" spacing={1} flex={1} minW={0}>
          <HStack justify="flex-end">
            <Tooltip label={t("displayFilter.resetDefault")}>
              <IconButton
                aria-label="Reset"
                icon={<RotateCcw size={18} />}
                variant="ghost"
                onClick={resetToDefault}
                isDisabled={isLoading}
              />
            </Tooltip>
            <HStack spacing={4} flexWrap="wrap" justify="flex-end">
              <HotkeyRecorder
                value={filterHotkey}
                onChange={async (val) => {
                  const err = await saveFilterHotkey(val);
                  toast({
                    title: err
                      ? err
                      : (t("displayFilter.hotkeySaved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
              <HStack
                bg={settings.is_active ? hexToRgba(primaryColor, 0.2) : sliderBg}
                px={4}
                py={2}
                borderRadius="xl"
                border="1px solid"
                borderColor={settings.is_active ? primaryColor : "transparent"}
              >
                <Text color={textColor} fontSize="sm" fontWeight="500">
                  {t("displayFilter.enable")}
                </Text>
                <ThemeSwitch
                  isChecked={settings.is_active}
                  onChange={toggleFilter}
                  isDisabled={isLoading}
                />
              </HStack>
            </HStack>
          </HStack>
          </VStack>
      </Flex>
  );
}
