/**
 * 桌面歌词设置弹窗
 *
 * 可调节：
 * - 字体大小 (24~60px)
 * - 高亮颜色 (已唱)
 * - 底色 (未唱)
 * - 显示行数 (单行/双行)
 * - 实时预览
 */

import { useState, useEffect, useMemo, memo } from "react";
import { useTranslation } from "react-i18next";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  Button,
  Text,
  HStack,
  VStack,
  Box,
  Tooltip,
  useColorModeValue,
  ButtonGroup,
  Switch,
  useToast,
  Divider,
} from "@chakra-ui/react";
import { CustomColorPicker } from "@/components/special/custom-color-picker";
import { CustomSelect } from "@/components/special/custom-select";
import { useMusicStore } from "@/stores/music-store";
import { useAppStartupHotkeys } from "@/contexts/app-startup-context";
import { useFont } from "@/contexts/font-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { hexToRgba } from "@/lib/color-utils";
import { HotkeyRecorder } from "@/components/hotkey-recorder";
import { Eraser, LocateFixed, Upload } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { centerLyricsWindow } from "@/lib/desktop-lyrics-window";

interface DesktopLyricsSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

// 复用桌面歌词的 range slider 样式
const rangeSliderSx = {
  "&": {
    appearance: "none",
    WebkitAppearance: "none",
    height: "6px",
    borderRadius: "3px",
    outline: "none",
    cursor: "pointer",
  },
  "&::-webkit-slider-runnable-track": {
    height: "6px",
    borderRadius: "3px",
  },
  "&::-webkit-slider-thumb": {
    WebkitAppearance: "none",
    width: "14px",
    height: "14px",
    borderRadius: "50%",
    marginTop: "-4px",
    border: "none",
  },
  "&::-moz-range-track": {
    height: "6px",
    borderRadius: "3px",
  },
  "&::-moz-range-thumb": {
    width: "14px",
    height: "14px",
    borderRadius: "50%",
    border: "none",
  },
};

function DesktopLyricsSettingsModalInner({
  isOpen,
  onClose,
}: DesktopLyricsSettingsModalProps) {
  const { t } = useTranslation();
  const desktopLyricsFontSize = useMusicStore((s) => s.desktopLyricsFontSize);
  const desktopLyricsFontFamily = useMusicStore((s) => s.desktopLyricsFontFamily);
  const desktopLyricsHighlightColor = useMusicStore((s) => s.desktopLyricsHighlightColor);
  const desktopLyricsBaseColor = useMusicStore((s) => s.desktopLyricsBaseColor);
  const desktopLyricsLineCount = useMusicStore((s) => s.desktopLyricsLineCount);
  const desktopLyricsShowTranslation = useMusicStore((s) => s.desktopLyricsShowTranslation);
  const desktopLyricsHideUnlockBtn = useMusicStore((s) => s.desktopLyricsHideUnlockBtn);
  const { lyricsBtnHotkey, saveLyricsBtnHotkey } = useAppStartupHotkeys();
  const { fontOptions, importCustomFont, importing } = useFont();
  const toast = useToast();
  // 系统中文字体列表（打开弹窗时拉取）
  const [systemFonts, setSystemFonts] = useState<
    { name: string; supports_chinese: boolean }[]
  >([]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await invoke<{ name: string; supports_chinese: boolean }[]>(
          "get_system_fonts"
        );
        if (!cancelled) setSystemFonts(Array.isArray(res) ? res : []);
      } catch (err) {
        console.error("[DesktopLyrics] list system fonts failed:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  // 组装字体下拉选项：跟随全局（留空） + 全局字体(内置/自定义) + 系统中文字体，按值去重
  const fontSelectOptions = useMemo(() => {
    const seen = new Set<string>([""]);
    const opts: { value: string; label: string; badge?: string }[] = [
      { value: "", label: t("music.desktopLyrics.fontFollowDefault") },
    ];
    for (const f of fontOptions) {
      if (seen.has(f.value)) continue;
      seen.add(f.value);
      opts.push({ value: f.value, label: f.label, badge: f.isCustom ? t("sidebar.custom") : t("music.desktopLyrics.fontSource.global") });
    }
    for (const f of systemFonts) {
      if (!f.supports_chinese) continue;
      const v = f.name.trim();
      if (!v || seen.has(v)) continue;
      seen.add(v);
      opts.push({ value: v, label: v, badge: t("music.desktopLyrics.fontSource.system") });
    }
    return opts;
  }, [fontOptions, systemFonts, t]);

  const labelColor = useColorModeValue("gray.700", "#ffffff");
  const subLabelColor = useColorModeValue("gray.500", "#ffffff");
  const modalBg = useColorModeValue("white", "#111111");
  const modalBorderColor = useColorModeValue("gray.200", "#333333");
  const sliderTrackBg = useColorModeValue("rgba(0,0,0,0.1)", "rgba(255,255,255,0.9)");

  const { getActiveColor, getHoverColor } = useThemeColor();
  const themeColor = getActiveColor();
  const themeHover = getHoverColor();

  // 滚动条适配主题色
  const modalBodySx = {
    "&::-webkit-scrollbar": {
      width: "6px",
    },
    "&::-webkit-scrollbar-track": {
      background: "transparent",
    },
    "&::-webkit-scrollbar-thumb": {
      background: getActiveColor(),
      borderRadius: "3px",
    },
    "&::-webkit-scrollbar-thumb:hover": {
      background: getHoverColor(),
    },
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} isCentered scrollBehavior="inside" size="4xl">
      <ModalOverlay />
      <ModalContent
        bg={modalBg}
        borderColor={modalBorderColor}
        borderRadius="xl"
        maxWidth="min(53.75rem, calc(100vw - 2rem))"
        w="100%"
        maxHeight="70vh"
        display="flex"
        flexDirection="column"
        sx={modalBodySx}
      >
        <ModalHeader color={labelColor} fontSize="lg" fontWeight="bold">
          {t("music.desktopLyrics.settings")}</ModalHeader>
        <ModalCloseButton />

        <ModalBody overflowY="auto" flex="1" minH={0} pr={4} sx={modalBodySx}>
          <HStack align="flex-start" spacing={6}>
            <VStack spacing={3} align="stretch" flex={1} minW={0}>
            {/* 字体选择 */}
            <Box>
              <Text color={labelColor} fontSize="sm" fontWeight="medium" mb={1}>
                {t("settings.appearanceSettings.font")}</Text>
              <Text color={subLabelColor} fontSize="xs" mb={2}>
                {t("music.desktopLyrics.fontHint")}</Text>
              <HStack spacing={2} align="flex-start">
                <Box flex={1} minW={0}>
                  <CustomSelect
                    value={desktopLyricsFontFamily}
                    onChange={(val) =>
                      useMusicStore.getState().setDesktopLyricsFontFamily(val)
                    }
                    options={fontSelectOptions}
                    placeholder={t("music.desktopLyrics.fontFollowGlobal")}
                    width="100%"
                  />
                </Box>
                <Button
                  size="sm"
                  variant="outline"
                  leftIcon={<Upload size={14} />}
                  isLoading={importing}
                  flexShrink={0}
                  onClick={() =>
                    document
                      .getElementById("desktop-lyrics-font-upload")
                      ?.click()
                  }
                  borderColor={themeColor}
                  color={themeColor}
                  _hover={{
                    bg: hexToRgba(themeColor, 0.12),
                  }}
                >
                  {t("settings.appearanceSettings.importFontButton")}</Button>
              </HStack>
            </Box>

            {/* 字体大小 */}
            <Box>
              <HStack justify="space-between" mb={2}>
                <Text color={labelColor} fontSize="sm" fontWeight="medium">
                  {t("settings.appearanceSettings.fontSizeLabel")}</Text>
                <Text color={subLabelColor} fontSize="xs">
                  {desktopLyricsFontSize}px
                </Text>
              </HStack>
              <HStack spacing={2} align="center">
                <Text fontSize="xs" color={subLabelColor}>A</Text>
                <Box
                  as="input"
                  type="range"
                  min={24}
                  max={60}
                  step={2}
                  value={desktopLyricsFontSize}
                  onChange={(e) =>
                    useMusicStore.getState().setDesktopLyricsFontSize(
                      parseInt((e.target as HTMLInputElement).value)
                    )
                  }
                  w="100%"
                  sx={{
                    ...rangeSliderSx,
                    background: `linear-gradient(to right, ${themeColor} 0%, ${themeColor} ${((desktopLyricsFontSize - 24) / 36) * 100}%, ${sliderTrackBg} ${((desktopLyricsFontSize - 24) / 36) * 100}%, ${sliderTrackBg} 100%)`,
                    "&::-webkit-slider-thumb": {
                      ...rangeSliderSx["&::-webkit-slider-thumb"],
                      background: themeColor,
                    },
                    "&::-moz-range-thumb": {
                      ...rangeSliderSx["&::-moz-range-thumb"],
                      background: themeColor,
                    },
                  }}
                />
                <Text fontSize="md" color={subLabelColor} fontWeight="bold">A</Text>
              </HStack>
            </Box>

            {/* 颜色选择 */}
            <HStack spacing={6} align="start">
              <Box flex={1}>
                <Text color={labelColor} fontSize="sm" fontWeight="medium" mb={2}>
                  {t("music.desktopLyrics.highlightColor")}</Text>
                <CustomColorPicker
                  color={desktopLyricsHighlightColor}
                  onChange={(c) => useMusicStore.getState().setDesktopLyricsHighlightColor(c)}
                />
              </Box>
              <Box flex={1}>
                <Text color={labelColor} fontSize="sm" fontWeight="medium" mb={2}>
                  {t("music.desktopLyrics.baseColor")}</Text>
                <CustomColorPicker
                  color={desktopLyricsBaseColor}
                  onChange={(c) => useMusicStore.getState().setDesktopLyricsBaseColor(c)}
                />
              </Box>
            </HStack>

            {/* 显示行数 */}
            <Box>
              <Text color={labelColor} fontSize="sm" fontWeight="medium" mb={2}>
                {t("music.desktopLyrics.lineCount")}</Text>
              <ButtonGroup size="sm" variant="outline" isAttached>
                <Button
                  onClick={() => useMusicStore.getState().setDesktopLyricsLineCount(1)}
                  bg={desktopLyricsLineCount === 1 ? hexToRgba(themeColor, 0.15) : "transparent"}
                  borderColor={desktopLyricsLineCount === 1 ? themeColor : modalBorderColor}
                  color={desktopLyricsLineCount === 1 ? themeColor : subLabelColor}
                  fontWeight={desktopLyricsLineCount === 1 ? "bold" : "normal"}
                >
                  {t("music.desktopLyrics.lineOne")}</Button>
                <Button
                  onClick={() => useMusicStore.getState().setDesktopLyricsLineCount(2)}
                  bg={desktopLyricsLineCount === 2 ? hexToRgba(themeColor, 0.15) : "transparent"}
                  borderColor={desktopLyricsLineCount === 2 ? themeColor : modalBorderColor}
                  color={desktopLyricsLineCount === 2 ? themeColor : subLabelColor}
                  fontWeight={desktopLyricsLineCount === 2 ? "bold" : "normal"}
                >
                  {t("music.desktopLyrics.lineTwo")}</Button>
              </ButtonGroup>
            </Box>
            </VStack>

            <Divider orientation="vertical" />

            <VStack spacing={3} align="stretch" flex={1} minW={0}>
            {/* 显示翻译 */}
            <Box>
              <HStack justify="space-between" align="center">
                <Box>
                  <Text color={labelColor} fontSize="sm" fontWeight="medium">
                    {t("music.desktopLyrics.showTranslation")}</Text>
                  <Text color={subLabelColor} fontSize="xs">
                    {t("music.desktopLyrics.translationBelow")}</Text>
                </Box>
                <Switch
                  size="lg"
                  isChecked={desktopLyricsShowTranslation}
                  onChange={(e) =>
                    useMusicStore.getState().setDesktopLyricsShowTranslation(
                      (e.target as HTMLInputElement).checked
                    )
                  }
                  sx={{
                    "& .chakra-switch__track": {
                      bg: desktopLyricsShowTranslation ? themeColor : undefined,
                    },
                  }}
                />
              </HStack>
            </Box>

            {/* 隐藏解锁按钮 */}
            <Box>
              <HStack justify="space-between" align="center">
                <Box>
                  <Text color={labelColor} fontSize="sm" fontWeight="medium">
                    {t("music.desktopLyrics.hideUnlockButton")}</Text>
                  <Text color={subLabelColor} fontSize="xs">
                    {t("music.desktopLyrics.hideUnlockHint")}</Text>
                </Box>
                <Switch
                  size="lg"
                  isChecked={desktopLyricsHideUnlockBtn}
                  onChange={(e) =>
                    useMusicStore.getState().setDesktopLyricsHideUnlockBtn(
                      (e.target as HTMLInputElement).checked
                    )
                  }
                  sx={{
                    "& .chakra-switch__track": {
                      bg: desktopLyricsHideUnlockBtn ? themeColor : undefined,
                    },
                  }}
                />
              </HStack>
            </Box>

            {/* 显示/隐藏解锁按钮热键 */}
            <Box>
              <Text color={labelColor} fontSize="sm" fontWeight="medium" mb={1}>
                {t("music.desktopLyrics.unlockHotkey")}</Text>
              <Text color={subLabelColor} fontSize="xs" mb={2}>
                {t("music.desktopLyrics.unlockHotkeyHint")}</Text>
              <HStack spacing={2}>
                <HotkeyRecorder
                  value={lyricsBtnHotkey}
                  onChange={async (val) => {
                    await saveLyricsBtnHotkey(val);
                  }}
                />
                {lyricsBtnHotkey && (
                  <Button
                    size="sm"
                    variant="ghost"
                    leftIcon={<Eraser size={14} />}
                    onClick={() => saveLyricsBtnHotkey("")}
                    color={subLabelColor}
                    _hover={{ color: themeColor }}
                  >
                    {t("colorPicker.clear")}</Button>
                )}
              </HStack>
            </Box>

            {/* 复位到屏幕中央 */}
            <Box>
              <Text color={labelColor} fontSize="sm" fontWeight="medium" mb={2}>
                {t("music.desktopLyrics.windowPosition")}</Text>
              <Button
                size="sm"
                variant="outline"
                w="100%"
                leftIcon={<LocateFixed size={14} />}
                onClick={() => centerLyricsWindow()}
                borderColor={themeColor}
                color={themeColor}
                _hover={{
                  bg: hexToRgba(themeColor, 0.12),
                }}
              >
                {t("music.desktopLyrics.resetPosition")}</Button>
            </Box>
          </VStack>
          </HStack>
        </ModalBody>

        <ModalFooter>
          <Button
            variant="ghost"
            onClick={onClose}
            color={themeColor}
            _hover={{ bg: hexToRgba(themeColor, 0.1) }}
          >
            {t("common.done")}</Button>
        </ModalFooter>
        <input
          id="desktop-lyrics-font-upload"
          type="file"
          accept=".ttf,.otf,.woff,.woff2"
          style={{ display: "none" }}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) {
              const family = file.name
                .replace(/\.(ttf|otf|woff|woff2)$/i, "")
                .replace(/\s+/g, "-");
              try {
                await importCustomFont(file);
                await useMusicStore.getState().setDesktopLyricsFontFamily(family);
              } catch (err) {
                if (err instanceof Error && err.message === "DUPLICATE_FONT") {
                  toast({
                    title: t("music.desktopLyrics.fontExists"),
                    status: "warning",
                    duration: 2000,
                    isClosable: true,
                  });
                } else {
                  toast({
                    title: t("music.desktopLyrics.fontImportFailed"),
                    status: "error",
                    duration: 2000,
                    isClosable: true,
                  });
                }
              }
            }
            e.target.value = "";
          }}
        />
      </ModalContent>
    </Modal>
  );
}

export const DesktopLyricsSettingsModal = memo(DesktopLyricsSettingsModalInner);
