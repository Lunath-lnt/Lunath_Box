import { useEffect, useState } from "react";
import {
  Box,
  Button,
  Flex,
  Heading,
  HStack,
  Switch,
  Text,
  useColorModeValue,
  VStack,
} from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import {
  EYE_REST_BREAKS,
  EYE_REST_INTERVALS,
  getEyeRestCache,
  isQuietNow,
  loadEyeRest,
  saveEyeRest,
  subscribeEyeRest,
  type EyeRestConfig,
} from "@/lib/eye-rest";

/** 护眼休息提醒的设置页；计时与遮罩在全局组件 eye-rest-overlay 里，这里只管开关与参数。 */
export default function EyeRestPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { config } = useThemeColor();
  const adaptiveTitle = useAdaptiveTextColor();
  const cardBg = useColorModeValue("whiteAlpha.800", "blackAlpha.400");
  const subColor = useColorModeValue("gray.500", "gray.400");
  const dividerColor = useColorModeValue("gray.200", "#333333");

  const [cfg, setCfg] = useState<EyeRestConfig>(() => getEyeRestCache());
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void loadEyeRest().then(() => setLoaded(true));
    return subscribeEyeRest(setCfg);
  }, []);

  const quiet = isQuietNow(cfg);
  const nextAt =
    cfg.enabled && cfg.nextBreakAt > 0
      ? new Date(cfg.nextBreakAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : null;

  return (
    <Box pt={8} pb={10}>
      <Flex mb={6} align="center" gap={3}>
        <Button size="sm" variant="ghost" leftIcon={<ArrowLeft size={16} />} onClick={() => navigate(-1)}>
          {t("common.back")}
        </Button>
        <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
          {t("eyeRest.title")}
        </Heading>
      </Flex>

      <VStack spacing={5} align="stretch" maxW="720px">
        <Box bg={cardBg} borderRadius="12px" p={5}>
          <Flex justify="space-between" align="center">
            <Box>
              <Text fontSize="md" fontWeight="bold" color={adaptiveTitle.text}>{t("eyeRest.enable")}</Text>
              <Text fontSize="sm" color={subColor}>{t("eyeRest.desc")}</Text>
            </Box>
            <Switch
              colorScheme="teal"
              size="lg"
              isChecked={loaded && cfg.enabled}
              onChange={(e) => void saveEyeRest({ enabled: e.target.checked })}
            />
          </Flex>
        </Box>

        <Box bg={cardBg} borderRadius="12px" p={5}>
          <Text fontSize="md" fontWeight="bold" color={adaptiveTitle.text} mb={4}>{t("eyeRest.interval")}</Text>
          <HStack spacing={3} flexWrap="wrap">
            {EYE_REST_INTERVALS.map((m) => (
              <Button
                key={m}
                size="sm"
                variant={cfg.intervalMin === m ? "solid" : "outline"}
                colorScheme="teal"
                onClick={() => void saveEyeRest({ intervalMin: m })}
                borderColor={cfg.intervalMin === m ? undefined : config.primaryColor}
              >
                {t("eyeRest.minutes", { min: m })}
              </Button>
            ))}
          </HStack>
          <Text fontSize="md" fontWeight="bold" color={adaptiveTitle.text} mb={4} mt={6}>
            {t("eyeRest.breakDuration")}
          </Text>
          <HStack spacing={3}>
            {EYE_REST_BREAKS.map((s) => (
              <Button
                key={s}
                size="sm"
                variant={cfg.breakSec === s ? "solid" : "outline"}
                colorScheme="teal"
                onClick={() => void saveEyeRest({ breakSec: s })}
                borderColor={cfg.breakSec === s ? undefined : config.primaryColor}
              >
                {t("eyeRest.seconds", { sec: s })}
              </Button>
            ))}
          </HStack>
        </Box>

        <Box bg={cardBg} borderRadius="12px" p={5}>
          <VStack spacing={3} align="stretch">
            <Flex justify="space-between" align="center">
              <Text fontSize="sm" color={subColor}>
                {quiet ? t("eyeRest.quietStatus") : nextAt ? t("eyeRest.nextAt", { time: nextAt }) : t("eyeRest.offStatus")}
              </Text>
              {quiet && (
                <Button size="xs" variant="ghost" onClick={() => void saveEyeRest({ quietUntil: 0 })}>
                  {t("eyeRest.clearQuiet")}
                </Button>
              )}
            </Flex>
            <Box borderTop="1px solid" borderColor={dividerColor} />
            <HStack>
              <Button
                size="sm"
                colorScheme="teal"
                isDisabled={!loaded}
                onClick={() => window.dispatchEvent(new Event("lunathbox-eye-rest-test"))}
              >
                {t("eyeRest.tryNow")}
              </Button>
              <Text fontSize="xs" color={subColor}>{t("eyeRest.tryNowHint")}</Text>
            </HStack>
          </VStack>
        </Box>
      </VStack>
    </Box>
  );
}
