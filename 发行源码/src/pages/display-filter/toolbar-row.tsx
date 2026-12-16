// 自 DisplayFilterPage.tsx 拆出：工具行（显示器选择、多滤镜叠加、游戏滤镜、启动自启开关）
// JSX 原样搬移，样式与文案不变；仅将原闭包变量改为 props/hooks 注入。
import { Box, HStack, Menu, MenuButton, MenuItem, MenuList, Portal, Text } from "@chakra-ui/react";
import { Check, ChevronDown, Monitor } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { ThemeSwitch } from "@/components/special/theme-switch";
import { hexToRgba } from "@/lib/color-utils";
import { store } from "@/lib/store";
import { useTranslation } from "react-i18next";
import type { DisplayInfo, GameEntry } from "./types";
import { stripResolution } from "./constants";
import { useDisplayFilterStyles } from "./styles";

export function ToolbarRow({
  displays,
  activeDisplayIndex,
  usePrimaryDisplay,
  setUsePrimaryDisplay,
  handleDisplayChange,
  primaryDisplayIndex,
  multiFilterEnabled,
  handleToggleMultiFilter,
  isLoading,
  gameFilterEnabled,
  gameFilterGames,
  setIsGameFilterListOpen,
  handleToggleGameFilter,
  isGameFilterBusy,
  autoApplyOnStartup,
  setAutoApplyOnStartup,
}: {
  displays: DisplayInfo[];
  activeDisplayIndex: number;
  usePrimaryDisplay: boolean;
  setUsePrimaryDisplay: (v: boolean) => void;
  handleDisplayChange: (value: string) => Promise<void> | void;
  primaryDisplayIndex: number;
  multiFilterEnabled: boolean;
  handleToggleMultiFilter: (enabled: boolean) => void;
  isLoading: boolean;
  gameFilterEnabled: boolean;
  gameFilterGames: GameEntry[];
  setIsGameFilterListOpen: (v: boolean) => void;
  handleToggleGameFilter: (enabled: boolean) => Promise<void> | void;
  isGameFilterBusy: boolean;
  autoApplyOnStartup: boolean;
  setAutoApplyOnStartup: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  const { primaryColor, textColor, sliderBg, cardBorder, menuListBg, hoverBg } = useDisplayFilterStyles();

  return (
      <HStack spacing={2} justify="flex-start" w="full" flexWrap="nowrap">
        <Box mr="auto">
          <Menu>
          <MenuButton
            as={Box}
            bg="transparent"
            p={0}
            border="none"
            cursor="pointer"
          >
            <LiquidGlassCard px={3} py={1.5} w="220px" flexShrink={1}>
              <HStack justify="space-between" spacing={6}>
                <HStack spacing={2}>
                  <Monitor size={14} />
                  <Text fontSize="sm" color={textColor}>
                    {usePrimaryDisplay
                      ? t("crosshair.primaryMonitor")
                      : stripResolution(displays.find((d) => d.index === activeDisplayIndex)?.name) || t("crosshair.primaryMonitor")}
                  </Text>
                </HStack>
                <ChevronDown size={16} />
              </HStack>
            </LiquidGlassCard>
          </MenuButton>
          <Portal>
            <MenuList bg={menuListBg} borderColor={cardBorder} maxH="300px" overflowY="auto" zIndex={9999}>
              <MenuItem
                onClick={() => {
                  setUsePrimaryDisplay(true);
                  handleDisplayChange(String(primaryDisplayIndex));
                }}
                bg={usePrimaryDisplay && activeDisplayIndex === primaryDisplayIndex ? hoverBg : "transparent"}
                _hover={{ bg: hoverBg }}
              >
                <HStack spacing={2} w="full" justify="space-between">
                  <Text fontSize="sm">{t("crosshair.primaryMonitor")}</Text>
                  {usePrimaryDisplay && activeDisplayIndex === primaryDisplayIndex && <Check size={14} color={primaryColor} />}
                </HStack>
              </MenuItem>
              {displays.map((d) => {
                const isPrimaryItem = d.index === primaryDisplayIndex;
                return (
                  <MenuItem
                    key={d.index}
                    onClick={() => {
                      setUsePrimaryDisplay(false);
                      handleDisplayChange(String(d.index));
                    }}
                    bg={activeDisplayIndex === d.index && !(isPrimaryItem && usePrimaryDisplay) ? hoverBg : "transparent"}
                    _hover={{ bg: hoverBg }}
                  >
                    <HStack spacing={2} w="full" justify="space-between">
                      <Text fontSize="sm">{d.name}</Text>
                      {activeDisplayIndex === d.index && !(isPrimaryItem && usePrimaryDisplay) && <Check size={14} color={primaryColor} />}
                    </HStack>
                  </MenuItem>
                );
              })}
            </MenuList>
          </Portal>
        </Menu>
        </Box>
        <HStack
          bg={multiFilterEnabled ? hexToRgba(primaryColor, 0.15) : sliderBg}
          px={4}
          py={2}
          borderRadius="xl"
          border="1px solid"
          borderColor={multiFilterEnabled ? primaryColor : "transparent"}
          flexShrink={1}
          minW={0}
        >
          <Text color={textColor} fontSize="xs" fontWeight="500" noOfLines={1}>
            {t("displayFilter.multiFilterTitle")}
          </Text>
          <ThemeSwitch
            isChecked={multiFilterEnabled}
            onChange={(e) => handleToggleMultiFilter(e.target.checked)}
            isDisabled={isLoading}
          />
        </HStack>
        <HStack
          bg={gameFilterEnabled ? hexToRgba(primaryColor, 0.15) : sliderBg}
          px={4}
          py={2}
          borderRadius="xl"
          border="1px solid"
          borderColor={gameFilterEnabled ? primaryColor : "transparent"}
          flexShrink={1}
          minW={0}
        >
          <Text color={textColor} fontSize="xs" fontWeight="500" noOfLines={1}>
            {t("displayFilter.gameFilterTitle")}
          </Text>
          <Text
            color={primaryColor}
            fontSize="xs"
            fontWeight="600"
            cursor="pointer"
            onClick={() => setIsGameFilterListOpen(true)}
            _hover={{ textDecoration: "underline" }}
            noOfLines={1}
          >
            {t("displayFilter.gameFilterSupportedTitle")} ({gameFilterGames.length})
          </Text>
          <ThemeSwitch
            isChecked={gameFilterEnabled}
            onChange={(e) => handleToggleGameFilter(e.target.checked)}
            isDisabled={isGameFilterBusy}
          />
        </HStack>
        <HStack
          bg={autoApplyOnStartup ? hexToRgba(primaryColor, 0.15) : sliderBg}
          px={4}
          py={2}
          borderRadius="xl"
          border="1px solid"
          borderColor={autoApplyOnStartup ? primaryColor : "transparent"}
          flexShrink={1}
          minW={0}
        >
          <Text color={textColor} fontSize="xs" fontWeight="500" noOfLines={1}>
            {t("displayFilter.autoEnableOnLaunch")}
          </Text>
          <ThemeSwitch
            isChecked={autoApplyOnStartup}
            onChange={(e) => {
              const val = e.target.checked;
              setAutoApplyOnStartup(val);
              localStorage.setItem("lunathbox_auto_apply", val ? "true" : "false");
              store.set("lunathbox_auto_apply", val).then(() => store.save());
            }}
            isDisabled={isLoading}
          />
        </HStack>
      </HStack>
  );
}
