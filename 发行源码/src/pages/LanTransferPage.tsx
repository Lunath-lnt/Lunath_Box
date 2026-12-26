import { useNavigate } from "react-router-dom";
import { Box, Button, Heading, Text, VStack } from "@chakra-ui/react";
import { ArrowLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LanTransferPanel } from "@/components/lan-transfer-panel";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";

/** 局域网高速传输（内置工具独立页面）。 */
export default function LanTransferPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const adaptiveTitle = useAdaptiveTextColor();

  return (
    <Box pt={6} pb={10} w="full" maxW="1120px" mx="auto" minW={0}>
      <VStack align="stretch" spacing={5}>
        <VStack align="start" spacing={2}>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={<ArrowLeft size={15} />}
            onClick={() => navigate("/builtin-tools")}
            alignSelf="flex-start"
          >
            {t("builtinTools.title")}
          </Button>
          <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
            {t("lanTransfer.modalTitle")}
          </Heading>
          <Text fontSize="sm" color={adaptiveTitle.text} opacity={0.75} overflowWrap="anywhere">
            {t("lanTransfer.toolDesc")}
          </Text>
        </VStack>
        <LanTransferPanel />
      </VStack>
    </Box>
  );
}
