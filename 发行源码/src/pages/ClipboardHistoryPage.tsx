/**
 * 剪贴板历史：页面打开且开关开启时轮询系统剪贴板的文本，攒一个可回选的列表。
 * 内容只留在内存里，不写文件、不联网；关掉开关或离开页面即停止读取。
 */
import {
  Box,
  Text,
  Heading,
  VStack,
  HStack,
  IconButton,
  Button,
  Switch,
  Badge,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ClipboardList, Copy, Eye, EyeOff, Trash2 } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";
import { store } from "@/lib/store";

interface ClipItem {
  text: string;
  at: number;
  sensitive: boolean;
}

const POLL_MS = 1200;
const MAX_ITEMS = 30;
const MAX_CHARS = 4000;
const PREVIEW_CHARS = 160;
const STORE_KEY = "clipboard-history-enabled";

// 敏感内容（口令/令牌/密钥）识别：命中的条目默认在页面上遮蔽，点击眼睛可临时展开
const SENSITIVE_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
  /(?:sk-|ghp_|gho_|ghu_|ghs_|ghr_|glpat-|xox[a-z]-)[A-Za-z0-9_-]{12,}/,
  /\bAKIA[A-Z0-9]{16}\b/,
  /\bAIza[A-Za-z0-9_-]{20,}\b/,
  /Bearer\s+[A-Za-z0-9._-]{10,}/i,
  /(?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?token|private[-_]?key)\s*[:=]\s*\S+/i,
];

function isSensitiveText(text: string): boolean {
  return SENSITIVE_PATTERNS.some((re) => re.test(text));
}

function clockLabel(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export default function ClipboardHistoryPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const rowBg = useColorModeValue("whiteAlpha.50", "whiteAlpha.100");

  const [enabled, setEnabled] = useState(false);
  const [items, setItems] = useState<ClipItem[]>([]);
  const lastRef = useRef<string>("");
  const [revealedAt, setRevealedAt] = useState<Set<number>>(new Set());

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  useEffect(() => {
    (async () => {
      try {
        const saved = await store.get<boolean>(STORE_KEY);
        setEnabled(saved === true);
      } catch (err) {
        console.error("load clipboard history switch failed:", err);
      }
    })();
  }, []);

  const toggle = useCallback(async (next: boolean) => {
    setEnabled(next);
    try {
      await store.set(STORE_KEY, next);
      await store.save();
    } catch (err) {
      console.error("save clipboard history switch failed:", err);
    }
    if (!next) {
      setItems([]);
      lastRef.current = "";
      setRevealedAt(new Set());
    }
  }, []);

  // 轮询剪贴板文本：只在开关开启时读，读到新内容才入列
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const text = await readText();
        if (cancelled || !text) return;
        const trimmed = text.trim();
        if (!trimmed || trimmed === lastRef.current) return;
        lastRef.current = trimmed;
        const clipped = text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) : text;
        const sensitive = isSensitiveText(clipped);
        setItems((prev) => {
          const deduped = prev.filter((p) => p.text !== clipped);
          return [{ text: clipped, at: Date.now(), sensitive }, ...deduped].slice(0, MAX_ITEMS);
        });
      } catch {
        // 剪贴板当前不是文本（图片/文件）时 readText 会报错，忽略这一轮
      }
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [enabled]);

  const copyBack = useCallback(
    async (text: string) => {
      try {
        await writeText(text);
        lastRef.current = text.trim();
        toast({ title: t("clipboardHistory.copied"), status: "success", duration: 1500, isClosable: true });
      } catch (err) {
        console.error("write clipboard failed:", err);
        toast({ title: String(err), status: "error", duration: 3000, isClosable: true });
      }
    },
    [t, toast]
  );

  const toggleReveal = useCallback((at: number) => {
    setRevealedAt((prev) => {
      const next = new Set(prev);
      if (next.has(at)) next.delete(at);
      else next.add(at);
      return next;
    });
  }, []);

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <ClipboardList color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("clipboardHistory.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={3}>
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={enabled ? "green" : "gray"}>
              {enabled ? t("clipboardHistory.recording") : t("clipboardHistory.paused")}
            </Badge>
            {items.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                leftIcon={<Trash2 size={13} />}
                onClick={() => {
                  if (window.confirm(t("clipboardHistory.clearConfirm"))) {
                    setItems([]);
                    lastRef.current = "";
                    setRevealedAt(new Set());
                  }
                }}
              >
                {t("clipboardHistory.clearAll")}
              </Button>
            )}
            <Switch size="md" isChecked={enabled} onChange={(e) => toggle(e.target.checked)} colorScheme="blue" />
          </HStack>
        </HStack>

        <Text fontSize="xs" color={subColor}>
          {t("clipboardHistory.privacyNote")}
        </Text>

        <LiquidGlassCard p={3} flex={1}>
          {items.length === 0 ? (
            <Text fontSize="sm" color={subColor}>
              {enabled ? t("clipboardHistory.waiting") : t("clipboardHistory.turnOnHint")}
            </Text>
          ) : (
            <VStack align="stretch" spacing={2} maxH="100%" overflowY="auto">
              {items.map((item, i) => (
                <VStack
                  key={`${item.at}-${i}`}
                  align="stretch"
                  spacing={2}
                  p={3}
                  borderRadius="lg"
                  border="1px solid"
                  borderColor={i === 0 ? activeColor : borderColor}
                  bg={rowBg}
                >
                  <HStack justify="space-between">
                    <Text fontSize="xs" color={subColor}>
                      {clockLabel(item.at)} · {t("clipboardHistory.chars", { n: item.text.length })}
                    </Text>
                    <HStack spacing={1}>
                      <IconButton
                        aria-label="copy"
                        size="xs"
                        icon={<Copy size={13} />}
                        variant="ghost"
                        onClick={() => copyBack(item.text)}
                      />
                      {item.sensitive && (
                        <IconButton
                          aria-label="reveal"
                          size="xs"
                          icon={revealedAt.has(item.at) ? <EyeOff size={13} /> : <Eye size={13} />}
                          variant="ghost"
                          onClick={() => toggleReveal(item.at)}
                        />
                      )}
                      <IconButton
                        aria-label="delete"
                        size="xs"
                        icon={<Trash2 size={13} />}
                        variant="ghost"
                        onClick={() => setItems((prev) => prev.filter((_, idx) => idx !== i))}
                      />
                    </HStack>
                  </HStack>
                  <Text fontSize="sm" color={mainTextColor} whiteSpace="pre-wrap" wordBreak="break-all">
                    {item.sensitive && !revealedAt.has(item.at)
                      ? "••••••"
                      : item.text.length > PREVIEW_CHARS
                        ? `${item.text.slice(0, PREVIEW_CHARS)}…`
                        : item.text}
                  </Text>
                </VStack>
              ))}
            </VStack>
          )}
        </LiquidGlassCard>
      </VStack>
    </Box>
  );
}
