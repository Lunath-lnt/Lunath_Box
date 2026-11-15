// 自 SettingsPage.tsx 拆出：外观设置分组（含主题色设置子组件）
import { Box, Flex, HStack, Text, Badge, VStack, Divider, useColorModeValue, Button, Slider, SliderTrack, SliderFilledTrack, SliderThumb, Tooltip, SimpleGrid } from "@chakra-ui/react";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { LuCheck, LuUpload, LuX, LuPalette } from "react-icons/lu";
import { useState, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useBackground } from "@/contexts/background-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useThemeMode } from "@/contexts/theme-mode-context";
import { useUiStyle } from "@/contexts/ui-style-context";
import { useFont } from "@/contexts/font-context";
import { PRESET_COLORS } from "@/lib/color-utils";
import { CustomColorPicker } from "@/components/special/custom-color-picker";
import { MOTION_KEY, MOTION_LEVELS, SHADOW_KEY, SHADOW_LEVELS, FONT_SIZE_KEY, FONT_SIZE_LEVELS, FONT_WEIGHT_KEY, FONT_WEIGHT_LEVELS, GRID_COLUMNS_KEY, GRID_COLUMNS, applyMotionLevel, applyShadowLevel, applyFontSizeLevel, applyFontWeightLevel, applyGridColumns, defaultMotionLevel, pickSaved, readMotionLevel, readShadowLevel, readFontSizeLevel, readFontWeightLevel, readGridColumns, type MotionLevel, type ShadowLevel, type FontSizeLevel, type FontWeightLevel, type GridColumns } from "@/lib/appearance-quality";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { LiquidGlassButton } from "@/components/special/liquid-glass-button";
import { ThemeSwitch } from "@/components/special/theme-switch";
import { CustomSelect } from "@/components/special/custom-select";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { store } from "@/lib/store";

function ThemeColorSettings() {
  const { t } = useTranslation();
  const {
    config,
    setPrimaryColor,
    resetToDefault,
  } = useThemeColor();
  
  const labelColor = useColorModeValue("gray.700", "#ffffff");
  const subLabelColor = useColorModeValue("gray.500", "#ffffff");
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
                    w="32px"
                    h="32px"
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
  const { t } = useTranslation();
  const { getActiveColor } = useThemeColor();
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
    liquidGlassEnabled,
    setLiquidGlassEnabled,
    liquidGlassBlur,
    setLiquidGlassBlur,
    liquidGlassMode,
    setLiquidGlassMode,
    islandLiquidGlassEnabled,
    setIslandLiquidGlassEnabled,
    backgroundBlur,
    setBackgroundBlur,
    activePresetIndex,
    presetBackgrounds,
    setActivePresetIndex,
    carouselEnabled,
    setCarouselEnabled,
    jellyBounceEnabled,
    setJellyBounceEnabled,
    mrColorMode,
    mrCustomColor,
    setMrColorMode,
    setMrCustomColor,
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
      applyMotionLevel(m);
      applyShadowLevel(s);
      applyFontSizeLevel(fs);
      applyFontWeightLevel(fw);
      applyGridColumns(gc);
    })();
  }, []);
  const changeMotionLevel = (next: string) => {
    if (!MOTION_LEVELS.includes(next as MotionLevel)) return;
    const v = next as MotionLevel;
    setMotionLevel(v);
    applyMotionLevel(v);
    localStorage.setItem(MOTION_KEY, v);
    store.set(MOTION_KEY, v).then(() => store.save());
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
  const motionOptions = useMemo(
    () => [
      { value: "off", label: t("settings.appearanceSettings.motionOff") },
      { value: "standard", label: t("settings.appearanceSettings.motionStandard") },
      { value: "rich", label: t("settings.appearanceSettings.motionRich") },
      { value: "max", label: t("settings.appearanceSettings.motionMax") },
    ],
    [t]
  );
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
  const titleColor = useColorModeValue("gray.800", "#ffffff");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const labelColor = useColorModeValue("gray.700", "#ffffff");
  const subLabelColor = useColorModeValue("gray.500", "#ffffff");
  const emptySlotBg = useColorModeValue("gray.100", "#1a1a1a");
  const emptySlotBorder = useColorModeValue("gray.200", "#333333");
  const activeSlotBorder = useColorModeValue("blue.400", "blue.300");
  const modeButtonActiveBg = useColorModeValue("blue.500", "blue.400");
  const modeButtonActiveColor = useColorModeValue("gray.800", "white");
  const modeButtonInactiveBg = useColorModeValue("gray.100", "#1a1a1a");
  const modeButtonInactiveBorder = useColorModeValue("gray.200", "#333333");
  const glassSectionBorder = useColorModeValue("rgba(0,0,0,0.08)", "rgba(255,255,255,0.08)");
  const toast = useDynamicIsland("settings");

  const themeOptions = [
    { value: "system", label: "跟随系统" },
    { value: "light", label: "浅色" },
    { value: "dark", label: "深色" },
  ];

  const { themeMode, setThemeMode } = useThemeMode();
  const { style: uiStyle, setStyle: setUiStyle, styles: uiStyles } = useUiStyle();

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
            title: t("settings.appearanceSettings.maxImagesReached") || "最多只能添加3张背景图片",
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
    if (customBgImages.length >= 3) {
      toast({
        title: t("settings.appearanceSettings.maxImagesReached") || "最多只能添加3张背景图片",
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
      <Text fontSize="lg" fontWeight="bold" mb={6} color={titleColor}>
        {t("settings.appearanceSettings.title")}
      </Text>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={subLabelColor}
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
              width="140px"
            />
          </HStack>
        </LiquidGlassCard>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={subLabelColor}
          mb={3}
          textTransform="uppercase"
          letterSpacing="0.05em"
        >
          {t("settings.appearanceSettings.uiStyle")}
        </Text>
        <SimpleGrid columns={{ base: 1, md: 2, xl: 3 }} spacing={3}>
          {uiStyles.map((meta) => {
            const isActive = meta.id === uiStyle;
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
                    title: `${t("settings.appearanceSettings.uiStyleChanged")}：${meta.name}`,
                    status: "success",
                    duration: 1500,
                    isClosable: true,
                  });
                }}
              >
                <HStack spacing={1.5} mb={2}>
                  {meta.swatch.map((c) => (
                    <Box key={c} boxSize="14px" borderRadius="4px" bg={c} border="1px solid" borderColor={cardBorder} />
                  ))}
                  {isActive && (
                    <Text fontSize="11px" color={getActiveColor()} fontWeight="semibold" ml="auto">
                      {t("settings.appearanceSettings.uiStyleCurrent")}
                    </Text>
                  )}
                </HStack>
                <Text fontSize="sm" fontWeight="medium" color={labelColor}>
                  {meta.name}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5} lineHeight="1.5">
                  {meta.desc}
                </Text>
              </LiquidGlassCard>
            );
          })}
        </SimpleGrid>
        <Text fontSize="xs" color={subLabelColor} mt={2}>
          {t("settings.appearanceSettings.uiStyleHint")}
        </Text>
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={subLabelColor}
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
              <CustomSelect value={motionLevel} onChange={changeMotionLevel} options={motionOptions} width="140px" />
            </HStack>
            <Divider />
            <HStack justify="space-between" py={2}>
              <Box flex={1}>
                <Text fontSize="sm" color={labelColor} fontWeight="medium">
                  {t("settings.appearanceSettings.shadowLabel")}
                </Text>
                <Text fontSize="xs" color={subLabelColor} mt={0.5}>
                  {t("settings.appearanceSettings.shadowDesc")}
                </Text>
              </Box>
              <CustomSelect value={shadowLevel} onChange={changeShadowLevel} options={shadowOptions} width="140px" />
            </HStack>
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
              <CustomSelect value={fontSizeLevel} onChange={changeFontSizeLevel} options={fontSizeOptions} width="140px" />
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
              <CustomSelect value={fontWeightLevel} onChange={changeFontWeightLevel} options={fontWeightOptions} width="140px" />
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
              <CustomSelect value={gridColumnsSetting} onChange={changeGridColumns} options={gridColumnsOptions} width="140px" />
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
          color={subLabelColor}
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
                width="180px"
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
                          w="24px"
                          h="24px"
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
          color={subLabelColor}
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
            />
          </HStack>
          {liquidGlassEnabled && (
            <Box mt={4} pt={3} borderTop="1px solid" borderColor={useColorModeValue("rgba(0,0,0,0.08)", "rgba(255,255,255,0.08)")}>
              <HStack justify="space-between" mb={2}>
                <Text fontSize="sm" color={labelColor}>
                  {t("settings.appearanceSettings.liquidGlassModeLabel")}
                </Text>
                <CustomSelect
                  value={liquidGlassMode}
                  onChange={(val) => setLiquidGlassMode(val as "normal" | "real")}
                  width="160px"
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
            <Box mt={4} pt={3} borderTop="1px solid" borderColor={useColorModeValue("rgba(0,0,0,0.08)", "rgba(255,255,255,0.08)")}>
              <HStack justify="space-between" mb={2}>
                <Text fontSize="sm" color={labelColor}>
                  {t("settings.appearanceSettings.liquidGlassBlurLabel")}
                </Text>
                <Text fontSize="sm" color={getActiveColor()} fontWeight="bold">{liquidGlassBlur}</Text>
              </HStack>
              <Slider
                value={liquidGlassBlur}
                min={1}
                max={100}
                step={1}
                onChange={(val) => setLiquidGlassBlur(val)}
              >
                <SliderTrack bg={useColorModeValue("gray.200", "gray.700")}>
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
      </Box>

      <Box mb={6}>
        <Text
          fontSize="xs"
          fontWeight="semibold"
          color={subLabelColor}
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
          color={subLabelColor}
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
                    <HStack spacing={2} justify="flex-end">
                      {presetBackgrounds.map((preset, index) => (
                        <Box
                          key={preset.id}
                          position="relative"
                          w="160px"
                          h="90px"
                          borderRadius="lg"
                          overflow="hidden"
                          border="2px solid"
                          borderColor={index === activePresetIndex ? activeSlotBorder : emptySlotBorder}
                          cursor="pointer"
                          onClick={() => setActivePresetIndex(index)}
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
                    {[0, 1, 2].map((index) => (
                      <Box
                        key={index}
                        position="relative"
                        w="160px"
                        h="90px"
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
                            _hover={{ bg: useColorModeValue("gray.200", "#222222") }}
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
                      w="160px"
                      h="90px"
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
                          _hover={{ bg: useColorModeValue("gray.200", "#222222") }}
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
                          w="160px"
                          h="90px"
                          borderRadius="lg"
                          overflow="hidden"
                          flexShrink={0}
                          position="relative"
                        >
                          <img
                            loading="lazy"
                            src="/logo/MR.webp"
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
              <Text fontSize="sm" color={getActiveColor()} fontWeight="bold">{backgroundBlur}px</Text>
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
          </VStack>
        </LiquidGlassCard>
      </Box>
    </Box>
  );
}

export default AppearanceSettings;
