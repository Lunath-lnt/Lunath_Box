// 自 SettingsPage.tsx 拆出：赞助设置分组
import { Box, Flex, HStack, Text, VStack, useColorModeValue } from "@chakra-ui/react";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useThemeColor } from "@/contexts/theme-color-context";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { invoke } from "@tauri-apps/api/core";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";

interface SponsorItem {
  name: string;
  amount: string;
}

/** 随包内置的两张收款码：服务器配的地址失效时的兜底 */
// 演示站部署在 /demo/ 子路径，绝对路径会 404；用 BASE_URL 前缀（桌面端为 "/"）
const BUNDLED_WECHAT = `${import.meta.env.BASE_URL}sponsor/wechat.png`;
const BUNDLED_ALIPAY = `${import.meta.env.BASE_URL}sponsor/alipay.png`;

/**
 * 收款码加载失败的处理。
 *
 * bug 现场：管理端把 wechat_qr / alipay_qr 配成了失效链接（实测 /downloads/media/wechat_qr_new.jpg 是 404），
 * 云端地址优先，于是用户看到的一直是占位文字 —— "收款码没法从云端更改同步"。
 * 现在分两步：云端地址挂了先退回随包内置的那张，内置图也挂了才显示占位文字。
 */
function handleQrError(
  setSrc: (next: string) => void,
  bundled: string,
  placeholderColor: string,
  placeholderText: string
) {
  return (e: React.SyntheticEvent<HTMLImageElement>) => {
    const target = e.target as HTMLImageElement;
    const current = target.getAttribute("src") || "";
    if (current !== bundled) {
      setSrc(bundled);
      return;
    }
    target.style.display = "none";
    if (target.parentElement) {
      target.parentElement.innerHTML = `<span style="color: ${placeholderColor}; font-size: 12px;">${placeholderText}</span>`;
    }
  };
}

function SponsorSettings() {
  const { t } = useTranslation();
  const adaptiveTitle = useAdaptiveTextColor();
  const labelColor = useColorModeValue("gray.800", "white");
  const subLabelColor = useColorModeValue("gray.600", "gray.300");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const { getActiveColor, getContrastTextColor } = useThemeColor();
  const [sponsors, setSponsors] = useState<SponsorItem[]>([]);
  const [sponsorsLoading, setSponsorsLoading] = useState(true);
  const [sponsorsError, setSponsorsError] = useState(false);
  // 收款码由服务器同步（sponsors.json 的 wechat_qr / alipay_qr）；未配置时回退内置资源
  // 内置文件名必须和 public/sponsor 里实际打包的那两张一致，否则断网时是破图
  const [wechatQr, setWechatQr] = useState(BUNDLED_WECHAT);
  const [alipayQr, setAlipayQr] = useState(BUNDLED_ALIPAY);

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
      <Text fontSize="lg" fontWeight="bold" mb={2} color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
        {t("settings.sponsorSettings.title")}
      </Text>
      <Text fontSize="sm" color={subLabelColor} mb={6}>
        {t("settings.sponsorSettings.description")}
      </Text>

      <HStack spacing={6} align="stretch" justify="center">
        <LiquidGlassCard p={6} boxShadow="sm" textAlign="center" maxW="min(15rem, 100%)">
          <VStack spacing={4}>
            <Box
              w="11.25rem"
              aspectRatio="1"
              borderRadius="xl"
              overflow="hidden"
              border="1px solid"
              borderColor={cardBorder}
              bg={useColorModeValue("white", "#1a1a1a")}
              display="flex"
              alignItems="center"
              justifyContent="center"
            >
              <img loading="lazy"                 src={wechatQr}
                alt={t("settings.sponsorSettings.wechat")}
                style={{ width: "100%", height: "100%", objectFit: "contain" }}
                onError={handleQrError(setWechatQr, BUNDLED_WECHAT, subLabelColor, t("settings.sponsorSettings.placeholder"))}
              />
            </Box>
            <Text fontSize="sm" fontWeight="medium" color={labelColor}>
              {t("settings.sponsorSettings.wechat")}
            </Text>
          </VStack>
        </LiquidGlassCard>

        <LiquidGlassCard p={6} boxShadow="sm" textAlign="center" maxW="min(15rem, 100%)">
          <VStack spacing={4}>
            <Box
              w="11.25rem"
              aspectRatio="1"
              borderRadius="xl"
              overflow="hidden"
              border="1px solid"
              borderColor={cardBorder}
              bg={useColorModeValue("white", "#1a1a1a")}
              display="flex"
              alignItems="center"
              justifyContent="center"
            >
              <img loading="lazy"                 src={alipayQr}
                alt={t("settings.sponsorSettings.alipay")}
                style={{ width: "100%", height: "100%", objectFit: "contain" }}
                onError={handleQrError(setAlipayQr, BUNDLED_ALIPAY, subLabelColor, t("settings.sponsorSettings.placeholder"))}
              />
            </Box>
            <Text fontSize="sm" fontWeight="medium" color={labelColor}>
              {t("settings.sponsorSettings.alipay")}
            </Text>
          </VStack>
        </LiquidGlassCard>
      </HStack>

      <Text fontSize="sm" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} mt={6} textAlign="center">
        {t("settings.sponsorSettings.thankYou")}
      </Text>

      <Box mt={8}>
        <Text fontSize="lg" fontWeight="bold" mb={4} color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
          {t("settings.sponsorSettings.sponsorList.title")}
        </Text>
        {sponsorsLoading ? (
          <Text fontSize="sm" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} p={4} textAlign="center">
            {t("settings.sponsorSettings.sponsorList.loading")}
          </Text>
        ) : sponsorsError ? (
          <Text fontSize="sm" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} p={4} textAlign="center">
            {t("settings.sponsorSettings.sponsorList.error")}
          </Text>
        ) : sponsors.length === 0 ? (
          <Text fontSize="sm" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow} p={4} textAlign="center">
            {t("settings.sponsorSettings.sponsorList.empty")}
          </Text>
        ) : (
          <Flex flexWrap="wrap" gap={4} justify="center">
            {sponsors.map((sponsor, index) => (
              <LiquidGlassCard
                key={index}
                p={5}
                textAlign="center"
                minW="min(8.75rem, 100%)"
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
