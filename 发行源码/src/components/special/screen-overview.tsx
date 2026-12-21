import {
  Box,
  Button,
  HStack,
  IconButton,
  SimpleGrid,
  Spinner,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Monitor, RefreshCw } from "lucide-react";
import { useThemeColor } from "@/contexts/theme-color-context";
import {
  resolveGamutState,
  resolveHdrState,
  type ScreenModeSummary,
} from "@/lib/display-overview";

function InfoRow({ label, value }: { label: string; value: ReactNode }) {
  const labelColor = useColorModeValue("gray.500", "#9ca3af");
  const valueColor = useColorModeValue("gray.800", "#ffffff");
  return (
    <Box minW={0}>
      <Text fontSize="xs" color={labelColor} mb={0.5}>
        {label}
      </Text>
      <Text fontSize="sm" fontWeight="600" color={valueColor} wordBreak="break-word">
        {value}
      </Text>
    </Box>
  );
}

export function ScreenOverview() {
  const { t } = useTranslation();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();
  const [modes, setModes] = useState<ScreenModeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const cardBg = useColorModeValue("rgba(0,0,0,0.025)", "rgba(255,255,255,0.045)");
  const cardBorder = useColorModeValue("gray.200", "#2b2b2b");
  const titleColor = useColorModeValue("gray.800", "#ffffff");
  const subColor = useColorModeValue("gray.500", "#9ca3af");

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const list = await invoke<ScreenModeSummary[]>("get_screen_modes");
      setModes(Array.isArray(list) ? list : []);
    } catch {
      setModes([]);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const unknown = String(t("screenTest.overview.unknown"));

  return (
    <VStack align="stretch" spacing={4}>
      <HStack justify="space-between" align="center" gap={3} flexWrap="wrap">
        <HStack spacing={2}>
          <Monitor size={18} color={activeColor} />
          <Text fontSize="md" fontWeight="bold" color={titleColor}>
            {t("screenTest.overview.title")}
          </Text>
        </HStack>
        <Button
          size="sm"
          variant="outline"
          leftIcon={<RefreshCw size={14} />}
          onClick={() => void load()}
          isLoading={loading}
          loadingText={String(t("screenTest.overview.loading"))}
          borderColor={cardBorder}
        >
          {t("screenTest.overview.refresh")}
        </Button>
      </HStack>

      {loading ? (
        <VStack py={10} spacing={3} color={subColor} role="status" aria-live="polite">
          <Spinner size="sm" color={activeColor} />
          <Text fontSize="sm">{t("screenTest.overview.loading")}</Text>
        </VStack>
      ) : failed ? (
        <VStack py={10} spacing={2} role="alert">
          <Text fontSize="sm" color={subColor}>
            {t("screenTest.overview.failed")}
          </Text>
          <Button
            size="xs"
            variant="ghost"
            color={activeColor}
            onClick={() => void load()}
            leftIcon={<RefreshCw size={12} />}
          >
            {t("screenTest.overview.refresh")}
          </Button>
        </VStack>
      ) : modes.length === 0 ? (
        <Text fontSize="sm" color={subColor} py={10} textAlign="center">
          {t("screenTest.overview.empty")}
        </Text>
      ) : (
        <SimpleGrid columns={{ base: 1, xl: 2 }} spacing={4}>
          {modes.map((mode, index) => {
            const hdrState = resolveHdrState(mode);
            const gamutState = resolveGamutState(mode);
            const resolution =
              mode.width > 0 && mode.height > 0 ? `${mode.width} × ${mode.height}` : unknown;
            const refresh = mode.refresh_rate > 0 ? `${mode.refresh_rate} Hz` : unknown;
            const colorDepth = mode.color_depth
              ? `${mode.color_depth} bit ${t("screenTest.overview.perChannel")}`
              : mode.bits_per_pixel
                ? `${mode.bits_per_pixel} bit`
                : unknown;
            const bufferDepth =
              mode.bits_per_pixel && mode.bits_per_pixel > 0
                ? `${mode.bits_per_pixel} bit`
                : unknown;

            return (
              <Box
                key={`${mode.device_name}-${index}`}
                p={4}
                borderRadius="lg"
                border="1px solid"
                borderColor={cardBorder}
                bg={cardBg}
              >
                <HStack justify="space-between" align="start" spacing={3} mb={4}>
                  <Box minW={0}>
                    <Text fontSize="md" fontWeight="bold" color={titleColor} wordBreak="break-word">
                      {mode.model || mode.device_name || `${t("screenTest.overview.monitor")} ${index + 1}`}
                    </Text>
                    <Text fontSize="xs" color={subColor} wordBreak="break-all">
                      {mode.device_name}
                    </Text>
                  </Box>
                  {mode.is_primary && (
                    <Text
                      px={2}
                      py="2px"
                      borderRadius="full"
                      fontSize="10px"
                      fontWeight="700"
                      color="#ffffff"
                      bg={activeColor}
                      flexShrink={0}
                    >
                      {t("screenTest.overview.primary")}
                    </Text>
                  )}
                </HStack>
                <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={3}>
                  <InfoRow label={t("screenTest.overview.resolution")} value={resolution} />
                  <InfoRow label={t("screenTest.overview.refreshRate")} value={refresh} />
                  <InfoRow
                    label={t("screenTest.overview.signal")}
                    value={mode.output_technology || unknown}
                  />
                  <InfoRow
                    label={t("screenTest.overview.encoding")}
                    value={mode.color_encoding || unknown}
                  />
                  <InfoRow label={t("screenTest.overview.colorDepth")} value={colorDepth} />
                  <InfoRow label={t("screenTest.overview.bufferDepth")} value={bufferDepth} />
                  <InfoRow
                    label={t("screenTest.overview.hdr")}
                    value={t(`screenTest.overview.hdrStates.${hdrState}`)}
                  />
                  <InfoRow
                    label={t("screenTest.overview.gamut")}
                    value={t(`screenTest.overview.gamutStates.${gamutState}`)}
                  />
                  <InfoRow
                    label={t("screenTest.overview.position")}
                    value={`${mode.x}, ${mode.y}`}
                  />
                </SimpleGrid>
              </Box>
            );
          })}
        </SimpleGrid>
      )}

      <Text fontSize="xs" color={subColor} lineHeight="1.6">
        {t("screenTest.overview.sourceNote")}
      </Text>
    </VStack>
  );
}
