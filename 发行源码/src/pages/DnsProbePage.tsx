/**
 * DNS 连通性测试：先探测本机所在地区与出口线路类型，据此推荐一批 DNS，
 * 再并发测每个 DNS 的延迟与丢包，给出最稳的那个；也可以手动填一个 DNS
 * 单独测它是否还活着。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  Text,
  Heading,
  VStack,
  HStack,
  IconButton,
  Button,
  Badge,
  Input,
  Spinner,
  SimpleGrid,
  useColorModeValue,
} from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Globe2,
  Radar,
  RotateCcw,
  Server,
  Signal,
  Wifi,
} from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface LinkProfile {
  ip?: string;
  country?: string;
  region?: string;
  city?: string;
  asn?: string;
  org?: string;
  lineType: string;
  lineTypeLabel: string;
  source: string;
  error?: string;
}

interface DnsProbeReport {
  ip: string;
  name: string;
  recommended: boolean;
  reachable: boolean;
  avgMs?: number;
  minMs?: number;
  maxMs?: number;
  lossPercent: number;
  okRounds: number;
  totalRounds: number;
  responder?: string;
  viaInterface?: string;
  error?: string;
}

function fmtMs(v?: number): string {
  if (v === undefined || !Number.isFinite(v)) return "--";
  return v < 10 ? v.toFixed(1) : v.toFixed(0);
}

function lossColor(loss: number): string {
  if (loss === 0) return "green";
  if (loss < 50) return "orange";
  return "red";
}

function latencyColor(avg?: number): string {
  if (avg === undefined) return "gray";
  if (avg < 30) return "green";
  if (avg < 80) return "orange";
  return "red";
}

/** 按背景色亮度选文字色，保证按钮上的文字有对比度 */
function readableText(bg: string): string {
  const hex = bg.replace("#", "");
  if (hex.length !== 6) return "#ffffff";
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? "#000000" : "#ffffff";
}

function sortReports(list: DnsProbeReport[]): DnsProbeReport[] {
  return [...list].sort((a, b) => {
    if (a.reachable !== b.reachable) return a.reachable ? -1 : 1;
    const av = a.avgMs ?? Number.POSITIVE_INFINITY;
    const bv = b.avgMs ?? Number.POSITIVE_INFINITY;
    if (av !== bv) return av - bv;
    return a.lossPercent - b.lossPercent;
  });
}

export default function DnsProbePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();
  const activeText = readableText(activeColor);
  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const subColor = useColorModeValue("gray.500", "#888888");
  const cardBg = useColorModeValue("white", "#111111");
  const cardBorder = useColorModeValue("gray.200", "#333333");
  const trackColor = useColorModeValue("gray.100", "whiteAlpha.100");

  const [profile, setProfile] = useState<LinkProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [reports, setReports] = useState<DnsProbeReport[]>([]);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [customIp, setCustomIp] = useState("");
  const autoProbedRef = useRef(false);

  const loadProfile = useCallback(async () => {
    setProfileLoading(true);
    setProfileError(null);
    try {
      const p = await invoke<LinkProfile>("probe_link_profile");
      if (!p) {
        // 浏览器预览等非 Tauri 环境下 invoke 返回 null，这里给出明确原因而不是崩在白屏
        setProfile(null);
        setProfileError(t("dnsProbe.notInApp"));
        return;
      }
      setProfile(p);
      if (p.error) setProfileError(p.error);
    } catch (err) {
      console.error("probe_link_profile failed:", err);
      setProfile(null);
      setProfileError(String(err));
    } finally {
      setProfileLoading(false);
    }
  }, [t]);

  const runProbe = useCallback(async (lineType: string) => {
    setProbing(true);
    setProbeError(null);
    try {
      const candidates = await invoke<string[]>("suggest_dns_candidates", { lineType });
      if (!candidates || candidates.length === 0) {
        setProbeError(t("dnsProbe.notInApp"));
        return;
      }
      const list = await invoke<DnsProbeReport[]>("probe_dns_batch", { entries: candidates });
      const valid = (list ?? []).filter((r) => r && r.ip);
      if (valid.length === 0) {
        setProbeError(t("dnsProbe.notInApp"));
        return;
      }
      setReports(sortReports(valid));
    } catch (err) {
      console.error("probe_dns_batch failed:", err);
      setProbeError(String(err));
    } finally {
      setProbing(false);
    }
  }, []);

  const probeCustom = useCallback(async () => {
    const raw = customIp.trim();
    if (!raw) return;
    // 支持一次填多个：逗号、分号、竖线、空格、制表符、换行都当分隔符，
    // 粘成一片的 223.5.5.5,119.29.29.29 也能拆开，不必逐个删改重测。
    const entries = raw
      .split(/[,;|\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (entries.length === 0) {
      setProbeError(t("dnsProbe.emptyResult"));
      return;
    }
    setProbing(true);
    setProbeError(null);
    try {
      const list = await invoke<DnsProbeReport[]>("probe_dns_batch", { entries });
      // 后端在超量时会附一条 ip 为空的说明卡片，单独提取成提示，不当结果渲染
      const notes = (list ?? []).filter((r) => r && !r.ip).map((r) => r.name);
      const valid = (list ?? []).filter((r) => r && r.ip);
      if (notes.length > 0) setProbeError(notes.join(t("common.semicolon")));
      if (valid.length === 0) {
        if (notes.length === 0) setProbeError(t("dnsProbe.emptyResult"));
        return;
      }
      setReports((prev) => sortReports([...prev.filter((r) => !valid.some((v) => v.ip === r.ip)), ...valid]));
    } catch (err) {
      console.error("probe custom dns failed:", err);
      setProbeError(String(err));
    } finally {
      setProbing(false);
    }
  }, [customIp, t]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  // 画像到手后自动跑一轮，进来就能看到结论
  useEffect(() => {
    if (autoProbedRef.current) return;
    if (!profile || profileLoading) return;
    autoProbedRef.current = true;
    void runProbe(profile.lineType);
  }, [profile, profileLoading, runProbe]);

  const best = reports.find((r) => r.reachable);
  const locationText = [profile?.country, profile?.region, profile?.city]
    .filter(Boolean)
    .join(" · ");

  const wrap = (node: React.ReactNode, p = 4) => (
    <Box
      w="full"
      bg={cardBg}
      borderRadius="xl"
      border="1px solid"
      borderColor={cardBorder}
      p={p}
    >
      {node}
    </Box>
  );

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton
              aria-label={t("builtinTools.back")}
              icon={<ArrowLeft size={20} />}
              variant="ghost"
              onClick={() => navigate("/tools")}
            />
            <HStack spacing={2}>
              <Radar color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("dnsProbe.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Button
              size="sm"
              leftIcon={<RotateCcw size={13} />}
              variant="ghost"
              color={subColor}
              isLoading={profileLoading}
              onClick={() => {
                autoProbedRef.current = true;
                void loadProfile();
                if (profile) void runProbe(profile.lineType);
              }}
            >
              {t("dnsProbe.retestAll")}
            </Button>
            <Button
              size="sm"
              leftIcon={<Signal size={13} />}
              bg={activeColor}
              color={activeText}
              _hover={{ opacity: 0.9 }}
              isLoading={probing}
              loadingText={t("dnsProbe.probing")}
              onClick={() => profile && runProbe(profile.lineType)}
            >
              {t("dnsProbe.probe")}
            </Button>
          </HStack>
        </HStack>

        <Text fontSize="xs" color={subColor}>
          {t("dnsProbe.desc")}
        </Text>

        {/* 线路画像 */}
        <Box w="full">
          <Heading as="h3" fontSize="md" fontWeight="bold" mb={2} color={adaptiveTitle.text}>
            {t("dnsProbe.linkProfile")}
          </Heading>
          {wrap(
            profileLoading ? (
              <HStack spacing={2}>
                <Spinner size="sm" color={activeColor} thickness="2px" />
                <Text fontSize="sm" color={subColor}>
                  {t("dnsProbe.profileLoading")}
                </Text>
              </HStack>
            ) : profileError ? (
              <Text fontSize="sm" color="red.400">
                {profileError}
              </Text>
            ) : profile ? (
              <VStack align="start" spacing={3}>
                <HStack spacing={3} flexWrap="wrap">
                  <Badge colorScheme="blue" px={2} py={0.5} borderRadius="full" fontSize="xs">
                    {locationText || t("dnsProbe.unknownLocation")}
                  </Badge>
                  <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme="purple">
                    {profile.lineTypeLabel}
                  </Badge>
                  {profile.asn && (
                    <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme="gray">
                      {profile.asn}
                      {profile.org ? " · " + profile.org : ""}
                    </Badge>
                  )}
                </HStack>
                <HStack spacing={4} flexWrap="wrap" fontSize="xs" color={subColor}>
                  <HStack spacing={1}>
                    <Globe2 size={13} />
                    <Text>
                      {t("dnsProbe.publicIp")}: {profile.ip ?? "--"}
                    </Text>
                  </HStack>
                  <HStack spacing={1}>
                    <Wifi size={13} />
                    <Text>
                      {t("dnsProbe.source")}: {profile.source}
                    </Text>
                  </HStack>
                </HStack>
                <Text fontSize="xs" color={subColor}>
                  {t("dnsProbe.recommendHint")}
                </Text>
              </VStack>
            ) : null
          )}
        </Box>

        {/* 自定义 DNS */}
        <Box w="full">
          <Heading as="h3" fontSize="md" fontWeight="bold" mb={2} color={adaptiveTitle.text}>
            {t("dnsProbe.customTitle")}
          </Heading>
          {wrap(
            <VStack align="stretch" spacing={2}>
              <HStack spacing={2} flexWrap="wrap">
                <Input
                  size="sm"
                  flex={1}
                  minW="180px"
                  placeholder={t("dnsProbe.customPlaceholder")}
                  value={customIp}
                  onChange={(e) => setCustomIp(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !probing) void probeCustom();
                  }}
                  focusBorderColor={activeColor}
                />
                <Button
                  size="sm"
                  leftIcon={<Server size={13} />}
                  isLoading={probing}
                  onClick={() => void probeCustom()}
                  isDisabled={!customIp.trim()}
                  bg={activeColor}
                  color={activeText}
                  _hover={{ opacity: 0.9 }}
                >
                  {t("dnsProbe.testIt")}
                </Button>
              </HStack>
              <Text fontSize="xs" color={subColor}>
                {t("dnsProbe.customBatchHint")}
              </Text>
            </VStack>
          )}
        </Box>

        {/* 结果 */}
        <Box w="full">
          <HStack spacing={2} mb={2} flexWrap="wrap">
            <Heading as="h3" fontSize="md" fontWeight="bold" color={adaptiveTitle.text}>
              {t("dnsProbe.results")}
            </Heading>
            {best && (
              <Badge colorScheme="green" px={2} py={0.5} borderRadius="full" fontSize="xs">
                {t("dnsProbe.best")}: {best.name} ({best.ip}) {fmtMs(best.avgMs)} ms
              </Badge>
            )}
          </HStack>

          {probeError && (
            <Text fontSize="xs" color="red.400" mb={2}>
              {probeError}
            </Text>
          )}

          {probing && reports.length === 0 ? (
            <HStack spacing={2} py={4}>
              <Spinner size="sm" color={activeColor} thickness="2px" />
              <Text fontSize="sm" color={subColor}>
                {t("dnsProbe.probing")}
              </Text>
            </HStack>
          ) : reports.length === 0 ? (
            <Text fontSize="sm" color={subColor}>
              {t("dnsProbe.noResult")}
            </Text>
          ) : (
            <SimpleGrid columns={{ base: 1, md: 2, lg: 3 }} spacing={3}>
              {reports.map((r) => (
                <Box
                  key={r.ip}
                  bg={cardBg}
                  borderRadius="xl"
                  border="1px solid"
                  borderColor={r === best ? activeColor : cardBorder}
                  p={3}
                  opacity={probing ? 0.6 : 1}
                  transition="opacity 0.15s ease"
                >
                  <HStack justify="space-between" align="start" mb={2}>
                    <VStack align="start" spacing={0} minW={0}>
                      <Text fontSize="sm" fontWeight="bold" noOfLines={1}>
                        {r.name}
                      </Text>
                      <Text fontSize="xs" color={subColor} fontFamily="monospace">
                        {r.ip}
                      </Text>
                    </VStack>
                    <Badge
                      colorScheme={r.reachable ? "green" : "red"}
                      px={2}
                      py={0.5}
                      borderRadius="full"
                      fontSize="xs"
                    >
                      {r.reachable ? t("dnsProbe.ok") : t("dnsProbe.dead")}
                    </Badge>
                  </HStack>

                  <HStack spacing={3} flexWrap="wrap" fontSize="xs">
                    <HStack spacing={1}>
                      <Text color={subColor}>{t("dnsProbe.avg")}</Text>
                      <Badge colorScheme={latencyColor(r.avgMs)} fontSize="xs">
                        {fmtMs(r.avgMs)} ms
                      </Badge>
                    </HStack>
                    <HStack spacing={1}>
                      <Text color={subColor}>{t("dnsProbe.min")}</Text>
                      <Text fontFamily="monospace">{fmtMs(r.minMs)} ms</Text>
                    </HStack>
                    <HStack spacing={1}>
                      <Text color={subColor}>{t("dnsProbe.loss")}</Text>
                      <Badge colorScheme={lossColor(r.lossPercent)} fontSize="xs">
                        {r.lossPercent.toFixed(0)}%
                      </Badge>
                    </HStack>
                    <HStack spacing={1}>
                      <Text color={subColor}>{t("dnsProbe.rounds")}</Text>
                      <Text fontFamily="monospace">
                        {r.okRounds}/{r.totalRounds}
                      </Text>
                    </HStack>
                  </HStack>

                  {r.responder && r.responder !== r.ip && (
                    <Text fontSize="xs" color="orange.400" mt={2}>
                      {t("dnsProbe.hijacked")}: {r.responder}
                    </Text>
                  )}
                  {r.viaInterface && (
                    <Text fontSize="xs" color={subColor} mt={1} noOfLines={1}>
                      {t("dnsProbe.via")}: {r.viaInterface}
                    </Text>
                  )}
                  {r.error && (
                    <Text fontSize="xs" color="red.400" mt={2} noOfLines={2}>
                      {r.error}
                    </Text>
                  )}
                </Box>
              ))}
            </SimpleGrid>
          )}
        </Box>

        <Box w="full" bg={trackColor} borderRadius="lg" p={3}>
          <Text fontSize="xs" color={subColor}>
            {t("dnsProbe.note")}
          </Text>
        </Box>
      </VStack>
    </Box>
  );
}
