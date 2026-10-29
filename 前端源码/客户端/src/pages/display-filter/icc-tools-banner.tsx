// 自 DisplayFilterPage.tsx 拆出：滤镜工具包(icc-tools)缺失时的下载引导横幅
// JSX 原样搬移，样式与文案不变；仅将原闭包变量改为 props/hooks 注入。
import { Box, Button, Flex, HStack, Progress, Text, VStack } from "@chakra-ui/react";
import { Download } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { hexToRgba } from "@/lib/color-utils";
import { useTranslation } from "react-i18next";
import { useDisplayFilterStyles } from "./styles";

export function IccToolsBanner({
  iccToolsBusy,
  iccToolsProgress,
  downloadIccTools,
}: {
  iccToolsBusy: boolean;
  iccToolsProgress: { phase: string; progress: number; detail: string } | null;
  downloadIccTools: () => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const { primaryColor, headingColor, subTextColor, contrastText, getHoverColor } = useDisplayFilterStyles();

  return (
        <LiquidGlassCard px={5} py={4} w="full">
          <HStack spacing={4} align="center" w="full" flexWrap="wrap">
            <Flex
              flexShrink={0}
              w="40px"
              h="40px"
              borderRadius="lg"
              align="center"
              justify="center"
              bg={hexToRgba(primaryColor, 0.14)}
            >
              <Download size={20} color={primaryColor} />
            </Flex>
            <VStack align="stretch" spacing={1} flex={1} minW={0}>
              <Text fontSize="md" fontWeight="700" color={headingColor}>
                {t("displayFilter.iccToolsTitle")}
              </Text>
              <Text fontSize="sm" color={subTextColor}>
                {t("displayFilter.iccToolsDesc")}
              </Text>
              {iccToolsBusy && iccToolsProgress && (
                <Box pt={1}>
                  <HStack justify="space-between" mb={1}>
                    <Text color={subTextColor} fontSize="xs" noOfLines={1}>
                      {iccToolsProgress.detail}
                    </Text>
                    <Text color={primaryColor} fontSize="xs" fontWeight="600" flexShrink={0}>
                      {iccToolsProgress.progress}%
                    </Text>
                  </HStack>
                  <Progress
                    value={iccToolsProgress.progress}
                    h="5px"
                    borderRadius="sm"
                    bg={hexToRgba(primaryColor, 0.14)}
                    sx={{ "& > div": { background: primaryColor } }}
                  />
                </Box>
              )}
            </VStack>
            <Button
                    flexShrink={0}
                    size="sm"
                    leftIcon={<Download size={14} />}
                    onClick={() => void downloadIccTools()}
                    isLoading={iccToolsBusy}
                    loadingText={t("displayFilter.iccToolsDownloading")}
                    isDisabled={iccToolsBusy}
                    bg={primaryColor}
                    color={contrastText}
                    _hover={{ bg: getHoverColor() }}
                  >
                    {t("displayFilter.iccToolsDownloadBtn")}
                  </Button>
          </HStack>
        </LiquidGlassCard>
  );
}
