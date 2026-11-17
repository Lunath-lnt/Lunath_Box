// 自 DisplayFilterPage.tsx 拆出：当前设置面板（右 1/4：自定义调节滑杆 / 只读参数 / 保存操作）
// JSX 原样搬移，样式与文案不变；GammaSliderItem / SliderInputItem / EditableItem / ReadOnlyItem
// 仍保持在组件函数体内定义（与原文件一致，每次渲染重建，保持原有挂载语义）。
import { Box, Button, Flex, HStack, Input, Slider, SliderFilledTrack, SliderThumb, SliderTrack, Text, VStack } from "@chakra-ui/react";
import { Bookmark, RotateCcw, Save } from "lucide-react";
import { getBorderGlowStyle } from "@/hooks/use-glow-effect";
import { hexToRgba } from "@/lib/color-utils";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FilterPreset, FilterSettings, IccPresetInfo } from "./types";
import { getTemperatureColor, modeParams } from "./constants";
import { useDisplayFilterStyles } from "./styles";

// RGB 通道颜色（原样搬移）
const gammaChannelColors: Record<string, string> = {
  r_gamma: "#FF4444",
  g_gamma: "#44CC44",
  b_gamma: "#4488FF",
};

export function CurrentSettingsPanel({
  settings,
  activePresetId,
  activeIccId,
  iccPresets,
  presets,
  hasChanges,
  isLoading,
  inputVersion,
  editValuesRef,
  setHasChanges,
  setPresetNameInput,
  setShowSavePresetDialog,
  saveAndApply,
  resetCustomValues,
}: {
  settings: FilterSettings;
  activePresetId: string;
  activeIccId: string | null;
  iccPresets: IccPresetInfo[];
  presets: FilterPreset[];
  hasChanges: boolean;
  isLoading: boolean;
  inputVersion: number;
  editValuesRef: React.MutableRefObject<{
    temperature: number;
    brightness: number;
    contrast: number;
    saturation: number;
    r_gamma: number;
    g_gamma: number;
    b_gamma: number;
  }>;
  setHasChanges: (v: boolean) => void;
  setPresetNameInput: (v: string) => void;
  setShowSavePresetDialog: (v: boolean) => void;
  saveAndApply: () => Promise<void> | void;
  resetCustomValues: () => void;
}) {
  const { t } = useTranslation();
  const {
    liquidGlassEnabled,
    effectiveBlur,
    primaryColor,
    contrastText,
    getHoverColor,
    textColor,
    subTextColor,
    sliderBg,
    infoBg,
    inputBg,
    cardBorder,
    miniGlassBg,
    miniGlassBorder,
    miniGlassGlow,
  } = useDisplayFilterStyles();

  const currentModeParams = modeParams[settings.mode] || modeParams[0];

  const GammaSliderItem = ({
    channelKey,
    label,
    value,
    onChange,
    resetKey,
  }: {
    channelKey: string;
    label: string;
    value: number;
    onChange: (val: number) => void;
    resetKey: number;
  }) => {
    const dotColor = gammaChannelColors[channelKey] || "#888888";
    const [localValue, setLocalValue] = useState(value);

    // Sync with external value changes (reset)
    useEffect(() => {
      setLocalValue(value);
    }, [value, resetKey]);

    const handleChange = (v: number) => {
      setLocalValue(v);
      onChange(v);
    };

    return (
      <Box position="relative" borderRadius="lg">
        {liquidGlassEnabled && (
          <Box style={getBorderGlowStyle(miniGlassGlow)} />
        )}
        <VStack
          spacing={1}
          py={2}
          px={3}
          borderRadius="lg"
          overflow="hidden"
          bg={liquidGlassEnabled ? miniGlassBg : infoBg}
          backdropFilter={`blur(${effectiveBlur}px)`}
          sx={{
            transform: "translateZ(0)",
            WebkitTransform: "translateZ(0)",
            WebkitBackfaceVisibility: "hidden",
            backfaceVisibility: "hidden",
            willChange: "backdrop-filter, transform",
          }}
          transition="background 0.45s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.45s cubic-bezier(0.4, 0, 0.2, 1)"
          border={liquidGlassEnabled ? "1px solid" : "none"}
          borderColor={liquidGlassEnabled ? miniGlassBorder : "transparent"}
        >
          <HStack w="full" justify="space-between">
            <HStack spacing={1.5}>
              <Box w={2.5} h={2.5} borderRadius="full" bg={dotColor} />
              <Text color={subTextColor} fontSize="xs" fontWeight="500">
                {label}
              </Text>
            </HStack>
            <Input
              type="number"
              min={0.50}
              max={2.00}
              step={0.01}
              value={localValue.toFixed(2)}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (!isNaN(v)) handleChange(v);
              }}
              size="xs"
              w="3.5rem"
              h="1.375rem"
              textAlign="right"
              fontWeight="600"
              fontSize="xs"
              color={textColor}
              bg={inputBg}
              borderColor={cardBorder}
              borderRadius="md"
              px={1.5}
              _focus={{ borderColor: dotColor, boxShadow: "none" }}
            />
          </HStack>
          <Slider
            aria-label={label}
            min={0.50}
            max={2.00}
            step={0.01}
            value={localValue}
            onChange={handleChange}
            focusThumbOnChange={false}
            size="sm"
          >
            <SliderTrack bg={sliderBg} h="0.1875rem" borderRadius="full">
              <SliderFilledTrack bg={dotColor} />
            </SliderTrack>
            <SliderThumb boxSize="12px" bg={dotColor} />
          </Slider>
        </VStack>
      </Box>
    );
  };

  const SliderInputItem = ({
    label,
    value,
    onChange,
    min,
    max,
    step,
    unit,
    colorValue,
    resetKey,
  }: {
    label: string;
    value: number;
    onChange: (val: number) => void;
    min: number;
    max: number;
    step: number;
    unit: string;
    colorValue?: number;
    resetKey: number;
  }) => {
    const [localValue, setLocalValue] = useState(value);

    useEffect(() => {
      setLocalValue(value);
    }, [value, resetKey]);

    const handleChange = (v: number) => {
      setLocalValue(v);
      onChange(v);
    };

    const dotColor = colorValue !== undefined ? getTemperatureColor(colorValue) : undefined;

    return (
      <Box position="relative" borderRadius="lg">
        {liquidGlassEnabled && (
          <Box style={getBorderGlowStyle(miniGlassGlow)} />
        )}
        <VStack
          spacing={1}
          py={2}
          px={3}
          borderRadius="lg"
          overflow="hidden"
          bg={liquidGlassEnabled ? miniGlassBg : infoBg}
          backdropFilter={`blur(${effectiveBlur}px)`}
          sx={{
            transform: "translateZ(0)",
            WebkitTransform: "translateZ(0)",
            WebkitBackfaceVisibility: "hidden",
            backfaceVisibility: "hidden",
            willChange: "backdrop-filter, transform",
          }}
          transition="background 0.45s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.45s cubic-bezier(0.4, 0, 0.2, 1)"
          border={liquidGlassEnabled ? "1px solid" : "none"}
          borderColor={liquidGlassEnabled ? miniGlassBorder : "transparent"}
        >
          <HStack w="full" justify="space-between">
            <HStack spacing={1.5}>
              <Text color={subTextColor} fontSize="xs" fontWeight="500">
                {label}
              </Text>
              {dotColor && (
                <Box
                  w={2.5} h={2.5}
                  borderRadius="full"
                  bg={dotColor}
                  border="1px solid"
                  borderColor={cardBorder}
                />
              )}
            </HStack>
            <HStack spacing={1}>
              <Input
                type="number"
                min={min}
                max={max}
                step={step}
                value={localValue}
                onChange={(e) => {
                  const v = step < 1 ? parseFloat(e.target.value) : parseInt(e.target.value);
                  if (!isNaN(v)) handleChange(v);
                }}
                size="xs"
                w="3.75rem"
                h="1.375rem"
                textAlign="right"
                fontWeight="600"
                fontSize="xs"
                color={textColor}
                bg={inputBg}
                borderColor={cardBorder}
                borderRadius="md"
                px={1.5}
                _focus={{ borderColor: primaryColor, boxShadow: "none" }}
              />
              <Text color={subTextColor} fontSize="xs" minW="1rem">{unit}</Text>
            </HStack>
          </HStack>
          <Slider
            aria-label={label}
            min={min}
            max={max}
            step={step}
            value={localValue}
            onChange={handleChange}
            focusThumbOnChange={false}
            size="sm"
          >
            <SliderTrack bg={sliderBg} h="0.1875rem" borderRadius="full">
              <SliderFilledTrack bg={primaryColor} />
            </SliderTrack>
            <SliderThumb boxSize="12px" bg={primaryColor} />
          </Slider>
        </VStack>
      </Box>
    );
  };

  const EditableItem = ({
    label,
    value,
    onChange,
    unit,
    colorValue
  }: {
    label: string;
    value: number;
    onChange: (val: string) => void;
    unit: string;
    colorValue?: number;
  }) => (
    <Box position="relative" overflow="hidden" borderRadius="lg">
      {liquidGlassEnabled && (
        <Box style={getBorderGlowStyle(miniGlassGlow)} />
      )}
      <HStack
        justify="space-between"
        py={2}
        px={3}
        borderRadius="lg"
        bg={liquidGlassEnabled ? miniGlassBg : infoBg}
        backdropFilter={`blur(${effectiveBlur}px)`}
        sx={liquidGlassEnabled ? {
          transform: "translateZ(0)",
          WebkitTransform: "translateZ(0)",
          WebkitBackfaceVisibility: "hidden",
          backfaceVisibility: "hidden",
        } : undefined}
        border={liquidGlassEnabled ? "1px solid" : "none"}
        borderColor={liquidGlassEnabled ? miniGlassBorder : "transparent"}
      >
        <HStack spacing={2}>
          <Text color={subTextColor} fontSize="sm">
            {label}
          </Text>
          {colorValue !== undefined && (
            <Box
              w={3}
              h={3}
              borderRadius="full"
              bg={getTemperatureColor(colorValue)}
              border="1px solid"
              borderColor={cardBorder}
            />
          )}
        </HStack>
        <HStack spacing={2}>
          <Input
            key={`${label}-${inputVersion}`}
            defaultValue={value}
            onChange={(e) => onChange(e.target.value)}
            size="xs"
            w="4.375rem"
            h="1.5rem"
            textAlign="right"
            fontWeight="600"
            color={textColor}
            bg={inputBg}
            borderColor={cardBorder}
            borderRadius="md"
            px={2}
            _focus={{ borderColor: primaryColor, boxShadow: "none" }}
          />
          <Text color={subTextColor} fontSize="sm" minW="1.25rem">
            {unit}
          </Text>
        </HStack>
      </HStack>
    </Box>
  );

  const ReadOnlyItem = ({ label, value, unit = "", colorValue }: {
    label: string;
    value: string | number;
    unit?: string;
    colorValue?: number;
  }) => (
    <Box position="relative" overflow="hidden" borderRadius="lg">
      {liquidGlassEnabled && (
        <Box style={getBorderGlowStyle(miniGlassGlow)} />
      )}
      <HStack
        justify="space-between"
        py={2}
        px={3}
        borderRadius="lg"
        bg={liquidGlassEnabled ? miniGlassBg : infoBg}
        backdropFilter={`blur(${effectiveBlur}px)`}
        sx={liquidGlassEnabled ? {
          transform: "translateZ(0)",
          WebkitTransform: "translateZ(0)",
          WebkitBackfaceVisibility: "hidden",
          backfaceVisibility: "hidden",
        } : undefined}
        border={liquidGlassEnabled ? "1px solid" : "none"}
        borderColor={liquidGlassEnabled ? miniGlassBorder : "transparent"}
      >
        <Text color={subTextColor} fontSize="sm">
          {label}
        </Text>
        <HStack>
          {colorValue !== undefined && (
            <Box
              w={3}
              h={3}
              borderRadius="full"
              bg={getTemperatureColor(colorValue)}
              border="1px solid"
              borderColor={cardBorder}
            />
          )}
          <Text color={textColor} fontSize="sm" fontWeight="600">
            {value}{unit}
          </Text>
        </HStack>
      </HStack>
    </Box>
  );

  return (
        <VStack
          w={{ base: "full", lg: "25%" }}
          align="stretch"
          spacing={2}
          bg={sliderBg}
          borderRadius="xl"
          border="1px solid"
          borderColor={cardBorder}
          p={3}
        >
          <HStack justify="space-between">
            <HStack spacing={1}>
              <Text color={textColor} fontSize="sm" fontWeight="600">
                {t("displayFilter.currentSettings")}
              </Text>

              {activeIccId && (
                <Text fontSize="0.5625rem" fontWeight="700" color={primaryColor} bg={`${primaryColor}20`} px={1} py={0.5} borderRadius="full">
                  ICC
                </Text>
              )}
              {settings.stacked && !activeIccId && (
                <Text fontSize="0.5625rem" fontWeight="700" color={primaryColor} bg={hexToRgba(primaryColor, 0.2)} px={1} py={0.5} borderRadius="full">
                  {t("displayFilter.stackedMode")}
                </Text>
              )}
            </HStack>
            {activePresetId === "custom" && (
              <VStack spacing={1} align="stretch">
                <Button
                  size="xs"
                  leftIcon={<Save size={12} />}
                  bg={primaryColor}
                  color={contrastText}
                  onClick={saveAndApply}
                  isLoading={isLoading}
                  isDisabled={!hasChanges}
                  _hover={{ bg: getHoverColor() }}
                  fontSize="xs"
                  w="full"
                >
                  {t("displayFilter.saveAndApply")}
                </Button>
                <Button
                  size="xs"
                  leftIcon={<Bookmark size={12} />}
                  variant="outline"
                  borderColor={primaryColor}
                  color={primaryColor}
                  onClick={() => {
                    setPresetNameInput("");
                    setShowSavePresetDialog(true);
                  }}
                  isDisabled={isLoading}
                  _hover={{ bg: `${primaryColor}15` }}
                  fontSize="xs"
                  w="full"
                >
                  {t("displayFilter.saveAsPreset")}
                </Button>
                <Button
                  size="xs"
                  leftIcon={<RotateCcw size={12} />}
                  variant="ghost"
                  color={subTextColor}
                  onClick={resetCustomValues}
                  isDisabled={isLoading}
                  _hover={{ color: textColor, bg: sliderBg }}
                  fontSize="xs"
                  w="full"
                >
                  {t("displayFilter.resetDefault")}
                </Button>
              </VStack>
            )}
          </HStack>

          {activeIccId && (
            <Box p={2} borderRadius="md" bg={hexToRgba(primaryColor, 0.08)}>
              <Text color={textColor} fontSize="xs">
                {iccPresets.find(p => p.id === activeIccId)?.description || t("displayFilter.iccApplied")}
              </Text>
            </Box>
          )}

          {settings.stacked && !activeIccId && (
            <Box p={2} borderRadius="md" bg={hexToRgba(primaryColor, 0.08)}>
              <Text color={textColor} fontSize="xs">
                {t("displayFilter.stackedCount")}: {settings.stack_preset_ids.length}
              </Text>
            </Box>
          )}

          <VStack spacing={1} align="stretch" flex={1} justify="center">
              {activePresetId === "custom" ? (
                <>
                  <SliderInputItem
                    label={t("displayFilter.colorTemperature")}
                    value={editValuesRef.current.temperature}
                    onChange={(v) => {
                      editValuesRef.current.temperature = v;
                      setHasChanges(true);
                    }}
                    min={1000} max={10000} step={100}
                    unit="K"
                    colorValue={editValuesRef.current.temperature}
                    resetKey={inputVersion}
                  />
                  <SliderInputItem
                    label={t("displayFilter.brightness")}
                    value={editValuesRef.current.brightness}
                    onChange={(v) => {
                      editValuesRef.current.brightness = v;
                      setHasChanges(true);
                    }}
                    min={50} max={150} step={1}
                    unit="%"
                    resetKey={inputVersion}
                  />
                  <SliderInputItem
                    label={t("displayFilter.contrast")}
                    value={editValuesRef.current.contrast}
                    onChange={(v) => {
                      editValuesRef.current.contrast = v;
                      setHasChanges(true);
                    }}
                    min={50} max={150} step={1}
                    unit="%"
                    resetKey={inputVersion}
                  />
                  <SliderInputItem
                    label={t("displayFilter.saturation")}
                    value={editValuesRef.current.saturation}
                    onChange={(v) => {
                      editValuesRef.current.saturation = v;
                      setHasChanges(true);
                    }}
                    min={50} max={150} step={1}
                    unit="%"
                    resetKey={inputVersion}
                  />
                  {/* RGB Gamma Section */}
                  <Box pt={2} mt={1} borderTop="1px solid" borderColor={cardBorder}>
                    <Text color={subTextColor} fontSize="0.625rem" fontWeight="600" mb={2}>
                      {t("displayFilter.rgbGamma")}
                    </Text>
                    <VStack spacing={1.5} align="stretch">
                      <GammaSliderItem
                        channelKey="r_gamma"
                        label={t("displayFilter.rGamma")}
                        value={editValuesRef.current.r_gamma}
                        resetKey={inputVersion}
                        onChange={(v) => {
                          editValuesRef.current.r_gamma = v;
                          setHasChanges(true);
                        }}
                      />
                      <GammaSliderItem
                        channelKey="g_gamma"
                        label={t("displayFilter.gGamma")}
                        value={editValuesRef.current.g_gamma}
                        resetKey={inputVersion}
                        onChange={(v) => {
                          editValuesRef.current.g_gamma = v;
                          setHasChanges(true);
                        }}
                      />
                      <GammaSliderItem
                        channelKey="b_gamma"
                        label={t("displayFilter.bGamma")}
                        value={editValuesRef.current.b_gamma}
                        resetKey={inputVersion}
                        onChange={(v) => {
                          editValuesRef.current.b_gamma = v;
                          setHasChanges(true);
                        }}
                      />
                    </VStack>
                  </Box>
                </>
              ) : settings.stacked ? (
                <VStack spacing={2} align="stretch" justify="center" py={2}>
                  <Box p={3} borderRadius="md" bg={hexToRgba(primaryColor, 0.08)}>
                    <Text color={textColor} fontSize="sm" fontWeight="600">
                      {t("displayFilter.stackedMode")}
                    </Text>
                    <Flex justify="space-between" mt={1}>
                      <Text color={subTextColor} fontSize="xs">{t("displayFilter.stackedCount")}</Text>
                      <Text color={primaryColor} fontSize="xs" fontWeight="700">{settings.stack_preset_ids.length}</Text>
                    </Flex>
                  </Box>
                </VStack>
              ) : (
                <>
                  <ReadOnlyItem
                    label={t("displayFilter.colorTemperature")}
                    value={settings.temperature}
                    unit="K"
                    colorValue={settings.temperature}
                  />
                  <ReadOnlyItem
                    label={t("displayFilter.brightness")}
                    value={settings.brightness}
                    unit="%"
                  />
                  <ReadOnlyItem
                    label={t("displayFilter.contrast")}
                    value={settings.contrast}
                    unit="%"
                  />
                  <ReadOnlyItem
                    label={t("displayFilter.saturation")}
                    value={settings.saturation}
                    unit="%"
                  />
                  {/* 模式参数 */}
                  <Box mt={2} pt={2} borderTop="1px solid" borderColor={cardBorder}>
                    <Text color={subTextColor} fontSize="0.625rem" fontWeight="600" mb={1}>
                      {presets.find(p => p.id === activePresetId)?.name || "Mode"}
                    </Text>
                    <Box fontSize="0.6875rem" color={subTextColor} lineHeight="1.6">
                      {activeIccId ? (
                        // ICC 预设：显示从真实 ramp 反推的 gamma / S-Curve / RGB Boost
                        <>
                          <Flex justify="space-between"><Text>Gamma</Text><Text color={textColor}>{settings.r_gamma.toFixed(2)}</Text></Flex>
                          <Flex justify="space-between"><Text>S-Curve</Text><Text color={textColor}>{settings.s_curve.toFixed(2)}</Text></Flex>
                          <Flex justify="space-between"><Text>R Boost</Text><Text color={textColor}>{(settings.r_boost * 100).toFixed(0)}%</Text></Flex>
                          <Flex justify="space-between"><Text>G Boost</Text><Text color={textColor}>{(settings.g_boost * 100).toFixed(0)}%</Text></Flex>
                          <Flex justify="space-between"><Text>B Boost</Text><Text color={textColor}>{(settings.b_boost * 100).toFixed(0)}%</Text></Flex>
                        </>
                      ) : (
                        <>
                          <Flex justify="space-between"><Text>Gamma</Text><Text color={textColor}>{currentModeParams.gamma.toFixed(2)}</Text></Flex>
                          <Flex justify="space-between"><Text>S-Curve</Text><Text color={textColor}>{currentModeParams.sCurve.toFixed(2)}</Text></Flex>
                          <Flex justify="space-between"><Text>R Boost</Text><Text color={textColor}>{(currentModeParams.rBoost * 100).toFixed(0)}%</Text></Flex>
                          <Flex justify="space-between"><Text>G Boost</Text><Text color={textColor}>{(currentModeParams.gBoost * 100).toFixed(0)}%</Text></Flex>
                          <Flex justify="space-between"><Text>B Boost</Text><Text color={textColor}>{(currentModeParams.bBoost * 100).toFixed(0)}%</Text></Flex>
                        </>
                      )}
                    </Box>
                  </Box>
                </>
              )}
            </VStack>
        </VStack>
  );
}
