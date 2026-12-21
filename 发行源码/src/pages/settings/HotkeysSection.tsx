// 自 SettingsPage.tsx 拆出：快捷键设置分组
import { Box, HStack, Text, useColorModeValue } from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { useTranslation } from "react-i18next";
import { useThemeColor } from "@/contexts/theme-color-context";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { ThemeSwitch } from "@/components/special/theme-switch";
import { HotkeyRecorder } from "@/components/hotkey-recorder";
import { DEFAULT_OVERLAY_HOTKEY, DEFAULT_CROSSHAIR_HOTKEY, DEFAULT_FILTER_HOTKEY, DEFAULT_MUSIC_PREV_HOTKEY, DEFAULT_MUSIC_NEXT_HOTKEY, DEFAULT_MUSIC_PLAYPAUSE_HOTKEY, useAppStartupHotkeys } from "@/contexts/app-startup-context";
import { MouseHotkeyRecorder } from "@/components/mouse-hotkey-recorder";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";

function HotkeySettings() {
  const { t } = useTranslation();
  const { overlayHotkey, saveOverlayHotkey, overlayHotkeyEnabled, saveOverlayHotkeyEnabled, crosshairHotkey, saveCrosshairHotkey, crosshairHotkeyEnabled, saveCrosshairHotkeyEnabled, filterHotkey, saveFilterHotkey, filterHotkeyEnabled, saveFilterHotkeyEnabled, autoclickerHotkey, saveAutoclickerHotkey, autoclickerHotkeyEnabled, saveAutoclickerHotkeyEnabled, screenshotHotkey, saveScreenshotHotkey, screenshotHotkeyEnabled, saveScreenshotHotkeyEnabled, longShotHotkey, saveLongShotHotkey, longShotHotkeyEnabled, saveLongShotHotkeyEnabled, musicPrevHotkey, saveMusicPrevHotkey, musicPrevHotkeyEnabled, saveMusicPrevHotkeyEnabled, musicNextHotkey, saveMusicNextHotkey, musicNextHotkeyEnabled, saveMusicNextHotkeyEnabled, musicPlayPauseHotkey, saveMusicPlayPauseHotkey, musicPlayPauseHotkeyEnabled, saveMusicPlayPauseHotkeyEnabled, hotkeysEnabled, saveHotkeysEnabled } = useAppStartupHotkeys();
  const toast = useDynamicIsland("settings");
  const adaptiveTitle = useAdaptiveTextColor();
  const labelColor = useColorModeValue("gray.800", "white");
  const subLabelColor = useColorModeValue("gray.600", "gray.300");
  const { getHoverColor, getBorderColor } = useThemeColor();
  // 悬停主题色：背景为主题色半透明，边框为主题色
  const hotkeyHoverBg = getHoverColor();
  const hotkeyHoverBorder = getBorderColor();
  // 所有热键卡片共用的悬停样式
  // 注意：LiquidGlassCard 内部已有 transition，这里只传 _hover，避免覆盖 backdrop-filter 过渡
  const hotkeyCardHover = {
    _hover: {
      bg: hotkeyHoverBg,
      borderColor: hotkeyHoverBorder,
    },
  };
  const subHotkeysDisabled = !hotkeysEnabled;
  const subCardProps = subHotkeysDisabled
    ? {
        opacity: 0.62,
        filter: "grayscale(0.9)",
        cursor: "not-allowed",
        _hover: { filter: "grayscale(0.9)" },
      }
    : hotkeyCardHover;

  return (
    <Box>
      <Text fontSize="lg" fontWeight="bold" mb={6} color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
        {t("hotkeySettings.title") || "热键设置"}
      </Text>

      {/* 全部热键总开关 */}
      <Box mb={6}>
        <LiquidGlassCard px={4} py={3} boxShadow="sm" {...hotkeyCardHover}>
          <HStack justify="space-between">
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.masterToggle") || "全部热键总开关"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.masterToggleDesc") || "关闭后所有全局热键将不生效"}
              </Text>
            </Box>
            <ThemeSwitch
              isChecked={hotkeysEnabled}
              onChange={(e) => saveHotkeysEnabled(e.target.checked)}
              size="lg"
              flexShrink={0}
              boxShadow="none"
              aria-label={t("hotkeySettings.masterToggle") || "全部热键总开关"}
            />
          </HStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("hotkeySettings.overlay") || "悬浮框"}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm" aria-disabled={subHotkeysDisabled || undefined} {...subCardProps}>
          <HStack justify="space-between">
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.overlayToggle") || "切换悬浮框"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.overlayToggleDesc") || "使用快捷键显示或隐藏悬浮框"}
              </Text>
            </Box>
            <HStack spacing={3} alignItems="center" flexShrink={0} sx={{ ">div:last-of-type": { minW: "11.25rem" } }}>
              <ThemeSwitch
                isChecked={overlayHotkeyEnabled}
                onChange={(e) => saveOverlayHotkeyEnabled(e.target.checked)}
                size="md"
                isDisabled={subHotkeysDisabled}
                flexShrink={0}
              />
              <HotkeyRecorder
                value={overlayHotkey}
                defaultValue={DEFAULT_OVERLAY_HOTKEY}
                disabled={subHotkeysDisabled}
                onChange={async (val) => {
                  const err = await saveOverlayHotkey(val);
                  toast({
                    title: err
                      ? err
                      : (t("hotkeySettings.saved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
            </HStack>
          </HStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("hotkeySettings.crosshair") || "准心"}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm" aria-disabled={subHotkeysDisabled || undefined} {...subCardProps}>
          <HStack justify="space-between">
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.crosshairToggle") || "切换准心"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.crosshairToggleDesc") || "使用快捷键显示或隐藏准心"}
              </Text>
            </Box>
            <HStack spacing={3} alignItems="center" flexShrink={0} sx={{ ">div:last-of-type": { minW: "11.25rem" } }}>
              <ThemeSwitch
                isChecked={crosshairHotkeyEnabled}
                onChange={(e) => saveCrosshairHotkeyEnabled(e.target.checked)}
                size="md"
                isDisabled={subHotkeysDisabled}
                flexShrink={0}
              />
              <HotkeyRecorder
                value={crosshairHotkey}
                defaultValue={DEFAULT_CROSSHAIR_HOTKEY}
                disabled={subHotkeysDisabled}
                onChange={async (val) => {
                  const err = await saveCrosshairHotkey(val);
                  toast({
                    title: err
                      ? err
                      : (t("hotkeySettings.saved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
            </HStack>
          </HStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("hotkeySettings.filter") || "滤镜"}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm" aria-disabled={subHotkeysDisabled || undefined} {...subCardProps}>
          <HStack justify="space-between">
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.filterToggle") || "切换滤镜"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.filterToggleDesc") || "使用快捷键开启或关闭滤镜"}
              </Text>
            </Box>
            <HStack spacing={3} alignItems="center" flexShrink={0} sx={{ ">div:last-of-type": { minW: "11.25rem" } }}>
              <ThemeSwitch
                isChecked={filterHotkeyEnabled}
                onChange={(e) => saveFilterHotkeyEnabled(e.target.checked)}
                size="md"
                isDisabled={subHotkeysDisabled}
                flexShrink={0}
              />
              <HotkeyRecorder
                value={filterHotkey}
                defaultValue={DEFAULT_FILTER_HOTKEY}
                disabled={subHotkeysDisabled}
                onChange={async (val) => {
                  const err = await saveFilterHotkey(val);
                  toast({
                    title: err
                      ? err
                      : (t("hotkeySettings.saved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
            </HStack>
          </HStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("hotkeySettings.autoclicker") || "连点器"}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm" aria-disabled={subHotkeysDisabled || undefined} {...subCardProps}>
          <HStack justify="space-between">
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.autoclickerToggle") || "连点器热键开关"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.autoclickerToggleDesc") || "使用快捷键开始或停止连点（支持中键、侧键）"}
              </Text>
            </Box>
            <HStack spacing={3} alignItems="center" flexShrink={0} sx={{ ">div:last-of-type": { minW: "11.25rem" } }}>
              <ThemeSwitch
                isChecked={autoclickerHotkeyEnabled}
                onChange={(e) => saveAutoclickerHotkeyEnabled(e.target.checked)}
                size="md"
                isDisabled={subHotkeysDisabled}
                flexShrink={0}
              />
              <MouseHotkeyRecorder
                value={autoclickerHotkey}
                disabled={subHotkeysDisabled}
                onChange={async (val) => {
                  const err = await saveAutoclickerHotkey(val);
                  toast({
                    title: err
                      ? err
                      : (t("hotkeySettings.saved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
            </HStack>
          </HStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("hotkeySettings.music") || "音乐"}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm" aria-disabled={subHotkeysDisabled || undefined} {...subCardProps}>
          <HStack justify="space-between" mb={4}>
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.musicPrev") || "上一曲"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.musicPrevDesc") || "使用快捷键切换到上一曲"}
              </Text>
            </Box>
            <HStack spacing={3} alignItems="center" flexShrink={0} sx={{ ">div:last-of-type": { minW: "11.25rem" } }}>
              <ThemeSwitch
                isChecked={musicPrevHotkeyEnabled}
                onChange={(e) => saveMusicPrevHotkeyEnabled(e.target.checked)}
                size="md"
                isDisabled={subHotkeysDisabled}
                flexShrink={0}
              />
              <HotkeyRecorder
                value={musicPrevHotkey}
                defaultValue={DEFAULT_MUSIC_PREV_HOTKEY}
                disabled={subHotkeysDisabled}
                onChange={async (val) => {
                  const err = await saveMusicPrevHotkey(val);
                  toast({
                    title: err
                      ? (t("hotkeySettings.saveFailed") || "快捷键保存失败")
                      : (t("hotkeySettings.saved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
            </HStack>
          </HStack>
          <HStack justify="space-between" mb={4}>
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.musicNext") || "下一曲"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.musicNextDesc") || "使用快捷键切换到下一曲"}
              </Text>
            </Box>
            <HStack spacing={3} alignItems="center" flexShrink={0} sx={{ ">div:last-of-type": { minW: "11.25rem" } }}>
              <ThemeSwitch
                isChecked={musicNextHotkeyEnabled}
                onChange={(e) => saveMusicNextHotkeyEnabled(e.target.checked)}
                size="md"
                isDisabled={subHotkeysDisabled}
                flexShrink={0}
              />
              <HotkeyRecorder
                value={musicNextHotkey}
                defaultValue={DEFAULT_MUSIC_NEXT_HOTKEY}
                disabled={subHotkeysDisabled}
                onChange={async (val) => {
                  const err = await saveMusicNextHotkey(val);
                  toast({
                    title: err
                      ? (t("hotkeySettings.saveFailed") || "快捷键保存失败")
                      : (t("hotkeySettings.saved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
            </HStack>
          </HStack>
          <HStack justify="space-between">
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.musicPlayPause") || "播放 / 暂停"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.musicPlayPauseDesc") || "使用快捷键播放或暂停音乐"}
              </Text>
            </Box>
            <HStack spacing={3} alignItems="center" flexShrink={0} sx={{ ">div:last-of-type": { minW: "11.25rem" } }}>
              <ThemeSwitch
                isChecked={musicPlayPauseHotkeyEnabled}
                onChange={(e) => saveMusicPlayPauseHotkeyEnabled(e.target.checked)}
                size="md"
                isDisabled={subHotkeysDisabled}
                flexShrink={0}
              />
              <HotkeyRecorder
                value={musicPlayPauseHotkey}
                defaultValue={DEFAULT_MUSIC_PLAYPAUSE_HOTKEY}
                disabled={subHotkeysDisabled}
                onChange={async (val) => {
                  const err = await saveMusicPlayPauseHotkey(val);
                  toast({
                    title: err
                      ? (t("hotkeySettings.saveFailed") || "快捷键保存失败")
                      : (t("hotkeySettings.saved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
            </HStack>
          </HStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("hotkeySettings.screenshot") || "截图"}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm" aria-disabled={subHotkeysDisabled || undefined} {...subCardProps}>
          <HStack justify="space-between">
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.screenshotToggle") || "快捷键截图"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.screenshotToggleDesc") || "抓光标所在屏幕的整屏画面，格式与保存目录在截图页设置"}
              </Text>
            </Box>
            <HStack spacing={3} alignItems="center" flexShrink={0} sx={{ ">div:last-of-type": { minW: "11.25rem" } }}>
              <ThemeSwitch
                isChecked={screenshotHotkeyEnabled}
                onChange={(e) => saveScreenshotHotkeyEnabled(e.target.checked)}
                size="md"
                isDisabled={subHotkeysDisabled}
                flexShrink={0}
              />
              <HotkeyRecorder
                value={screenshotHotkey}
                disabled={subHotkeysDisabled}
                onChange={async (val) => {
                  const err = await saveScreenshotHotkey(val);
                  toast({
                    title: err ? err : (t("hotkeySettings.saved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
            </HStack>
          </HStack>
        </LiquidGlassCard>
        <LiquidGlassCard px={4} py={3} boxShadow="sm" aria-disabled={subHotkeysDisabled || undefined} {...subCardProps}>
          <HStack justify="space-between">
            <Box flex={1} minW={0}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("hotkeySettings.longShotToggle") || "长截图（滚动拼接）"}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("hotkeySettings.longShotToggleDesc") || "按下即对当前前台窗口逐屏滚动拼接长图，不用先把本程序切回前台"}
              </Text>
            </Box>
            <HStack spacing={3} alignItems="center" flexShrink={0} sx={{ ">div:last-of-type": { minW: "11.25rem" } }}>
              <ThemeSwitch
                isChecked={longShotHotkeyEnabled}
                onChange={(e) => saveLongShotHotkeyEnabled(e.target.checked)}
                size="md"
                isDisabled={subHotkeysDisabled}
                flexShrink={0}
              />
              <HotkeyRecorder
                value={longShotHotkey}
                disabled={subHotkeysDisabled}
                onChange={async (val) => {
                  const err = await saveLongShotHotkey(val);
                  toast({
                    title: err ? err : (t("hotkeySettings.saved") || "快捷键已保存"),
                    status: err ? "error" : "success",
                    duration: 2000,
                    isClosable: true,
                  });
                }}
              />
            </HStack>
          </HStack>
        </LiquidGlassCard>
      </Box>

    </Box>
  );
}

export default HotkeySettings;
