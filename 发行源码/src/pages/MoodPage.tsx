import { Box, Button, HStack, Input, Spinner, Text, Textarea, VStack, useColorModeValue } from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Heart, RefreshCw, Share2, Sparkles } from "lucide-react";
import { fetchBox, boxUrl } from "@/lib/site";

/**
 * 心境 / 新境 —— 程序版
 *
 * 官网版是 /love.html：有官网导航、悬浮条、官网内容（可由官网分享）。
 * 程序版是独立窗口，直接加载 /love?mode=app（同源地址 + 程序版查询参数），
 * 不挂载官网导航与悬浮条；只保留“记录心情 / 看别人的心得 / 分享这一页”的核心体验。
 *
 * 这里刻意不走 iframe：跨源 iframe 在线上被 X-Frame-Options: SAMEORIGIN 拒绝，
 * 正是截图里「心境无法连接」的直接原因。直接渲染同一份 API 数据，连接逻辑走
 * site.ts 的 443 主口 + 1314 备用兜底，和客户端其它页面一致。
 */

const MOODS = ["平静", "喜悦", "感慨", "忧愁", "迷茫", "释然"] as const;
type Mood = (typeof MOODS)[number];

interface MoodPost {
  id: number;
  name: string;
  mood: string;
  text: string;
  time: string;
}

function formatTime(raw: string) {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function MoodPage() {
  const { t } = useTranslation();
  const [posts, setPosts] = useState<MoodPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [mood, setMood] = useState<Mood>("平静");
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const mounted = useRef(true);

  const panelBg = useColorModeValue("rgba(255,255,255,0.82)", "rgba(20,20,25,0.82)");
  const border = useColorModeValue("rgba(15,23,42,0.10)", "rgba(255,255,255,0.12)");
  const titleColor = useColorModeValue("#18181b", "#f5f5f7");
  const subColor = useColorModeValue("#52525b", "#a1a1aa");
  const softBg = useColorModeValue("rgba(244,244,245,0.9)", "rgba(28,28,32,0.9)");

  const load = useCallback(async () => {
    if (mounted.current) setLoading(true);
    const res = await fetchBox("mood-posts", "/api/mood/posts?mood=all", { cache: "no-store" });
    if (!mounted.current) return;
    if (!res) {
      setError(t("mood.offline") || "暂时没连上服务器，保留当前内容。");
      setLoading(false);
      return;
    }
    try {
      const data = (await res.json()) as MoodPost[];
      setPosts(Array.isArray(data) ? data : []);
      setError("");
    } catch {
      setError(t("mood.badData") || "服务器返回的数据无法读取。");
    }
    setLoading(false);
  }, [t]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);

  const latestByMood = useMemo(() => {
    return MOODS.map((m) => ({ mood: m, count: posts.filter((p) => p.mood === m).length }));
  }, [posts]);

  const submit = async () => {
    const body = text.trim();
    if (!body || submitting) return;
    setSubmitting(true);
    setMessage("");
    try {
      const res = await fetchBox("mood-submit", "/api/mood/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() || t("mood.anonymous"), mood, text: body }),
      });
      if (!res) {
        setMessage(t("mood.submitOffline") || "没连上服务器，稍后再试。");
      } else if (!res.ok) {
        const raw = await res.text().catch(() => "");
        setMessage(raw || t("mood.submitFailed") || t("mood.submitFailed"));
      } else {
        setText("");
        setMessage(t("mood.submitted") || "已经放进心境了。");
        await load();
      }
    } catch (e) {
      console.error("[Mood] submit failed:", e);
      setMessage(t("mood.submitFailed") || "发送失败，请稍后再试。");
    } finally {
      setSubmitting(false);
    }
  };

  const share = async () => {
    const url = boxUrl("/love.html");
    try {
      if (navigator.share) {
        await navigator.share({ title: t("mood.windowTitle"), url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setMessage(t("mood.linkCopied") || "链接已复制，可以分享给朋友。");
    } catch {
      setMessage(url);
    }
  };

  return (
    <Box
      position="absolute" inset={0} overflowY="auto"
      bg={useColorModeValue("#f4f5f7", "#0b0b0e")}
      px={{ base: 4, md: 8 }} py={{ base: 5, md: 7 }}
    >
      <VStack align="stretch" spacing={5} maxW="980px" mx="auto">
        <HStack justify="space-between" align="flex-start" gap={4}>
          <VStack align="flex-start" spacing={1}>
            <HStack spacing={2}>
              <Heart size={22} color="#ec4899" />
              <Text fontSize="2xl" fontWeight="800" color={titleColor}>{t("mood.title") || "心境"}</Text>
            </HStack>
            <Text fontSize="sm" color={subColor}>
              {t("mood.appSubtitle") || "写下此刻的心情，也看看别人的心得。这里只有内容，没有官网导航。"}
            </Text>
          </VStack>
          <HStack spacing={2}>
            <Button size="sm" variant="outline" leftIcon={<RefreshCw size={14} />} onClick={() => void load()} isLoading={loading}>
              {t("mood.refresh") || "刷新"}
            </Button>
            <Button size="sm" variant="outline" leftIcon={<Share2 size={14} />} onClick={() => void share()}>
              {t("mood.share") || "分享"}
            </Button>
          </HStack>
        </HStack>

        <Box bg={panelBg} border="1px solid" borderColor={border} borderRadius="16px" p={{ base: 4, md: 5 }}>
          <VStack align="stretch" spacing={3}>
            <Text fontSize="sm" fontWeight="700" color={titleColor}>{t("mood.writeTitle") || "此刻的心情"}</Text>
            <HStack spacing={2} flexWrap="wrap">
              {MOODS.map((m) => (
                <Button
                  key={m} size="xs" borderRadius="full"
                  variant={mood === m ? "solid" : "outline"}
                  colorScheme={mood === m ? "pink" : "gray"}
                  onClick={() => setMood(m)}
                >
                  {m}
                </Button>
              ))}
            </HStack>
            <Input
              value={name} onChange={(e) => setName(e.target.value)}
              placeholder={t("mood.namePlaceholder") || "昵称（留空为匿名）"}
              maxLength={20} size="sm" bg={softBg}
            />
            <Textarea
              value={text} onChange={(e) => setText(e.target.value)}
              placeholder={t("mood.textPlaceholder") || "写下一句心情或心得…（最多 300 字）"}
              maxLength={300} minH="96px" resize="vertical" bg={softBg}
            />
            <HStack justify="space-between">
              <Text fontSize="xs" color={subColor}>{text.length}/300</Text>
              <Button size="sm" colorScheme="pink" leftIcon={<Sparkles size={14} />} onClick={() => void submit()} isLoading={submitting} isDisabled={!text.trim()}>
                {t("mood.submit") || "放进心境"}
              </Button>
            </HStack>
            {message && <Text fontSize="xs" color={error ? "red.400" : "green.400"}>{message}</Text>}
            {error && <Text fontSize="xs" color="red.400">{error}</Text>}
          </VStack>
        </Box>

        <HStack spacing={2} flexWrap="wrap">
          {latestByMood.map((x) => (
            <Box key={x.mood} px={3} py={1.5} borderRadius="full" border="1px solid" borderColor={border} bg={panelBg}>
              <Text fontSize="xs" color={subColor}>{x.mood} · {x.count}</Text>
            </Box>
          ))}
        </HStack>

        <VStack align="stretch" spacing={3}>
          {loading && posts.length === 0 ? (
            <VStack py={12} spacing={3}><Spinner /><Text fontSize="sm" color={subColor}>{t("mood.connecting") || "正在连接…"}</Text></VStack>
          ) : posts.length === 0 ? (
            <Box py={10} textAlign="center" border="1px dashed" borderColor={border} borderRadius="16px">
              <Text fontSize="sm" color={subColor}>{t("mood.empty") || "还没有人留下心情，来做第一个吧。"}</Text>
            </Box>
          ) : (
            posts.map((p) => (
              <Box key={p.id} bg={panelBg} border="1px solid" borderColor={border} borderRadius="14px" p={4}>
                <HStack justify="space-between" mb={2}>
                  <HStack spacing={2}>
                    <Text fontSize="sm" fontWeight="700" color={titleColor}>{p.name}</Text>
                    <Box px={2} py={0.5} borderRadius="full" bg="rgba(236,72,153,0.10)">
                      <Text fontSize="2xs" color="pink.400">{p.mood}</Text>
                    </Box>
                  </HStack>
                  <Text fontSize="2xs" color={subColor}>{formatTime(p.time)}</Text>
                </HStack>
                <Text fontSize="sm" color={titleColor} whiteSpace="pre-wrap" lineHeight="1.75">{p.text}</Text>
              </Box>
            ))
          )}
        </VStack>
      </VStack>
    </Box>
  );
}
