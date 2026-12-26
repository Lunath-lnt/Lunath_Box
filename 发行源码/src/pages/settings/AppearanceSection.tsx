// 自 SettingsPage.tsx 拆出：外观设置分组（含主题色设置子组件）
import { Box, Flex, HStack, Text, Badge, VStack, Divider, useColorModeValue, Button, Slider, SliderTrack, SliderFilledTrack, SliderThumb, Tooltip, SimpleGrid, Input } from "@chakra-ui/react";
import { asset } from "@/lib/asset-path";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { LuCheck, LuUpload, LuX, LuPalette } from "react-icons/lu";
import { useState, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useBackground, MAX_BG_IMAGES } from "@/contexts/background-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAccentText } from "./accent-text";
import { useThemeMode } from "@/contexts/theme-mode-context";
import { useUiStyle } from "@/contexts/ui-style-context";
import { useRadius } from "@/contexts/radius-context";
import { RADIUS_DEFAULT, RADIUS_MAX, RADIUS_MIN, radiusLgPx } from "@/lib/appearance-radius";
import { useFont } from "@/contexts/font-context";
import { PRESET_COLORS } from "@/lib/color-utils";
import { CustomColorPicker } from "@/components/special/custom-color-picker";
import { MOTION_KEY, MOTION_LEVELS, MOTION_AUTO_ENABLED_KEY, MOTION_AUTO_LOCKED_KEY, SHADOW_KEY, SHADOW_LEVELS, FONT_SIZE_KEY, FONT_SIZE_LEVELS, FONT_WEIGHT_KEY, FONT_WEIGHT_LEVELS, GRID_COLUMNS_KEY, GRID_COLUMNS, applyMotionLevel, applyShadowLevel, applyFontSizeLevel, applyFontWeightLevel, applyGridColumns, applyMotionAutoNow, defaultMotionLevel, isMotionAutoEnabled, lockMotionAuto, readMotionLevel, resumeMotionAuto, getMotionAutoState, getCurrentAutoMotionLevel, subscribeMotionAuto, pickSaved, readShadowLevel, readFontSizeLevel, readFontWeightLevel, readGridColumns, type MotionLevel, type MotionAutoSnapshot, type AutoPerfReason, type ShadowLevel, type FontSizeLevel, type FontWeightLevel, type GridColumns } from "@/lib/appearance-quality";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { LiquidGlassButton } from "@/components/special/liquid-glass-button";
import { ThemeSwitch } from "@/components/special/theme-switch";
import { CustomSelect } from "@/components/special/custom-select";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { store } from "@/lib/store";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import {
  AURORA_REFRESH_STORAGE_KEY,
  formatAuroraRefreshSeconds,
  readAuroraRefreshMs,
  sanitizeAuroraRefreshMs,
  secondsToAuroraRefreshMs,
  writeAuroraRefreshMs,
} from "@/lib/aurora-refresh";
import {
  readAuroraDensity,
  readAuroraSections,
  writeAuroraDensity,
  writeAuroraSections,
  type AuroraSections,
} from "@/lib/aurora-settings";
import {
  readHideMusicIslandWhilePlaying,
  writeHideMusicIslandWhilePlaying,
} from "@/lib/island-settings";

function ThemeColorSettings() {
  const { t } = useTranslation();
  const {
    config,
    setPrimaryColor,
    resetToDefault,
  } = useThemeColor();
  
  const labelColor = useColorModeValue("gray.800", "white");
  const subLabelColor = useColorModeValue("gray.600", "gray.300");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const presetBorderColor = useColorModeValue("gray.200", "#444444");
  const presetActiveBorderColor = useColorModeValue("gray.400", "#666666");
  
  const handlePresetClick = (color: string) => {
    setPrimaryColor(color);
  };
  
  return (
    <Box mb={6}>
      <Text
        fontSize="xs"
        fontWeight="semibold"
        color={subLabelColor}
        mb={3}
        textTransform="uppercase"
        letterSpacing="0.05em"
      >
        {t("settings.appearanceSettings.themeColor")}
      </Text>
      <LiquidGlassCard px={4} py={3} boxShadow="sm">
        <VStack spacing={4} align="stretch">
          <Box>
            <HStack mb={2}>
              <LuPalette size={14} />
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.appearanceSettings.presets")}
              </Text>
            </HStack>
            <HStack spacing={2} flexWrap="wrap">
              {PRESET_COLORS.map((preset) => (
                <Tooltip key={preset.value} label={t(preset.labelKey)}>
                  <Box
                    w="2rem"
                    h="2rem"
                    borderRadius="lg"
                    bg={preset.value}
                    cursor="pointer"
                    border="2px solid"
                    borderColor={config.primaryColor === preset.value ? presetActiveBorderColor : presetBorderColor}
                    boxShadow={config.primaryColor === preset.value ? "0 0 0 2px rgba(255,255,255,0.2)" : "none"}
                    onClick={() => handlePresetClick(preset.value)}
                    transition="all 0.2s"
                    _hover={{ transform: "scale(1.1)" }}
                  />
                </Tooltip>
              ))}
            </HStack>
          </Box>
          
          <Divider borderColor={cardBorder} />
          
          <Box>
            <Text fontSize="xs" color={subLabelColor} mb={2}>
              {t("settings.appearanceSettings.customColor")}
            </Text>
            <CustomColorPicker color={config.primaryColor} onChange={setPrimaryColor} />
          </Box>
          
          <HStack justify="flex-end">
            <Button
              size="xs"
              variant="ghost"
              onClick={resetToDefault}
            >
              {t("settings.appearanceSettings.resetToDefault")}
            </Button>
          </HStack>
        </VStack>
      </LiquidGlassCard>
    </Box>
  );
}

function AppearanceSettings() {
  const bgValue3 = useColorModeValue("gray.200", "#222222");
  const bgValue2 = useColorModeValue("gray.200", "#222222");
  const bgValue = useColorModeValue("gray.200", "gray.700");
  const borderColorValue2 = useColorModeValue("rgba(0,0,0,0.08)", "rgba(255,255,255,0.08)");
  const borderColorValue = useColorModeValue("rgba(0,0,0,0.08)", "rgba(255,255,255,0.08)");
  const { t } = useTranslation();
  const { getActiveColor } = useThemeColor();
  const accentText = useAccentText();
  const { font, setFont, fontOptions, importCustomFont, removeCustomFont, importing } = useFont();
  const {
    backgroundMode,
    customBgImages,
    activeBgIndex,
    dynamicBgVideo,
    setBackgroundMode,
    addCustomBgImage,
    removeCustomBgImage,
    setActiveBgIndex,
    setDynamicBgVideo,
    configuredLiquidGlassEnabled: liquidGlassEnabled,
    setLiquidGlassEnabled,
    configuredLiquidGlassBlur: liquidGlassBlur,
    setLiquidGlassBlur,
    configuredLiquidGlassMode: liquidGlassMode,
    setLiquidGlassMode,
    configuredIslandLiquidGlassEnabled: islandLiquidGlassEnabled,
    setIslandLiquidGlassEnabled,
    backgroundBlur,
    setBackgroundBlur,
    activePresetIndex,
    presetBackgrounds,
    setActivePresetIndex,
    carouselEnabled,
    setCarouselEnabled,
    carouselIntervalSec,
    setCarouselIntervalSec,
    jellyBounceEnabled,
    setJellyBounceEnabled,
    mrColorMode,
    mrCustomColor,
    setMrColorMode,
    setMrCustomColor,
    configuredTransparentTexture: transparentTexture,
    setTransparentTexture,
    bgBrightness,
    bgSaturation,
    bgTopFadeStrength,
    setBgBrightness,
    setBgSaturation,
    setBgTopFadeStrength,
    islandRadiusMode,
    setIslandRadiusMode,
    islandSurface,
    setIslandSurface,
  } = useBackground();
  const videoPreviewSrc = useMemo(() => dynamicBgVideo ? convertFileSrc(dynamicBgVideo) : null, [dynamicBgVideo]);
  /**
   * 界面质感：动效等级 + 阴影强度。
   * 档位真正生效靠写在 <html> 的两个 data 属性上（样式全在 index.css），
   * 这里只负责"读出来给下拉框、改出去立刻生效并存档"。
   * 读档顺序与其它设置项一致：settings.json 优先，读不到再退 localStorage，
   * 都没有就用默认档（动效默认还会看系统的"减少动态效果"）。
   */
  const [motionLevel, setMotionLevel] = useState<MotionLevel>(readMotionLevel);
  const [shadowLevel, setShadowLevel] = useState<ShadowLevel>(readShadowLevel);
  const [fontSizeLevel, setFontSizeLevel] = useState<FontSizeLevel>(readFontSizeLevel);
  const [fontWeightLevel, setFontWeightLevel] = useState<FontWeightLevel>(readFontWeightLevel);
  const [gridColumnsSetting, setGridColumnsSetting] = useState<GridColumns>(readGridColumns);
  const [auroraRefreshMs, setAuroraRefreshMs] = useState(readAuroraRefreshMs);
  const [auroraRefreshDraft, setAuroraRefreshDraft] = useState(() => formatAuroraRefreshSeconds(readAuroraRefreshMs()));
  const [auroraDensity, setAuroraDensity] = useState(readAuroraDensity);
  const [auroraSections, setAuroraSections] = useState(readAuroraSections);
  const updateAuroraDensity = (value: string) => setAuroraDensity(writeAuroraDensity(value));
  const toggleAuroraSection = (key: keyof AuroraSections) =>
    setAuroraSections(writeAuroraSections({ [key]: !auroraSections[key] }));
  const [hideMusicIslandWhilePlaying, setHideMusicIslandWhilePlaying] = useState(readHideMusicIslandWhilePlaying);
  const toggleHideMusicIsland = () => {
    const next = !hideMusicIslandWhilePlaying;
    writeHideMusicIslandWhilePlaying(next);
    setHideMusicIslandWhilePlaying(next);
  };
  // 性能自适应适配（v13.0.0 唯一控制器，14.3.2 强化）：订阅内部实时快照保证 UI 与后台完全一致
  const [motionAuto, setMotionAuto] = useState<boolean>(isMotionAutoEnabled);
  const [autoSnap, setAutoSnap] = useState<MotionAutoSnapshot>(() => getMotionAutoState());
  useEffect(() => subscribeMotionAuto((snap) => { setAutoSnap(snap); setMotionAuto(snap.enabled); }), []);
  useEffect(() => {
    (async () => {
      const m = pickSaved<MotionLevel>(await store.get<string>(MOTION_KEY), MOTION_KEY, MOTION_LEVELS, defaultMotionLevel());
      const s = pickSaved<ShadowLevel>(await store.get<string>(SHADOW_KEY), SHADOW_KEY, SHADOW_LEVELS, "standard");
      const fs = pickSaved<FontSizeLevel>(await store.get<string>(FONT_SIZE_KEY), FONT_SIZE_KEY, FONT_SIZE_LEVELS, "standard");
      const fw = pickSaved<FontWeightLevel>(await store.get<string>(FONT_WEIGHT_KEY), FONT_WEIGHT_KEY, FONT_WEIGHT_LEVELS, "standard");
      const gc = pickSaved<GridColumns>(await store.get<string>(GRID_COLUMNS_KEY), GRID_COLUMNS_KEY, GRID_COLUMNS, "4");
      setMotionLevel(m);
      setShadowLevel(s);
      setFontSizeLevel(fs);
      setFontWeightLevel(fw);
      setGridColumnsSetting(gc);
      // 存档里存的是"用户基准档"，自动降档生效时实际档位更低：
      // 这里不能拿基准档覆盖，否则一进设置页就把自动降档抹平了
      applyMotionLevel(getCurrentAutoMotionLevel() ?? m);
      setMotionAuto(isMotionAutoEnabled());
      setAutoSnap(getMotionAutoState());
      applyShadowLevel(s);
      applyFontSizeLevel(fs);
      applyFontWeightLevel(fw);
      applyGridColumns(gc);
    })();
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await store.get<number | string>(AURORA_REFRESH_STORAGE_KEY);
      if (saved === null || saved === undefined) return;
      const safe = sanitizeAuroraRefreshMs(saved);
      writeAuroraRefreshMs(safe);
      setAuroraRefreshMs(safe);
      setAuroraRefreshDraft(formatAuroraRefreshSeconds(safe));
    })();
  }, []);
  const changeMotionLevel = (next: string) => {
    if (!MOTION_LEVELS.includes(next as MotionLevel)) return;
    const v = next as MotionLevel;
    // 用户手动挑过档位 -> 暂停自适应（写锁标记并停观察），UI 立即显示「已因手动选择档位而暂停」
    lockMotionAuto();
    store.set(MOTION_AUTO_LOCKED_KEY, true);
    setMotionLevel(v);
    applyMotionLevel(v);
    localStorage.setItem(MOTION_KEY, v);
    store.set(MOTION_KEY, v).then(() => store.save());
    setAutoSnap(getMotionAutoState());
  };
  // 「性能自适应适配」唯一开关：打开立即解除手工锁恢复自适应；关掉恢复用户基准档并持久化
  const changeMotionAuto = (enabled: boolean) => {
    setMotionAuto(enabled);
    localStorage.setItem(MOTION_AUTO_ENABLED_KEY, enabled ? "true" : "false");
    if (enabled) {
      resumeMotionAuto();
      store.delete(MOTION_AUTO_LOCKED_KEY);
    } else {
      applyMotionAutoNow();
      applyMotionLevel(readMotionLevel());
    }
    setAutoSnap(getMotionAutoState());
    store.set(MOTION_AUTO_ENABLED_KEY, enabled).then(() => store.save());
  };
  const changeShadowLevel = (next: string) => {
    if (!SHADOW_LEVELS.includes(next as ShadowLevel)) return;
    const v = next as ShadowLevel;
    setShadowLevel(v);
    applyShadowLevel(v);
    localStorage.setItem(SHADOW_KEY, v);
    store.set(SHADOW_KEY, v).then(() => store.save());
  };
  const resetQualityDefaults = () => {
    const next = {
      motion: "standard" as MotionLevel,
      shadow: "standard" as ShadowLevel,
      fontSize: "standard" as FontSizeLevel,
      fontWeight: "standard" as FontWeightLevel,
      columns: "4" as GridColumns,
    };
    setMotionLevel(next.motion);
    setShadowLevel(next.shadow);
    setFontSizeLevel(next.fontSize);
    setFontWeightLevel(next.fontWeight);
    setGridColumnsSetting(next.columns);
    applyMotionLevel(next.motion);
    applyShadowLevel(next.shadow);
    applyFontSizeLevel(next.fontSize);
    applyFontWeightLevel(next.fontWeight);
    applyGridColumns(next.columns);
    localStorage.setItem(MOTION_KEY, next.motion);
    localStorage.setItem(SHADOW_KEY, next.shadow);
    localStorage.setItem(FONT_SIZE_KEY, next.fontSize);
    localStorage.setItem(FONT_WEIGHT_KEY, next.fontWeight);
    localStorage.setItem(GRID_COLUMNS_KEY, next.columns);
    store.set(MOTION_KEY, next.motion);
    store.set(SHADOW_KEY, next.shadow);
    store.set(FONT_SIZE_KEY, next.fontSize);
    store.set(FONT_WEIGHT_KEY, next.fontWeight);
    store.set(GRID_COLUMNS_KEY, next.columns).then(() => store.save());
    // 「恢复默认配置」等于用户把选择权交回默认：清掉手工锁，让性能自适应重新接管
    resumeMotionAuto();
    store.delete(MOTION_AUTO_LOCKED_KEY);
    setAutoSnap(getMotionAutoState());
  };
  const changeFontSizeLevel = (next: string) => {
    if (!FONT_SIZE_LEVELS.includes(next as FontSizeLevel)) return;
    const v = next as FontSizeLevel;
    setFontSizeLevel(v);
    applyFontSizeLevel(v);
    localStorage.setItem(FONT_SIZE_KEY, v);
    store.set(FONT_SIZE_KEY, v).then(() => store.save());
  };
  const changeFontWeightLevel = (next: string) => {
    if (!FONT_WEIGHT_LEVELS.includes(next as FontWeightLevel)) return;
    const v = next as FontWeightLevel;
    setFontWeightLevel(v);
    applyFontWeightLevel(v);
    localStorage.setItem(FONT_WEIGHT_KEY, v);
    store.set(FONT_WEIGHT_KEY, v).then(() => store.save());
  };
  const changeGridColumns = (next: string) => {
    if (!GRID_COLUMNS.includes(next as GridColumns)) return;
    const v = next as GridColumns;
    setGridColumnsSetting(v);
    applyGridColumns(v);
    localStorage.setItem(GRID_COLUMNS_KEY, v);
    store.set(GRID_COLUMNS_KEY, v).then(() => store.save());
  };
  const applyAuroraRefresh = (rawSeconds: number | string) => {
    const safe = secondsToAuroraRefreshMs(rawSeconds);
    setAuroraRefreshMs(safe);
    setAuroraRefreshDraft(formatAuroraRefreshSeconds(safe));
    writeAuroraRefreshMs(safe);
    store.set(AURORA_REFRESH_STORAGE_KEY, safe).then(() => store.save());
  };
  const motionOptions = useMemo(
    () => [
      { value: "off", label: t("settings.appearanceSettings.motionOff") },
      { value: "standard", label: t("settings.appearanceSettings.motionStandard") },
      { value: "rich", label: t("settings.appearanceSettings.motionRich") },
      { value: "max", label: t("settings.appearanceSettings.motionMax") },
    ],
    [t]
  );
  const motionAutoLevelBadgeLabel = (lvl: MotionLevel | null): string => {
    if (lvl === "off") return t("settings.appearanceSettings.motionAutoLevelOff");
    if (lvl === "standard") return t("settings.appearanceSettings.motionAutoLevelStandard");
    if (lvl === "rich") return t("settings.appearanceSettings.motionAutoLevelRich");
    return t("settings.appearanceSettings.motionAutoLevelMax");
  };
  const motionAutoReasonText = (reason: AutoPerfReason): string => {
    switch (reason) {
      case "slow": return t("settings.appearanceSettings.motionReasonSlow");
      case "severe": return t("settings.appearanceSettings.motionReasonSevere");
      case "reduced_motion": return t("settings.appearanceSettings.motionReasonReducedMotion");
      case "stable":
      case "recovering": return t("settings.appearanceSettings.motionReasonStable");
      default: return t("settings.appearanceSettings.motionReasonSampling");
    }
  };
  const autoSwitchOn = motionAuto && autoSnap.enabled && !autoSnap.locked;
  const autoStatusLabel = autoSnap.locked
    ? t("settings.appearanceSettings.motionAutoPaused")
    : autoSwitchOn
      ? t("settings.appearanceSettings.motionAutoRunning")
      : t("settings.appearanceSettings.motionAutoOff");
  const fontSizeOptions = useMemo(
    () => [
      { value: "compact", label: t("settings.appearanceSettings.fontSizeCompact") },
      { value: "standard", label: t("settings.appearanceSettings.fontSizeStandard") },
      { value: "large", label: t("settings.appearanceSettings.fontSizeLarge") },
      { value: "xlarge", label: t("settings.appearanceSettings.fontSizeXlarge") },
    ],
    [t]
  );
  const fontWeightOptions = useMemo(
    () => [
      { value: "regular", label: t("settings.appearanceSettings.fontWeightRegular") },
      { value: "standard", label: t("settings.appearanceSettings.fontWeightStandard") },
      { value: "bold", label: t("settings.appearanceSettings.fontWeightBold") },
    ],
    [t]
  );
  const gridColumnsOptions = useMemo(
    () => [
      { value: "3", label: t("settings.appearanceSettings.gridColumnsThree") },
      { value: "4", label: t("settings.appearanceSettings.gridColumnsFour") },
    ],
    [t]
  );
  const shadowOptions = useMemo(
    () => [
      { value: "soft", label: t("settings.appearanceSettings.shadowSoft") },
      { value: "standard", label: t("settings.appearanceSettings.shadowStandard") },
      { value: "bold", label: t("settings.appearanceSettings.shadowBold") },
    ],
    [t]
  );
  const adaptiveTitle = useAdaptiveTextColor();
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const labelColor = useColorModeValue("gray.800", "white");
  const subLabelColor = useColorModeValue("gray.600", "gray.300");
  const emptySlotBg = useColorModeValue("gray.100", "#1a1a1a");
  const emptySlotBorder = useColorModeValue("gray.200", "#333333");
  const activeSlotBorder = useColorModeValue("blue.400", "blue.300");
  const modeButtonActiveBg = useColorModeValue("blue.500", "blue.400");
  const modeButtonActiveColor = useColorModeValue("gray.800", "white");
  const modeButtonInactiveBg = useColorModeValue("gray.100", "#1a1a1a");
  const modeButtonInactiveBorder = useColorModeValue("gray.200", "#333333");
  // 圆角预览块：填充与描边都要在亮/暗壁纸上看得见，否则等于隐形
  const radiusSwatchBg = useColorModeValue("gray.200", "whiteAlpha.300");
  const radiusSwatchBorder = useColorModeValue("gray.300", "whiteAlpha.400");
  const radiusSliderTrackBg = useColorModeValue("gray.200", "gray.700");
  const glassSectionBorder = useColorModeValue("rgba(0,0,0,0.08)", "rgba(255,255,255,0.08)");
  const toast = useDynamicIsland("settings");

  const themeOptions = [
    { value: "system", label: t("settings.appearanceSettings.themeSystem") },
    { value: "light", label: t("settings.appearanceSettings.themeLight") },
    { value: "dark", label: t("settings.appearanceSettings.themeDark") },
  ];

  const { themeMode, setThemeMode } = useThemeMode();
  const { style: uiStyle, setStyle: setUiStyle, styles: uiStyles } = useUiStyle();
  const { value: radiusValue, setValue: setRadiusValue, reset: resetRadius } = useRadius();

  const handleThemeChange = (value: string) => {
    setThemeMode(value as "system" | "light" | "dark");
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        const success = addCustomBgImage(result);
        if (!success) {
          toast({
            title: t("settings.appearanceSettings.maxImagesReached") || "最多只能添加4张背景图片",
            status: "warning",
            duration: 2000,
            isClosable: true,
          });
        }
      };
      reader.readAsDataURL(file);
    }
    e.target.value = "";
  };

  const handleVideoUpload = async () => {
    try {
      const filePath = await invoke<string | null>("pick_video_file");
      if (filePath) {
        const ext = filePath.split(".").pop()?.toLowerCase();
        const supportedFormats = ["mp4", "webm"];
        if (ext && !supportedFormats.includes(ext)) {
          toast({
            title: t("settings.appearanceSettings.unsupportedVideoFormat"),
            status: "warning",
            duration: 3000,
            isClosable: true,
          });
          return;
        }
        setDynamicBgVideo(filePath);
      }
    } catch (error) {
      console.error("选择视频文件失败:", error);
    }
  };

  const handleAddClick = () => {
    if (customBgImages.length >= MAX_BG_IMAGES) {
      toast({
        title: t("settings.appearanceSettings.maxImagesReached") || "最多只能添加4张背景图片",
        status: "warning",
        duration: 2000,
        isClosable: true,
      });
      return;
    }
    const input = document.getElementById("bg-upload-new") as HTMLInputElement;
    input?.click();
  };

  const handleVideoAddClick = () => {
    handleVideoUpload();
  };

  return (
    <Box>
      <Text fontSize="lg" fontWeight="bold" mb={6} color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
        {t("settings.appearanceSettings.title")}
      </Text>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.appearanceSettings.theme")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <HStack justify="space-between">
            <Text fontSize="sm" color={labelColor}>
              {t("settings.appearanceSettings.themeStyle")}
            </Text>
            <CustomSelect
              value={themeMode}
              onChange={handleThemeChange}
              options={themeOptions}
              width="min(8.75rem, 100%)"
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
          {t("settings.appearanceSettings.uiStyle")}
        </Text>
        <SimpleGrid columns={{ base: 1, md: 2, xl: 3 }} spacing={3}>
          {uiStyles.map((meta) => {
            const isActive = meta.id === uiStyle;
            // 9 套风格全部带 nameKey / descKey，统一走语言包
            const styleName = meta.nameKey ? t(meta.nameKey) : meta.name;
            const styleDesc = meta.descKey ? t(meta.descKey) : meta.desc;
            return (
              <LiquidGlassCard
                key={meta.id}
                px={4}
                py={3.5}
                boxShadow="sm"
                cursor="pointer"
                borderWidth="2px"
                borderColor={isActive ? getActiveColor() : "transparent"}
                onClick={() => {
                  if (isActive) return;
                  setUiStyle(meta.id);
                  toast({
                    title: `${t("settings.appearanceSettings.uiStyleChanged")}${t("common.colon")}${styleName}`,
                    status: "success",
                    duration: 1500,
                    isClosable: true,
                  });
                }}
              >
                <HStack spacing={1.5} mb={2}>
                  {meta.swatch.map((c) => (
                    <Box key={c} boxSize="0.875rem" borderRadius="0.25rem" bg={c} border="1px solid" borderColor={cardBorder} />
                  ))}
                  {isActive && (
                    <Text fontSize="0.6875rem" color={accentText} fontWeight="semibold" ml="auto">
                      {t("settings.appearanceSettings.uiStyleCurrent")}
                    </Text>
                  )}
                </HStack>
                <Text fontSize="sm" fontWeight="medium" color={labelColor}>
                  {styleName}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5} lineHeight="1.5">
                  {styleDesc}
                </Text>
              </LiquidGlassCard>
            );
          })}
        </SimpleGrid>
        <Text fontSize="xs" color={subLabelColor} mt={2}>
          {t("settings.appearanceSettings.uiStyleHint")}
        </Text>
      </Box>

      {uiStyle === "aurora" && (
        <Box mb={6}>
          <Text
            fontSize="xs"
            fontWeight="semibold"
            color={adaptiveTitle.text}
            textShadow={adaptiveTitle.shadow}
            mb={3}
            textTransform="uppercase"
            letterSpacing="0.05em"
          >
            {t("settings.appearanceSettings.auroraCockpit")}
          </Text>
          <LiquidGlassCard px={4} py={3.5} boxShadow="sm">
            <VStack align="stretch" spacing={4}>
              <Box>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.auroraRefreshLabel", "首页刷新频率")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5} lineHeight="1.7">
                  {t(
                    "settings.appearanceSettings.auroraRefreshDesc",
                    "最低 0.5 秒，最高无上限；离开首页或窗口隐藏时自动暂停，重新进入后立即刷新。",
                  )}
                </Text>
              </Box>
              <HStack spacing={2} wrap="wrap" align="center">
                {[0.5, 1, 2, 3, 5, 10, 30].map((seconds) => {
                  const selected = auroraRefreshMs === seconds * 1000;
                  return (
                    <Button
                      key={seconds}
                      size="xs"
                      variant={selected ? "solid" : "outline"}
                      bg={selected ? getActiveColor() : undefined}
                      color={selected ? "#ffffff" : labelColor}
                      borderColor={selected ? getActiveColor() : borderColorValue}
                      onClick={() => applyAuroraRefresh(seconds)}
                    >
                      {seconds}s
                    </Button>
                  );
                })}
                <HStack spacing={1.5} ml={{ base: 0, md: "auto" }}>
                  <Input
                    size="sm"
                    type="number"
                    min={0.5}
                    step="any"
                    width="min(8rem, 100%)"
                    value={auroraRefreshDraft}
                    onChange={(event) => setAuroraRefreshDraft(event.target.value)}
                    onBlur={() => {
                      const parsed = Number(auroraRefreshDraft);
                      applyAuroraRefresh(Number.isFinite(parsed) ? parsed : auroraRefreshMs / 1000);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        const parsed = Number(auroraRefreshDraft);
                        applyAuroraRefresh(Number.isFinite(parsed) ? parsed : auroraRefreshMs / 1000);
                      }
                    }}
                    aria-label={t("settings.appearanceSettings.auroraRefreshCustom", "自定义刷新秒数")}
                    bg={bgValue}
                    borderColor={borderColorValue}
                  />
                  <Text fontSize="xs" color={subLabelColor}>{t("common.seconds", "秒")}</Text>
                </HStack>
              </HStack>
              <HStack justify="space-between" align="center">
                <Box flex={1}>
                  <Text fontSize="sm" color={labelColor} fontWeight="medium">
                    {t("settings.appearanceSettings.auroraDensityLabel")}
                  </Text>
                  <Text fontSize="xs" color={subLabelColor} mt={0.5} lineHeight="1.7">
                    {t("settings.appearanceSettings.auroraDensityDesc")}
                  </Text>
                </Box>
                <CustomSelect
                  value={auroraDensity}
                  onChange={updateAuroraDensity}
                  options={[
                    { value: "comfortable", label: t("settings.appearanceSettings.auroraDensityComfortable") },
                    { value: "compact", label: t("settings.appearanceSettings.auroraDensityCompact") },
                  ]}
                  width="8.75rem"
                  aria-label={t("settings.appearanceSettings.auroraDensityLabel")}
                />
              </HStack>
              <Box>
                <Text fontSize="sm" color={labelColor} fontWeight="medium" mb={2}>
                  {t("settings.appearanceSettings.auroraSectionsLabel")}
                </Text>
                <VStack align="stretch" spacing={3}>
                  <HStack justify="space-between" align="center">
                    <Text fontSize="xs" color={subLabelColor}>{t("settings.appearanceSettings.auroraSectionHero")}</Text>
                    <ThemeSwitch size="md" isChecked={auroraSections.hero} onChange={() => toggleAuroraSection("hero")} />
                  </HStack>
                  <HStack justify="space-between" align="center">
                    <Text fontSize="xs" color={subLabelColor}>{t("settings.appearanceSettings.auroraSectionMetrics")}</Text>
                    <ThemeSwitch size="md" isChecked={auroraSections.metrics} onChange={() => toggleAuroraSection("metrics")} />
                  </HStack>
                  <HStack justify="space-between" align="center">
                    <Text fontSize="xs" color={subLabelColor}>{t("settings.appearanceSettings.auroraSectionHealth")}</Text>
                    <ThemeSwitch size="md" isChecked={auroraSections.health} onChange={() => toggleAuroraSection("health")} />
                  </HStack>
                  <HStack justify="space-between" align="center">
                    <Text fontSize="xs" color={subLabelColor}>{t("settings.appearanceSettings.auroraSectionQuickActions")}</Text>
                    <ThemeSwitch size="md" isChecked={auroraSections.quickActions} onChange={() => toggleAuroraSection("quickActions")} />
                  </HStack>
                </VStack>
              </Box>
              <Text fontSize="xs" color={subLabelColor}>
                {t("settings.appearanceSettings.auroraGlassFixed", "极光指挥舱与其他风格一样跟随上方液态玻璃开关与模糊设置：开启后呈现极致通透折射质感，关闭后恢复干净实色卡片；动效仍遵循全站设置。")}
              </Text>
            </VStack>
          </LiquidGlassCard>
        </Box>
      )}

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.appearanceSettings.quality")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <VStack spacing={0} align="stretch">
            <HStack justify="space-between">
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.motionLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.appearanceSettings.motionDesc")}
                </Text>
              </Box>
              <CustomSelect aria-label={t("settings.appearanceSettings.motionLabel")} value={motionLevel} onChange={changeMotionLevel} options={motionOptions} width="min(8.75rem, 100%)" />
            </HStack>
            <Divider />
            {/* 性能自适应适配已移至「液态玻璃」卡片旁（全站仅此一处开关） */}
            <HStack justify="space-between" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.shadowLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.appearanceSettings.shadowDesc")}
                </Text>
              </Box>
              <CustomSelect value={shadowLevel} onChange={changeShadowLevel} options={shadowOptions} width="min(8.75rem, 100%)" />
            </HStack>
            <Divider />
            {/* 界面圆角（v13.3.2）：0~100 连续滑杆，0 最圆 / 100 直角 / 默认 60（= 13.2.1 的圆角）。
                拖一下全站即时生效；下面的方块用当前 lg 值实时画出圆角做预览。 */}
            <VStack align="stretch" spacing={2} py={2}>
              <HStack justify="space-between" align="flex-start">
                <Box flex={1} pr={3}>
                  <Text fontSize="sm" color={labelColor} fontWeight="medium">
                    {t("settings.appearanceSettings.radiusLabel")}
                  </Text>
                  <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                    {t("settings.appearanceSettings.radiusDesc")}
                  </Text>
                </Box>
                <HStack spacing={2} h="20px" flexShrink={0}>
                  <Text fontSize="xs" color={subLabelColor}>
                    {t("settings.appearanceSettings.radiusCurrent")}
                  </Text>
                  <Text fontSize="sm" color={labelColor} fontWeight="bold" minW="1.75rem" textAlign="right">
                    {radiusValue}
                  </Text>
                  <Button
                    size="xs"
                    variant="ghost"
                    h="20px"
                    px={1.5}
                    isDisabled={radiusValue === RADIUS_DEFAULT}
                    onClick={resetRadius}
                  >
                    {t("settings.appearanceSettings.radiusReset")}
                  </Button>
                </HStack>
              </HStack>
              <Slider
                aria-label={t("settings.appearanceSettings.radiusLabel")}
                min={RADIUS_MIN}
                max={RADIUS_MAX}
                step={1}
                value={radiusValue}
                onChange={(v) => setRadiusValue(v)}
              >
                <SliderTrack bg={radiusSliderTrackBg}>
                  <SliderFilledTrack bg={modeButtonActiveBg} />
                </SliderTrack>
                <SliderThumb />
              </Slider>
              <HStack justify="space-between" align="center">
                <HStack spacing={2.5}>
                  <Box
                    w="48px"
                    h="48px"
                    bg={radiusSwatchBg}
                    border="1px solid"
                    borderColor={radiusSwatchBorder}
                    style={{ borderRadius: `${radiusLgPx(radiusValue)}px` }}
                  />
                  <VStack align="flex-start" spacing={0}>
                    <Text fontSize="xs" color={subLabelColor}>
                      {t("settings.appearanceSettings.radiusPreview")}
                    </Text>
                    <Text fontSize="xs" color={labelColor} fontWeight="medium">
                      {radiusLgPx(radiusValue)}px
                    </Text>
                  </VStack>
                </HStack>
                <VStack align="flex-end" spacing={0}>
                  <Text fontSize="xs" color={subLabelColor}>
                    {RADIUS_MIN} · {t("settings.appearanceSettings.radiusRound")}
                  </Text>
                  <Text fontSize="xs" color={subLabelColor}>
                    {RADIUS_MAX} · {t("settings.appearanceSettings.radiusSharp")}
                  </Text>
                </VStack>
              </HStack>
            </VStack>
            <Divider />
            <HStack justify="space-between" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.fontSizeLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.appearanceSettings.fontSizeDesc")}
                </Text>
              </Box>
              <CustomSelect value={fontSizeLevel} onChange={changeFontSizeLevel} options={fontSizeOptions} width="min(8.75rem, 100%)" />
            </HStack>
            <Divider />
            <HStack justify="space-between" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.fontWeightLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.appearanceSettings.fontWeightDesc")}
                </Text>
              </Box>
              <CustomSelect value={fontWeightLevel} onChange={changeFontWeightLevel} options={fontWeightOptions} width="min(8.75rem, 100%)" />
            </HStack>
            <Divider />
            <HStack justify="space-between" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.gridColumnsLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.appearanceSettings.gridColumnsDesc")}
                </Text>
              </Box>
              <CustomSelect value={gridColumnsSetting} onChange={changeGridColumns} options={gridColumnsOptions} width="min(8.75rem, 100%)" />
            </HStack>
            <Divider />
            <HStack justify="flex-end" py={2}>
              <Button size="xs" variant="ghost" onClick={resetQualityDefaults}>
                {t("settings.appearanceSettings.resetQualityDefaults") || "恢复默认配置"}
              </Button>
            </HStack>
          </VStack>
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
          {t("settings.appearanceSettings.font")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <VStack spacing={0} align="stretch">
            <HStack justify="space-between">
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.fontLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.appearanceSettings.fontDesc")}
                </Text>
              </Box>
              <CustomSelect
                value={font}
                onChange={(val) => setFont(val)}
                options={fontOptions.map((opt) => ({
                  value: opt.value,
                  label: opt.label,
                }))}
                width="min(11.25rem, 100%)"
              />
            </HStack>
            <Divider />
            <HStack justify="space-between" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.importCustomFontLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.appearanceSettings.importCustomFontDesc")}
                </Text>
              </Box>
              <HStack spacing={2}>
                {importing && <Text fontSize="xs" color={subLabelColor}>{t("settings.appearanceSettings.importingFont")}</Text>}
                <LiquidGlassButton
                  size="xs"
                  variant="outline"
                  borderRadius="md"
                  leftIcon={<LuUpload size={12} />}
                  isLoading={importing}
                  onClick={() => {
                    const input = document.getElementById("custom-font-upload") as HTMLInputElement;
                    input?.click();
                  }}
                >
                  {t("settings.appearanceSettings.importFontButton")}
                </LiquidGlassButton>
              </HStack>
            </HStack>
            {fontOptions.filter(f => f.isCustom).length > 0 && (
              <>
                <Divider />
                {fontOptions.filter(f => f.isCustom).map((cf) => (
                  <HStack key={cf.value} justify="space-between" py={2}>
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {cf.label}
                    </Text>
                    <HStack spacing={2}>
                      <Tooltip label={t("settings.appearanceSettings.removeFont")}>
                        <Box
                          w="1.5rem"
                          h="1.5rem"
                          borderRadius="md"
                          display="flex"
                          alignItems="center"
                          justifyContent="center"
                          cursor="pointer"
                          transition="all 0.2s"
                          _hover={{ bg: "rgba(255,0,0,0.1)" }}
                          onClick={() => removeCustomFont(cf.value)}
                        >
                          <LuX size={14} color="red" />
                        </Box>
                      </Tooltip>
                    </HStack>
                  </HStack>
                ))}
              </>
            )}
          </VStack>
        </LiquidGlassCard>
        <input
          id="custom-font-upload"
          type="file"
          accept=".ttf,.otf,.woff,.woff2"
          style={{ display: "none" }}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) {
              try {
                await importCustomFont(file);
              } catch (err) {
                if (err instanceof Error && err.message === "DUPLICATE_FONT") {
                  toast({
                    title: t("settings.appearanceSettings.duplicateFont"),
                    status: "warning",
                    duration: 2000,
                    isClosable: true,
                  });
                } else {
                  toast({
                    title: t("settings.appearanceSettings.importFontFailed"),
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
          {t("settings.appearanceSettings.liquidGlass")}
          <Badge
            ml={2}
            fontSize="0.6rem"
            colorScheme="purple"
            variant="subtle"
            px={2}
            py={0.5}
            borderRadius="full"
          >
            BETA
          </Badge>
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <HStack justify="space-between">
            <Box flex={1}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.appearanceSettings.liquidGlassLabel")}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("settings.appearanceSettings.liquidGlassDesc")}
              </Text>
            </Box>
            <ThemeSwitch
              size="md"
              isChecked={liquidGlassEnabled}
              onChange={() => setLiquidGlassEnabled(!liquidGlassEnabled)}
              aria-label="liquid-glass-toggle"
            />
          </HStack>
          {/* 语义区分：液态玻璃 = 有没有磨砂（backdrop-filter），透明质感 = 底衬多实（底色不透明度）。
              两者互不从属，所以这一行不放在 liquidGlassEnabled 的从属区块里 */}
          <HStack
            justify="space-between"
            mt={4}
            pt={3}
            borderTop="1px solid"
            borderColor={glassSectionBorder}
          >
            <Box flex={1}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.appearanceSettings.transparentTextureLabel")}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("settings.appearanceSettings.transparentTextureDesc")}
              </Text>
            </Box>
            <ThemeSwitch
              size="md"
              isChecked={transparentTexture}
              onChange={() => setTransparentTexture(!transparentTexture)}
            />
          </HStack>
          {liquidGlassEnabled && (
            <Box mt={4} pt={3} borderTop="1px solid" borderColor={borderColorValue}>
              <HStack justify="space-between" mb={2}>
                <Text fontSize="sm" color={labelColor}>
                  {t("settings.appearanceSettings.liquidGlassModeLabel")}
                </Text>
                <CustomSelect
                  value={liquidGlassMode}
                  onChange={(val) => setLiquidGlassMode(val as "normal" | "real")}
                  width="min(10rem, 100%)"
                  options={[
                    { value: "normal", label: t("settings.appearanceSettings.liquidGlassModeNormal") },
                    { value: "real", label: t("settings.appearanceSettings.liquidGlassModeReal") },
                  ]}
                />
              </HStack>
              <Text fontSize="xs" color={subLabelColor} mt={1}>
                {liquidGlassMode === "real"
                  ? t("settings.appearanceSettings.liquidGlassModeRealDesc")
                  : t("settings.appearanceSettings.liquidGlassModeNormalDesc")}
              </Text>
            </Box>
          )}
          {liquidGlassEnabled && liquidGlassMode === "normal" && (
            <Box mt={4} pt={3} borderTop="1px solid" borderColor={borderColorValue2}>
              <HStack justify="space-between" mb={2}>
                <Text fontSize="sm" color={labelColor}>
                  {t("settings.appearanceSettings.liquidGlassBlurLabel")}
                </Text>
                <Text fontSize="sm" color={accentText} fontWeight="bold">{liquidGlassBlur}</Text>
              </HStack>
              <Slider
                value={liquidGlassBlur}
                min={1}
                max={120}
                step={1}
                onChange={(val) => setLiquidGlassBlur(val)}
              >
                <SliderTrack bg={bgValue}>
                  <SliderFilledTrack bg={getActiveColor()} />
                </SliderTrack>
                <SliderThumb />
              </Slider>
            </Box>
          )}
          {liquidGlassEnabled && (
            <Box mt={4} pt={3} borderTop="1px solid" borderColor={glassSectionBorder}>
              <HStack justify="space-between">
                <Box flex={1}>
                  <Text fontSize="sm" color={labelColor} fontWeight="medium">
                    {t("settings.appearanceSettings.islandLiquidGlassLabel")}
                  </Text>
                  <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                    {t("settings.appearanceSettings.islandLiquidGlassDesc")}
                  </Text>
                </Box>
                <ThemeSwitch
                  size="md"
                  isChecked={islandLiquidGlassEnabled}
                  onChange={() => setIslandLiquidGlassEnabled(!islandLiquidGlassEnabled)}
                />
              </HStack>
            </Box>
          )}
        </LiquidGlassCard>

          <LiquidGlassCard px={4} py={3} boxShadow="sm" mt={4} data-testid="motion-auto-card">
            <VStack align="stretch" spacing={2}>
              <Flex justify="space-between" align="center" wrap="wrap" gap={2}>
                <HStack spacing={2} flexWrap="wrap">
                  <Text fontSize="sm" color={labelColor} fontWeight="semibold">
                    {t("settings.appearanceSettings.motionAutoLabel")}
                  </Text>
                  <Badge
                    colorScheme={autoSnap.locked ? "orange" : autoSwitchOn ? "green" : "gray"}
                    variant="subtle"
                    px={2}
                    py={0.5}
                    borderRadius="full"
                    fontSize="xs"
                    data-testid="motion-auto-status-badge"
                  >
                    {autoStatusLabel}
                    {autoSwitchOn && autoSnap.level ? ` · ${motionAutoLevelBadgeLabel(autoSnap.level)}` : ""}
                  </Badge>
                </HStack>
                <ThemeSwitch
                  size="md"
                  isChecked={autoSwitchOn}
                  onChange={() => changeMotionAuto(!autoSwitchOn)}
                  aria-label="motion-auto-toggle"
                />
              </Flex>
              <Text fontSize="xs" color={subLabelColor}>
                {t("settings.appearanceSettings.motionAutoDesc")}
              </Text>
              {autoSwitchOn && (
                <Text fontSize="xs" fontWeight="medium" color="cyan.500" data-testid="motion-auto-fps-text">
                  {autoSnap.fps != null
                    ? t("settings.appearanceSettings.motionAutoFps", { fps: Math.round(autoSnap.fps), ms: (autoSnap.avgFrameMs ?? 0).toFixed(1) })
                    : t("settings.appearanceSettings.motionAutoSampling")}
                </Text>
              )}
              {autoSwitchOn && (
                <Text fontSize="xs" color={subLabelColor} data-testid="motion-auto-reason">
                  {motionAutoReasonText(autoSnap.reason)}
                </Text>
              )}
              {autoSnap.locked && (
                <Flex justify="space-between" align="center" mt={1} wrap="wrap" gap={2}>
                  <Text fontSize="xs" color={subLabelColor}>
                    {motionAutoLevelBadgeLabel(motionLevel)}
                  </Text>
                  <Button size="xs" colorScheme="cyan" variant="solid" onClick={() => changeMotionAuto(true)} data-testid="resume-motion-auto-btn">
                    {t("settings.appearanceSettings.motionResumeBtn")}
                  </Button>
                </Flex>
              )}
            </VStack>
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
          {t("settings.appearanceSettings.jellyBounce")}
          <Badge
            ml={2}
            fontSize="0.6rem"
            colorScheme="pink"
            variant="subtle"
            px={2}
            py={0.5}
            borderRadius="full"
          >
            BETA
          </Badge>
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <HStack justify="space-between">
            <Box flex={1}>
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.appearanceSettings.jellyBounceLabel")}
              </Text>
              <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                {t("settings.appearanceSettings.jellyBounceDesc")}
              </Text>
            </Box>
            <ThemeSwitch
              size="md"
              isChecked={jellyBounceEnabled}
              onChange={() => setJellyBounceEnabled(!jellyBounceEnabled)}
            />
          </HStack>
        </LiquidGlassCard>
      </Box>

      <ThemeColorSettings />

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.appearanceSettings.customBackground")}
        </Text>
        <LiquidGlassCard px={4} py={3} boxShadow="sm">
          <VStack spacing={4} align="stretch">
            <HStack justify="space-between">
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.appearanceSettings.customBackgroundLabel")}
              </Text>
              <ThemeSwitch
                size="md"
                isChecked={backgroundMode !== "none"}
                onChange={() => {
                  if (backgroundMode === "none") {
                    setBackgroundMode("image");
                  } else {
                    setBackgroundMode("none");
                  }
                }}
              />
            </HStack>

            {backgroundMode !== "none" && (
              <>
                <Divider borderColor={cardBorder} />

                <HStack spacing={2}>
                  <LiquidGlassCard
                    flex={1}
                    px={3}
                    py={2}
                    cursor="pointer"
                    onClick={() => setBackgroundMode("preset")}
                    border="1px solid"
                    borderColor={backgroundMode === "preset" ? getActiveColor() : "transparent"}
                    bg={backgroundMode === "preset" ? `${getActiveColor()}15` : "transparent"}
                  >
                    <Text
                      fontSize="sm"
                      color={backgroundMode === "preset" ? modeButtonActiveColor : labelColor}
                      textAlign="center"
                      fontWeight="medium"
                    >
                      {t("settings.appearanceSettings.presetBackground")}
                    </Text>
                  </LiquidGlassCard>
                  <LiquidGlassCard
                    flex={1}
                    px={3}
                    py={2}
                    cursor="pointer"
                    onClick={() => setBackgroundMode("image")}
                    border="1px solid"
                    borderColor={backgroundMode === "image" ? getActiveColor() : "transparent"}
                    bg={backgroundMode === "image" ? `${getActiveColor()}15` : "transparent"}
                  >
                    <Text
                      fontSize="sm"
                      color={backgroundMode === "image" ? modeButtonActiveColor : labelColor}
                      textAlign="center"
                      fontWeight="medium"
                    >
                      {t("settings.appearanceSettings.imageBackground")}
                    </Text>
                  </LiquidGlassCard>
                  <LiquidGlassCard
                    flex={1}
                    px={3}
                    py={2}
                    cursor="pointer"
                    onClick={() => setBackgroundMode("dynamic")}
                    border="1px solid"
                    borderColor={backgroundMode === "dynamic" ? getActiveColor() : "transparent"}
                    bg={backgroundMode === "dynamic" ? `${getActiveColor()}15` : "transparent"}
                  >
                    <Text
                      fontSize="sm"
                      color={backgroundMode === "dynamic" ? modeButtonActiveColor : labelColor}
                      textAlign="center"
                      fontWeight="medium"
                    >
                      {t("settings.appearanceSettings.dynamicBackground")}
                    </Text>
                  </LiquidGlassCard>
                  <LiquidGlassCard
                    flex={1}
                    px={3}
                    py={2}
                    cursor="pointer"
                    onClick={() => setBackgroundMode("mr")}
                    border="1px solid"
                    borderColor={backgroundMode === "mr" ? getActiveColor() : "transparent"}
                    bg={backgroundMode === "mr" ? `${getActiveColor()}15` : "transparent"}
                  >
                    <Text
                      fontSize="sm"
                      color={backgroundMode === "mr" ? modeButtonActiveColor : labelColor}
                      textAlign="center"
                      fontWeight="medium"
                    >
                      {t("settings.appearanceSettings.mrBackground")}
                    </Text>
                  </LiquidGlassCard>
                </HStack>

                {backgroundMode === "preset" && (
                  <>
                    <HStack justify="space-between" w="full">
                      <Box>
                        <Text fontSize="sm" color={labelColor} fontWeight="medium">
                          {t("settings.appearanceSettings.carouselLabel")}
                        </Text>
                        <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                          {t("settings.appearanceSettings.carouselDesc")}
                        </Text>
                      </Box>
                      <ThemeSwitch
                        size="md"
                        isChecked={carouselEnabled}
                        onChange={() => setCarouselEnabled(!carouselEnabled)}
                      />
                    </HStack>
                    {carouselEnabled && (
                      <Box px={1} pt={1}>
                        <HStack spacing={3} align="center" w="full">
                          <Text fontSize="xs" color={subLabelColor} flexShrink={0}>
                            {t("settings.appearanceSettings.carouselIntervalLabel")}
                          </Text>
                          <Slider
                            flex={1}
                            min={1}
                            max={120}
                            step={1}
                            value={carouselIntervalSec}
                            onChange={(v) => setCarouselIntervalSec(v)}
                            colorScheme="blue"
                          />
                          <Text fontSize="xs" color={labelColor} fontWeight="medium" minW="4.5rem" textAlign="right">
                            {carouselIntervalSec} {t("settings.appearanceSettings.carouselIntervalUnit")}
                          </Text>
                        </HStack>
                        <Text fontSize="xs" color={subLabelColor} mt={1}>
                          {t("settings.appearanceSettings.carouselIntervalDesc")}
                        </Text>
                      </Box>
                    )}
                    <HStack spacing={2} justify="flex-end">
                      {presetBackgrounds.map((preset, index) => (
                        <Box
                          key={preset.id}
                          position="relative"
                          w="clamp(9rem, 14vw, 10rem)"
                          aspectRatio="16 / 9"
                          borderRadius="lg"
                          overflow="hidden"
                          border="2px solid"
                          borderColor={index === activePresetIndex ? activeSlotBorder : emptySlotBorder}
                          cursor="pointer"
                          // 点预设必须同时声明「背景由用户自己选定」：
                          // 只改索引不置用户选定标记时，云端托管壁纸层（zIndex 相同、DOM 在后）
                          // 会盖在预设层上，表现为「点了没反应，先设一次动态壁纸才正常」。
                          onClick={() => {
                            setActivePresetIndex(index);
                            setBackgroundMode("preset");
                          }}
                          transition="all 0.2s"
                          _hover={{ borderColor: activeSlotBorder, transform: "scale(1.02)" }}
                        >
                          <img loading="lazy"                             src={preset.path}
                            alt={preset.name}
                            style={{
                              width: "100%",
                              height: "100%",
                              objectFit: "cover",
                            }}
                           />
                          {index === activePresetIndex && (
                            <Box
                              position="absolute"
                              bottom={1}
                              left="50%"
                              transform="translateX(-50%)"
                              bg="blue.500"
                              borderRadius="full"
                              px={1.5}
                              py={0.5}
                            >
                              <LuCheck size={10} color="white" />
                            </Box>
                          )}
                        </Box>
                      ))}
                    </HStack>
                  </>
                )}

                {backgroundMode === "image" && (
                  <HStack spacing={2} justify="flex-end">
                    {Array.from({ length: MAX_BG_IMAGES }, (_, index) => (
                      <Box
                        key={index}
                        position="relative"
                        w="clamp(9rem, 14vw, 10rem)"
                        aspectRatio="16 / 9"
                        borderRadius="lg"
                        overflow="hidden"
                        border="2px solid"
                        borderColor={
                          customBgImages[index]
                            ? index === activeBgIndex
                              ? activeSlotBorder
                              : cardBorder
                            : emptySlotBorder
                        }
                        cursor={customBgImages[index] ? "pointer" : "default"}
                        onClick={() => {
                          if (customBgImages[index]) {
                            setActiveBgIndex(index);
                          }
                        }}
                        transition="all 0.2s"
                        _hover={
                          customBgImages[index]
                            ? { borderColor: activeSlotBorder, transform: "scale(1.02)" }
                            : {}
                        }
                      >
                        {customBgImages[index] ? (
                          <>
                            <img loading="lazy"                               src={customBgImages[index]}
                              alt={`Background ${index + 1}`}
                              style={{
                                width: "100%",
                                height: "100%",
                                objectFit: "cover",
                              }}
                             />
                            <Box
                              position="absolute"
                              top={1}
                              right={1}
                              onClick={(e) => {
                                e.stopPropagation();
                                removeCustomBgImage(index);
                              }}
                              bg="blackAlpha.600"
                              borderRadius="full"
                              p={0.5}
                              cursor="pointer"
                              _hover={{ bg: "blackAlpha.800" }}
                              transition="all 0.2s"
                            >
                              <LuX size={12} color="white" />
                            </Box>
                            {index === activeBgIndex && (
                              <Box
                                position="absolute"
                                bottom={1}
                                left="50%"
                                transform="translateX(-50%)"
                                bg="blue.500"
                                borderRadius="full"
                                px={1.5}
                                py={0.5}
                              >
                                <LuCheck size={10} color="white" />
                              </Box>
                            )}
                          </>
                        ) : (
                          <Flex
                            w="100%"
                            h="100%"
                            bg={emptySlotBg}
                            align="center"
                            justify="center"
                            cursor="pointer"
                            onClick={handleAddClick}
                            _hover={{ bg: bgValue2 }}
                            transition="all 0.2s"
                          >
                            <LuUpload size={18} color={subLabelColor} />
                          </Flex>
                        )}
                      </Box>
                    ))}
                    <input
                      id="bg-upload-new"
                      type="file"
                      accept="image/*"
                      style={{ display: "none" }}
                      onChange={handleImageUpload}
                    />
                  </HStack>
                )}

                {backgroundMode === "dynamic" && (
                  <HStack spacing={2} justify="flex-end">
                    <Box
                      position="relative"
                      w="clamp(9rem, 14vw, 10rem)"
                      aspectRatio="16 / 9"
                      borderRadius="lg"
                      overflow="hidden"
                      border="2px solid"
                      borderColor={dynamicBgVideo ? activeSlotBorder : emptySlotBorder}
                    >
                      {dynamicBgVideo ? (
                        <>
                          <video
                            src={videoPreviewSrc!}
                            style={{
                              width: "100%",
                              height: "100%",
                              objectFit: "cover",
                            }}
                            muted
                            loop
                            autoPlay
                          />
                          <Box
                            position="absolute"
                            top={1}
                            right={1}
                            onClick={() => setDynamicBgVideo(null)}
                            bg="blackAlpha.600"
                            borderRadius="full"
                            p={0.5}
                            cursor="pointer"
                            _hover={{ bg: "blackAlpha.800" }}
                            transition="all 0.2s"
                          >
                            <LuX size={12} color="white" />
                          </Box>
                        </>
                      ) : (
                        <Flex
                          w="100%"
                          h="100%"
                          bg={emptySlotBg}
                          align="center"
                          justify="center"
                          cursor="pointer"
                          onClick={handleVideoAddClick}
                          _hover={{ bg: bgValue3 }}
                          transition="all 0.2s"
                          flexDirection="column"
                          gap={1}
                        >
                          <LuUpload size={20} color={subLabelColor} />
                          <Text fontSize="xs" color={subLabelColor}>
                            {t("settings.appearanceSettings.uploadVideo")}
                          </Text>
                        </Flex>
                      )}
                    </Box>
                  </HStack>
                )}

                {backgroundMode === "mr" && (
                  <VStack spacing={3} align="stretch">
                    <LiquidGlassCard px={4} py={3}>
                      <HStack spacing={3}>
                        <Box
                          w="clamp(9rem, 14vw, 10rem)"
                          aspectRatio="16 / 9"
                          borderRadius="lg"
                          overflow="hidden"
                          flexShrink={0}
                          position="relative"
                        >
                          <img
                            loading="lazy"
                            src={asset("/logo/MR.webp")}
                            alt="MR"
                            style={{
                              width: "100%",
                              height: "100%",
                              objectFit: "cover",
                              display: "block",
                            }}
                          />
                        </Box>
                        <Box flex={1}>
                          <Text fontSize="sm" color={labelColor} fontWeight="medium">
                            {t("settings.appearanceSettings.mrBackground")}
                          </Text>
                          <Text fontSize="xs" color={subLabelColor} mt={1}>
                            {t("settings.appearanceSettings.mrBackgroundDesc")}
                          </Text>
                        </Box>
                      </HStack>
                    </LiquidGlassCard>

                    <LiquidGlassCard px={4} py={3}>
                      <VStack spacing={3} align="stretch">
                        <HStack spacing={3}>
                          <Box
                            as="button"
                            flex={1}
                            px={3}
                            py={2}
                            borderRadius="lg"
                            border="2px solid"
                            borderColor={mrColorMode === "theme" ? getActiveColor() : cardBorder}
                            bg={mrColorMode === "theme" ? `${getActiveColor()}15` : "transparent"}
                            onClick={() => setMrColorMode("theme")}
                            textAlign="center"
                            cursor="pointer"
                            transition="all 0.2s"
                            _hover={{ borderColor: getActiveColor() }}
                          >
                            <Text fontSize="sm" fontWeight="medium" color={labelColor}>
                              {t("settings.appearanceSettings.mrColorTheme")}
                            </Text>
                            <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                              {t("settings.appearanceSettings.mrColorThemeDesc")}
                            </Text>
                          </Box>
                          <Box
                            as="button"
                            flex={1}
                            px={3}
                            py={2}
                            borderRadius="lg"
                            border="2px solid"
                            borderColor={mrColorMode === "custom" ? getActiveColor() : cardBorder}
                            bg={mrColorMode === "custom" ? `${getActiveColor()}15` : "transparent"}
                            onClick={() => setMrColorMode("custom")}
                            textAlign="center"
                            cursor="pointer"
                            transition="all 0.2s"
                            _hover={{ borderColor: getActiveColor() }}
                          >
                            <Text fontSize="sm" fontWeight="medium" color={labelColor}>
                              {t("settings.appearanceSettings.mrColorCustom")}
                            </Text>
                            <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                              {t("settings.appearanceSettings.mrColorCustomDesc")}
                            </Text>
                          </Box>
                        </HStack>
                        {mrColorMode === "custom" && (
                          <HStack justify="flex-end">
                            <CustomColorPicker color={mrCustomColor} onChange={setMrCustomColor} />
                          </HStack>
                        )}
                      </VStack>
                    </LiquidGlassCard>
                  </VStack>
                )}
              </>
            )}

            <Divider borderColor={cardBorder} />
            <HStack justify="space-between">
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.appearanceSettings.backgroundBlurLabel")}
              </Text>
              <Text fontSize="sm" color={accentText} fontWeight="bold">{backgroundBlur}px</Text>
            </HStack>
            <Slider
              value={backgroundBlur}
              min={0}
              max={30}
              step={1}
              onChange={(val) => setBackgroundBlur(val)}
            >
              <SliderTrack bg={useColorModeValue("gray.200", "gray.700")}>
                <SliderFilledTrack bg={getActiveColor()} />
              </SliderTrack>
              <SliderThumb />
            </Slider>
            <Text fontSize="xs" color={subLabelColor}>
              {t("settings.appearanceSettings.backgroundBlurHint")}
            </Text>

            <Divider borderColor={cardBorder} />
            <HStack justify="space-between">
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.appearanceSettings.bgBrightnessLabel")}
              </Text>
              <Text fontSize="sm" color={accentText} fontWeight="bold">{bgBrightness}%</Text>
            </HStack>
            <Slider
              value={bgBrightness}
              min={50}
              max={150}
              step={1}
              onChange={(val) => setBgBrightness(val)}
            >
              <SliderTrack bg={useColorModeValue("gray.200", "gray.700")}>
                <SliderFilledTrack bg={getActiveColor()} />
              </SliderTrack>
              <SliderThumb />
            </Slider>

            <HStack justify="space-between">
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.appearanceSettings.bgSaturationLabel")}
              </Text>
              <Text fontSize="sm" color={accentText} fontWeight="bold">{bgSaturation}%</Text>
            </HStack>
            <Slider
              value={bgSaturation}
              min={0}
              max={200}
              step={1}
              onChange={(val) => setBgSaturation(val)}
            >
              <SliderTrack bg={useColorModeValue("gray.200", "gray.700")}>
                <SliderFilledTrack bg={getActiveColor()} />
              </SliderTrack>
              <SliderThumb />
            </Slider>

            <HStack justify="space-between">
              <Text fontSize="sm" color={labelColor} fontWeight="medium">
                {t("settings.appearanceSettings.bgTopFadeLabel")}
              </Text>
              <Text fontSize="sm" color={accentText} fontWeight="bold">{bgTopFadeStrength}%</Text>
            </HStack>
            <Slider
              value={bgTopFadeStrength}
              min={0}
              max={100}
              step={1}
              onChange={(val) => setBgTopFadeStrength(val)}
            >
              <SliderTrack bg={useColorModeValue("gray.200", "gray.700")}>
                <SliderFilledTrack bg={getActiveColor()} />
              </SliderTrack>
              <SliderThumb />
            </Slider>

            <Divider borderColor={cardBorder} />
            <Text fontSize="sm" color={labelColor} fontWeight="medium">
              {t("settings.appearanceSettings.islandRadiusLabel")}
            </Text>
            <HStack spacing={2} wrap="wrap">
              {([
                { value: "follow", label: t("settings.appearanceSettings.islandRadiusFollow") },
                { value: "compact", label: t("settings.appearanceSettings.islandRadiusCompact") },
                { value: "rounded", label: t("settings.appearanceSettings.islandRadiusRounded") },
                { value: "pill", label: t("settings.appearanceSettings.islandRadiusPill") },
              ] as const).map((opt) => (
                <Button
                  key={opt.value}
                  size="xs"
                  variant={islandRadiusMode === opt.value ? "solid" : "outline"}
                  bg={islandRadiusMode === opt.value ? getActiveColor() : undefined}
                  color={islandRadiusMode === opt.value ? "#ffffff" : labelColor}
                  borderColor={islandRadiusMode === opt.value ? getActiveColor() : borderColorValue}
                  onClick={() => setIslandRadiusMode(opt.value)}
                >
                  {opt.label}
                </Button>
              ))}
            </HStack>
            <Text fontSize="sm" color={labelColor} fontWeight="medium" mt={2}>
              {t("settings.appearanceSettings.islandSurfaceLabel")}
            </Text>
            <HStack spacing={2} wrap="wrap">
              {([
                { value: "glass", label: t("settings.appearanceSettings.islandSurfaceGlass") },
                { value: "solid", label: t("settings.appearanceSettings.islandSurfaceSolid") },
              ] as const).map((opt) => (
                <Button
                  key={opt.value}
                  size="xs"
                  variant={islandSurface === opt.value ? "solid" : "outline"}
                  bg={islandSurface === opt.value ? getActiveColor() : undefined}
                  color={islandSurface === opt.value ? "#ffffff" : labelColor}
                  borderColor={islandSurface === opt.value ? getActiveColor() : borderColorValue}
                  onClick={() => setIslandSurface(opt.value)}
                >
                  {opt.label}
                </Button>
              ))}
            </HStack>
            <HStack justify="space-between" mt={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.hideMusicIslandWhilePlaying")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5} lineHeight="1.7">
                  {t("settings.appearanceSettings.hideMusicIslandWhilePlayingDesc")}
                </Text>
              </Box>
              <ThemeSwitch size="md" isChecked={hideMusicIslandWhilePlaying} onChange={toggleHideMusicIsland} />
            </HStack>
          </VStack>
        </LiquidGlassCard>
      </Box>
    </Box>
  );
}

export default AppearanceSettings;
