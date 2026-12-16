import { useCallback, useState } from "react";
import {
  Alert, AlertDescription, AlertIcon, Badge, Box, Button, Heading, HStack,
  IconButton, Input, InputGroup, InputRightElement, Spinner, Text, Textarea,
  useColorModeValue, useToast, VStack,
} from "@chakra-ui/react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Bot, Cpu, Eye, EyeOff, LockKeyhole, RotateCcw, ShieldCheck, Sparkles, Wand2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { getHardwareInfo, type HardwareInfo } from "@/lib/hardware";
import i18n from "@/lib/i18n";
import { useTranslation } from "react-i18next";

type ApiFormat = "openai-chat" | "openai-responses" | "anthropic" | "gemini";

const FORMAT_OPTIONS: { value: ApiFormat; label: string }[] = [
  { value: "openai-chat", label: "customOptimize.apiTypeOpenai" },
  { value: "openai-responses", label: "OpenAI · Responses" },
  { value: "anthropic", label: "Anthropic · Messages" },
  { value: "gemini", label: "Google Gemini · generateContent" },
];

const FORMAT_DEFAULTS: Record<ApiFormat, { endpoint: string; model: string }> = {
  "openai-chat": { endpoint: "https://api.openai.com/v1/chat/completions", model: "gpt-4o-mini" },
  "openai-responses": { endpoint: "https://api.openai.com/v1/responses", model: "gpt-4.1-mini" },
  anthropic: { endpoint: "https://api.anthropic.com/v1/messages", model: "claude-sonnet-4-5" },
  gemini: { endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent", model: "gemini-2.5-pro" },
};

interface ConsultResponse { content: string; format: string }

function hardwareSummary(info: HardwareInfo): string {
  const cpu = info.cpu;
  const board = info.motherboard;
  return [
    `Windows / WebView: ${navigator.userAgent}`,
    `CPU: ${cpu.manufacturer} ${cpu.name}; ${cpu.cores}C/${cpu.threads}T; 插槽 ${cpu.socket}; 架构 ${cpu.architecture}; 最大频率 ${cpu.max_clock_speed}MHz; L2 ${cpu.l2_cache_size}KB; L3 ${cpu.l3_cache_size}KB; 当前负载 ${cpu.load_percentage ?? "未知"}%`,
    ...info.gpu.map((gpu, i) => `GPU${i + 1}: ${gpu.vendor} ${gpu.name}; 显存 ${gpu.memory_gb ?? "未知"}GB; 驱动 ${gpu.driver_version}; 驱动日期 ${gpu.driver_date}; 当前 ${gpu.resolution_width ?? "?"}x${gpu.resolution_height ?? "?"}@${gpu.refresh_rate ?? "?"}Hz; 状态 ${gpu.status}`),
    `主板: ${board.manufacturer} ${board.product}; 版本 ${board.version}; BIOS ${board.bios_vendor} ${board.bios_version} (${board.bios_release_date}); 整机 ${board.system_manufacturer} ${board.system_model}; 机箱类型 ${board.chassis_type}`,
    ...info.memory.map((m, i) => `内存${i + 1}: ${m.manufacturer} ${m.part_number}; ${m.capacity_gb}GB ${m.memory_type}; 标称 ${m.speed_mhz}MT/s; 实际 ${m.configured_clock_speed ?? "未知"}MT/s; 插槽 ${m.bank_label}; 通道宽度 ${m.total_width ?? "未知"}`),
    ...info.disk.map((d, i) => `存储${i + 1}: ${d.model}; ${d.size_gb}GB; ${d.interface_type}; ${d.media_type}; 固件 ${d.firmware_revision}; 健康 ${d.status}`),
    ...info.monitor.map((m, i) => `显示器${i + 1}: ${m.manufacturer} ${m.name}; ${m.screen_width ?? "?"}x${m.screen_height ?? "?"}@${m.refresh_rate ?? "?"}Hz; ${m.is_primary ? "主屏" : "副屏"}`),
    ...info.network_card.map((n, i) => `网卡${i + 1}: ${n.name}; ${n.adapter_type}; 链路 ${n.speed_mbps}Mbps`),
    ...info.sound_card.map((s, i) => `音频${i + 1}: ${s.name}; ${s.manufacturer}; 状态 ${s.status}`),
  ].join("\n");
}export default function CustomOptimizePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();
  const adaptiveTitle = useAdaptiveTextColor();
  const sub = useColorModeValue("gray.500", "#999999");
  const text = useColorModeValue("gray.800", "#f5f5f5");
  const inputBg = useColorModeValue("white", "#151515");
  const border = useColorModeValue("gray.200", "whiteAlpha.200");
  const infoBg = useColorModeValue("blue.50", "whiteAlpha.100");

  const [format, setFormat] = useState<ApiFormat>("openai-chat");
  const [endpoint, setEndpoint] = useState(FORMAT_DEFAULTS["openai-chat"].endpoint);
  const [model, setModel] = useState(FORMAT_DEFAULTS["openai-chat"].model);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [goal, setGoal] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");

  const changeFormat = (value: string) => {
    const next = value as ApiFormat;
    setFormat(next);
    setEndpoint(FORMAT_DEFAULTS[next].endpoint);
    setModel(FORMAT_DEFAULTS[next].model);
    setResult("");
    setError("");
  };

  const generate = useCallback(async () => {
    setBusy(true);
    setError("");
    setResult("");
    try {
      const info = await getHardwareInfo();
      const hardware = hardwareSummary(info);
      setSummary(hardware);
      const response = await invoke<ConsultResponse>("custom_optimize_consult", {
        req: { endpoint, apiKey, model, format, hardwareSummary: hardware, extraGoal: goal },
      });
      setResult(response.content);
      toast({ title: i18n.t("customOptimize.planReady"), status: "success", duration: 1800, isClosable: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [apiKey, endpoint, format, goal, model, toast]);

  const copy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result);
      toast({ title: i18n.t("customOptimize.planCopied"), status: "success", duration: 1200, isClosable: true });
    } catch {
      toast({ title: i18n.t("customOptimize.copyFailed"), status: "warning", duration: 2000, isClosable: true });
    }
  };

  return (
    <Box pt={2} pb={8}>
      <VStack align="stretch" spacing={5}>
        <HStack justify="space-between" flexWrap="wrap" gap={3}>
          <HStack spacing={3}>
            <IconButton aria-label={t("customOptimize.backToTools")} icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate("/builtin-tools")} />
            <HStack spacing={2}>
              <Wand2 color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>{t("sidebar.customOptimize")}</Heading>
            </HStack>
          </HStack>
          <Badge colorScheme="purple" px={3} py={1} borderRadius="full">{t("customOptimize.tagline")}</Badge>
        </HStack>

        <Alert status="info" borderRadius="xl" bg={infoBg}>
          <AlertIcon />
          <AlertDescription fontSize="sm">
            {t("customOptimize.privacyNote")}
          </AlertDescription>
        </Alert>        <LiquidGlassCard p={5}>
          <VStack align="stretch" spacing={4}>
            <HStack spacing={2}>
              <LockKeyhole size={17} color={activeColor} />
              <Text fontWeight="bold" color={text}>{t("customOptimize.apiSettings")}</Text>
              <Text fontSize="xs" color={sub}>{t("customOptimize.supportedBodies")}</Text>
            </HStack>
            <CustomSelect aria-label={t("customOptimize.bodyFormat")} width="100%" value={format} onChange={changeFormat} options={FORMAT_OPTIONS.map((o) => ({ ...o, label: t(o.label, o.label) }))} />
            <Input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} bg={inputBg} borderColor={border} placeholder="https://.../chat/completions" spellCheck={false} />
            <HStack spacing={3} align="stretch" flexDirection={{ base: "column", md: "row" }}>
              <Input value={model} onChange={(e) => setModel(e.target.value)} bg={inputBg} borderColor={border} placeholder={t("common.modelNamePlaceholder")} />
              <InputGroup>
                <Input
                  type={showKey ? "text" : "password"}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  bg={inputBg}
                  borderColor={border}
                  placeholder={t("customOptimize.apiKeyPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                />
                <InputRightElement>
                  <IconButton aria-label={showKey ? t("customOptimize.hideKey") : t("customOptimize.showKey")} size="sm" variant="ghost" icon={showKey ? <EyeOff size={15} /> : <Eye size={15} />} onClick={() => setShowKey((v) => !v)} />
                </InputRightElement>
              </InputGroup>
            </HStack>
            <Textarea value={goal} onChange={(e) => setGoal(e.target.value)} bg={inputBg} borderColor={border} minH="86px" placeholder={t("customOptimize.goalPlaceholder")} />
            <HStack justify="space-between" flexWrap="wrap" gap={3}>
              <HStack fontSize="xs" color={sub} spacing={2}><ShieldCheck size={14} /><Text>{t("customOptimize.safetyNote")}</Text></HStack>
              <HStack>
                <Button leftIcon={<RotateCcw size={15} />} variant="ghost" onClick={() => { setSummary(""); setResult(""); setError(""); }}>{t("customOptimize.clearResults")}</Button>
                <Button leftIcon={busy ? <Spinner size="xs" /> : <Sparkles size={16} />} colorScheme="purple" onClick={generate} isLoading={busy} loadingText={t("customOptimize.generating")}>
                  {t("customOptimize.generate")}
                </Button>
              </HStack>
            </HStack>
          </VStack>
        </LiquidGlassCard>

        {error && <Alert status="error" borderRadius="xl"><AlertIcon /><AlertDescription whiteSpace="pre-wrap">{error}</AlertDescription></Alert>}

        {summary && (
          <LiquidGlassCard p={4}>
            <HStack><Cpu size={16} color={activeColor} /><Text fontWeight="bold" color={text}>{t("customOptimize.summaryTitle")}</Text></HStack>
            <Text mt={2} fontSize="xs" color={sub} whiteSpace="pre-wrap" maxH="180px" overflowY="auto">{summary}</Text>
          </LiquidGlassCard>
        )}

        {busy && (
          <LiquidGlassCard p={8} textAlign="center"><VStack spacing={3}><Spinner color={activeColor} /><Text fontSize="sm" color={sub}>{t("customOptimize.working")}</Text></VStack></LiquidGlassCard>
        )}

        {result && (
          <LiquidGlassCard p={5}>
            <HStack justify="space-between" mb={3} flexWrap="wrap" gap={2}>
              <HStack><Bot size={17} color={activeColor} /><Text fontWeight="bold" color={text}>{t("customOptimize.planTitle")}</Text></HStack>
              <Button size="sm" variant="outline" borderColor={activeColor} color={activeColor} onClick={copy}>{t("customOptimize.copyPlan")}</Button>
            </HStack>
            <Textarea value={result} readOnly minH="min(70vh, 720px)" fontSize="sm" lineHeight="1.75" bg={inputBg} borderColor={border} />
          </LiquidGlassCard>
        )}
      </VStack>
    </Box>
  );
}