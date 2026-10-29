// 自 SettingsPage.tsx 拆出：赞助设置分组
import { Box, Flex, HStack, Text, VStack, useColorModeValue } from "@chakra-ui/react";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useThemeColor } from "@/contexts/theme-color-context";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { invoke } from "@tauri-apps/api/core";

interface SponsorItem {
  name: string;
  amount: string;
}

function SponsorSettings() {
  const { t } = useTranslation();
  const titleColor = useColorModeValue("gray.800", "#ffffff");
  const labelColor = useColorModeValue("gray.700", "#ffffff");
  const subLabelColor = useColorModeValue("gray.500", "#ffffff");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const { getActiveColor, getContrastTextColor } = useThemeColor();
  const [sponsors, setSponsors] = useState<SponsorItem[]>([]);
  const [sponsorsLoading, setSponsorsLoading] = useState(true);
  const [sponsorsError, setSponsorsError] = useState(false);
  // 收款码由服务器同步（sponsors.json 的 wechat_qr / alipay_qr）；未配置时回退内置资源
  // 内置文件名必须和 public/sponsor 里实际打包的那两张一致，否则断网时是破图
  const [wechatQr, setWechatQr] = useState("/sponsor/wechat.png");
  const [alipayQr, setAlipayQr] = useState("/sponsor/alipay.png");

  // 赞助者列表可能很长（远程 sponsors.json），一次性渲染上百张卡片会阻塞主线程并导致滚动卡顿。
  // 这里先渲染前一批，再按帧分批追加剩余条目。
  const SPONSOR_CHUNK_SIZE = 24;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    invoke<{ update_time: string; list: SponsorItem[]; wechat_qr?: string; alipay_qr?: string }>(
      "get_sponsors",
    )
      .then((data) => {
        if (cancelled) return;
        if (data.wechat_qr) setWechatQr(data.wechat_qr);
        if (data.alipay_qr) setAlipayQr(data.alipay_qr);
        const list = data.list ?? [];
        setSponsors(list.slice(0, SPONSOR_CHUNK_SIZE));
        setSponsorsLoading(false);
        if (list.length > SPONSOR_CHUNK_SIZE) {
          let done = SPONSOR_CHUNK_SIZE;
          const step = () => {
            if (cancelled) return;
            done = Math.min(done + SPONSOR_CHUNK_SIZE, list.length);
            setSponsors(list.slice(0, done));
            if (done < list.length) {
              timer = setTimeout(step, 33);
            }
          };
          timer = setTimeout(step, 33);
        }
      })
      .catch(() => {
        if (!cancelled) setSponsorsError(true);
      })
      .finally(() => {
        if (!cancelled) setSponsorsLoading(false);
      });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  return (
    <Box>
      <Text fontSize="lg" fontWeight="bold" mb={2} color={titleColor}>
        {t("settings.sponsorSettings.title")}
      </Text>
      <Text fontSize="sm" color={subLabelColor} mb={6}>
        {t("settings.sponsorSettings.description")}
      </Text>

      <HStack spacing={6} align="stretch" justify="center">
        <LiquidGlassCard p={6} boxShadow="sm" textAlign="center" maxW="240px">
          <VStack spacing={4}>
            <Box
              w="180px"
              h="180px"
              borderRadius="xl"
              overflow="hidden"
              border="1px solid"
              borderColor={cardBorder}
              bg={useColorModeValue("white", "#1a1a1a")}
              display="flex"
              alignItems="center"
              justifyContent="center"
            >
              <img
                src={wechatQr}
                alt={t("settings.sponsorSettings.wechat")}
                style={{ width: "100%", height: "100%", objectFit: "contain" }}
                onError={(e) => {
                  const target = e.target as HTMLImageElement;
                  target.style.display = "none";
                  target.parentElement!.innerHTML = `<span style="color: ${subLabelColor}; font-size: 12px;">${t("settings.sponsorSettings.placeholder")}</span>`;
                }}
              />
            </Box>
            <Text fontSize="sm" fontWeight="medium" color={labelColor}>
              {t("settings.sponsorSettings.wechat")}
            </Text>
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={6} boxShadow="sm" textAlign="center" maxW="240px">
          <VStack spacing={4}>
            <Box
              w="180px"
              h="180px"
              borderRadius="xl"
              overflow="hidden"
              border="1px solid"
              borderColor={cardBorder}
              bg={useColorModeValue("white", "#1a1a1a")}
              display="flex"
              alignItems="center"
              justifyContent="center"
            >
              <img
                src={alipayQr}
                alt={t("settings.sponsorSettings.alipay")}
                style={{ width: "100%", height: "100%", objectFit: "contain" }}
                onError={(e) => {
                  const target = e.target as HTMLImageElement;
                  target.style.display = "none";
                  target.parentElement!.innerHTML = `<span style="color: ${subLabelColor}; font-size: 12px;">${t("settings.sponsorSettings.placeholder")}</span>`;
                }}
              />
            </Box>
            <Text fontSize="sm" fontWeight="medium" color={labelColor}>
              {t("settings.sponsorSettings.alipay")}
            </Text>
          </VStack>
        </LiquidGlassCard>
      </HStack>

      <Text fontSize="sm" color={subLabelColor} mt={6} textAlign="center">
        {t("settings.sponsorSettings.thankYou")}
      </Text>

      <Box mt={8}>
        <Text fontSize="lg" fontWeight="bold" mb={4} color={titleColor}>
          {t("settings.sponsorSettings.sponsorList.title")}
        </Text>
        {sponsorsLoading ? (
          <Text fontSize="sm" color={subLabelColor} p={4} textAlign="center">
            {t("settings.sponsorSettings.sponsorList.loading")}
          </Text>
        ) : sponsorsError ? (
          <Text fontSize="sm" color={subLabelColor} p={4} textAlign="center">
            {t("settings.sponsorSettings.sponsorList.error")}
          </Text>
        ) : sponsors.length === 0 ? (
          <Text fontSize="sm" color={subLabelColor} p={4} textAlign="center">
            {t("settings.sponsorSettings.sponsorList.empty")}
          </Text>
        ) : (
          <Flex flexWrap="wrap" gap={4} justify="center">
            {sponsors.map((sponsor, index) => (
              <LiquidGlassCard
                key={index}
                p={5}
                textAlign="center"
                minW="140px"
                flex="0 1 auto"
                // 列表可能很长：content-visibility 让浏览器跳过视口外卡片的渲染/绘制，
                // 只保留可见区的液态玻璃滤镜，滚动不卡且效果完整
                sx={{ contentVisibility: "auto", containIntrinsicSize: "96px" }}
              >
                <Text fontSize="md" fontWeight="medium" color={labelColor} mb={1}>
                  {sponsor.name}
                </Text>
                <Box
                  display="inline-block"
                  px={3}
                  py={1}
                  borderRadius="lg"
                  bg={getActiveColor()}
                  color={getContrastTextColor()}
                  fontSize="sm"
                  fontWeight="medium"
                >
                  {sponsor.amount}
                </Box>
              </LiquidGlassCard>
            ))}
          </Flex>
        )}
      </Box>
    </Box>
  );
}

export default SponsorSettings;
