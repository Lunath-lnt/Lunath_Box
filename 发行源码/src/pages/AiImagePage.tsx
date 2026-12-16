/**
 * AI 生图（Agnes 国内版）。
 *
 * 左栏是提示词库：随包发一份内置兜底，进页面再拉管理端下发的 /config/ai_prompts.json，
 * 管理端可以增补条目、也可以整库换掉，并把功能开关和默认参数一起发下来。
 * 右栏是可以随手改的提示词与负向词，参数与密钥都在本机。生成结果直接显示，
 * 要留的一键存到截图页同一个目录。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Badge, Input, Textarea, Image, Spinner, useColorModeValue, useToast } from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Wand2, Save, Download, KeyRound, Sparkles, Shuffle } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";
import { store } from "@/lib/store";
import {
  AGNES_MODELS,
  AGNES_RATIOS,
  AGNES_SIZES,
  AGNES_SIZE_LABELS,
  AGNES_RATIO_LABELS,
  generateImage,
  listModels,
  toDataUrl,
  type GeneratedImage,
} from "@/lib/agnes";
import {
  addCallToday,
  bundledState,
  callsToday,
  loadPromptLibrary,
  type LibraryState,
  type PromptItem,
  type PromptLibrary,
} from "@/lib/ai-prompts";

const KEY_STORE = "agnes_api_key";
const FALLBACK = bundledState();

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

// negativeDefaults 的键是中文且由管理端维护，只能按类目 id 猜一个最贴近的
function guessNegativeKey(catId: string): string {
  if (catId.startsWith("wallpaper")) return "壁纸";
  if (catId === "character" || catId === "animal") return "人像";
  if (catId === "ui-icon" || catId === "sticker") return "图标与UI";
  if (catId === "product") return "产品";
  if (catId === "festival" || catId === "type") return "国风与书法";
  return "通用";
}

function negativeFor(lib: PromptLibrary, catId: string): string {
  const neg = lib.negativeDefaults || {};
  return neg[guessNegativeKey(catId)] || neg["通用"] || "";
}

// 管理端下发的档位要过一遍客户端白名单，不然 CustomSelect 会显示一个选项里没有的值
const inSizes = (v?: string): v is (typeof AGNES_SIZES)[number] => !!v && (AGNES_SIZES as readonly string[]).includes(v);
const inRatios = (v?: string): v is (typeof AGNES_RATIOS)[number] => !!v && (AGNES_RATIOS as readonly string[]).includes(v);

export default function AiImagePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const navPosition = useNavPosition();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const labelColor = useColorModeValue("gray.700", "#cccccc");
  const adaptiveTitle = useAdaptiveTextColor();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";
  const listHover = useColorModeValue("gray.100", "whiteAlpha.100");

  const [state, setState] = useState<LibraryState>(FALLBACK);
  const cats = state.lib.categories;
  const negatives = state.lib.negativeDefaults || {};
  const policy = state.policy;
  const enabled = policy.enabled !== false;
  const maxPerDay = Number(policy.maxPerDay) || 0;

  const [catIndex, setCatIndex] = useState(0);
  const [prompt, setPrompt] = useState(FALLBACK.lib.categories[0].items[0].prompt);
  const [negative, setNegative] = useState(FALLBACK.lib.negativeDefaults["通用"]);
  const [size, setSize] = useState(FALLBACK.lib.categories[0].items[0].size);
  const [ratio, setRatio] = useState(FALLBACK.lib.categories[0].items[0].ratio);
  const [model, setModel] = useState<string>(AGNES_MODELS[0]);
  const [models, setModels] = useState<string[]>([...AGNES_MODELS]);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{ path: string; size: number } | null>(null);
  const [result, setResult] = useState<GeneratedImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  // 管理端的默认值要盖在初始参数上，但不能盖掉用户已经动手改过的输入框
  const editedRef = useRef(false);

  const category = cats[Math.min(catIndex, cats.length - 1)];

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await store.get<string>(KEY_STORE).catch(() => null);
      const local = stored || localStorage.getItem(KEY_STORE) || "";
      setApiKey(local);
      const st = await loadPromptLibrary();
      if (cancelled || !st.online) return;
      setState(st);
      const p = st.policy || {};
      const list = await listModels(local || null);
      if (cancelled) return;
      setModels(list);
      const wantModel = p.defaultModel && list.includes(p.defaultModel) ? p.defaultModel : list[0] || AGNES_MODELS[0];
      if (!editedRef.current) {
        const baseSize = inSizes(p.defaultSize) ? p.defaultSize : "2K";
        const baseRatio = inRatios(p.defaultRatio) ? p.defaultRatio : "16:9";
        const flat: { item: PromptItem; index: number }[] = [];
        st.lib.categories.forEach((c, i) => (c.items || []).forEach((it) => flat.push({ item: it, index: i })));
        const hit = flat.find((x) => x.item.id === p.defaultPromptId) || flat[0];
        if (hit) {
          setCatIndex(hit.index);
          setPrompt(hit.item.prompt);
          // 条目自带的档位优先，管理端默认值兜底；两边都非法时用客户端白名单里的安全档
          setSize(inSizes(hit.item.size) ? hit.item.size : baseSize);
          setRatio(inRatios(hit.item.ratio) ? hit.item.ratio : baseRatio);
          setNegative(negativeFor(st.lib, st.lib.categories[hit.index].id));
        } else {
          setSize(baseSize);
          setRatio(baseRatio);
        }
        setModel(wantModel);
      } else if (!list.includes(model)) {
        setModel(wantModel);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickItem = useCallback((item: PromptItem) => {
    editedRef.current = true;
    setPrompt(item.prompt);
    setSize(item.size || "2K");
    setRatio(item.ratio || "16:9");
    setError(null);
    setNegative(negativeFor(state.lib, state.lib.categories[Math.min(catIndex, state.lib.categories.length - 1)].id));
  }, [catIndex, state.lib]);

  const randomPick = useCallback(() => {
    const flat = cats.flatMap((c, i) => (c.items || []).map((it) => ({ item: it, index: i })));
    if (!flat.length) return;
    const hit = flat[Math.floor(Math.random() * flat.length)];
    setCatIndex(hit.index);
    pickItem(hit.item);
  }, [cats, pickItem]);

  const run = useCallback(async () => {
    if (busyRef.current || !enabled) return;
    if (maxPerDay > 0 && callsToday() >= maxPerDay) {
      setError(t("aiImage.limitNotice", { n: maxPerDay }));
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setSaved(null);
    setResult(null);
    const full = negative.trim() ? `${prompt.trim()}\n\n避免出现：${negative.trim()}` : prompt.trim();
    try {
      const img = await generateImage(full, {
        model,
        size,
        ratio,
        apiKey: apiKey.trim() || null,
      });
      addCallToday();
      setResult(img);
      toast({
        title: t("aiImage.doneToast"),
        description: `${img.width}×${img.height} · ${(img.elapsed_ms / 1000).toFixed(1)}s`,
        status: "success",
        duration: 3500,
        isClosable: true,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [prompt, negative, model, size, ratio, apiKey, enabled, maxPerDay, toast, t]);

  const save = useCallback(async () => {
    if (!result) return;
    try {
      const res = await invoke<{ file_name: string; full_path: string; size_bytes: number }>("save_agnes_image", {
        imageBase64: result.image_base64,
        ext: result.mime.includes("jpeg") ? "jpg" : "png",
      });
      setSaved({ path: res.full_path, size: res.size_bytes });
    } catch (e) {
      setError(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
    }
  }, [result]);

  const persistKey = useCallback(async () => {
    const v = apiKey.trim();
    localStorage.setItem(KEY_STORE, v);
    await store.set(KEY_STORE, v).catch(() => {});
    await store.save().catch(() => {});
    const list = await listModels(v || null);
    setModels(list.length ? list : [...AGNES_MODELS]);
    toast({ title: t("aiImage.keySaved"), status: "success", duration: 2000, isClosable: true });
  }, [apiKey, toast, t]);

  const promptChars = useMemo(() => prompt.trim().length, [prompt]);
  const itemTotal = useMemo(() => cats.reduce((s, c) => s + (c.items || []).length, 0), [cats]);
  const pitfallsText = useMemo(() => {
    const p = category?.pitfalls;
    return Array.isArray(p) ? p.join("\n\n") : p || "";
  }, [category]);

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <Wand2 color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("aiImage.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2} wrap="wrap">
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={apiKey.trim() ? "green" : "orange"}>
              {apiKey.trim() ? t("aiImage.keyReady") : t("aiImage.keyMissing")}
            </Badge>
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={state.online ? "purple" : "gray"}>
              {t(state.online ? "aiImage.libFromAdmin" : "aiImage.libBuiltin")}
            </Badge>
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme="blue">
              {t("aiImage.libBadge", { n: itemTotal })}
            </Badge>
          </HStack>
        </HStack>
        <Text fontSize="sm" color={subColor} px={1}>
          {t("aiImage.desc")}
        </Text>
        {!enabled && (
          <Box bg={listHover} borderRadius="md" px={3} py={2}>
            <Text fontSize="xs" color={subColor}>
              {t("aiImage.disabledNotice")}
            </Text>
          </Box>
        )}

        <HStack align="start" spacing={4} flex={1} wrap="wrap" style={{ alignItems: "flex-start" }}>
          {/* 左：提示词库（内置兜底 + 管理端下发覆盖） */}
          <LiquidGlassCard p={4} flex="1 1 320px" minW="min(17.5rem, 100%)">
            <VStack align="stretch" spacing={3}>
              <HStack justify="space-between">
                <Text fontSize="sm" fontWeight="semibold" color={labelColor}>
                  {t("aiImage.library")}
                </Text>
                <Button size="xs" variant="ghost" leftIcon={<Shuffle size={13} />} onClick={randomPick}>
                  {t("aiImage.random")}
                </Button>
              </HStack>
              <HStack spacing={1} wrap="wrap">
                {cats.map((c, i) => (
                  <Box
                    key={c.id}
                    as="button"
                    px={2}
                    py={1}
                    mr={1}
                    mb={1}
                    borderRadius="full"
                    fontSize="xs"
                    cursor="pointer"
                    bg={i === catIndex ? activeColor : "transparent"}
                    color={i === catIndex ? "#ffffff" : labelColor}
                    border="1px solid"
                    borderColor={i === catIndex ? "transparent" : listHover}
                    onClick={() => setCatIndex(i)}
                  >
                    {c.name}
                  </Box>
                ))}
              </HStack>
              <Text fontSize="xs" color={subColor}>
                {category.desc}
              </Text>
              <VStack align="stretch" spacing={1} maxH="min(20rem, 60vh)" overflowY="auto">
                {(category.items || []).map((item) => (
                  <Box
                    key={item.id}
                    as="button"
                    textAlign="left"
                    px={3}
                    py={2}
                    borderRadius="md"
                    _hover={{ bg: listHover }}
                    onClick={() => pickItem(item)}
                  >
                    <Text fontSize="sm" color={labelColor} fontWeight="medium">
                      {item.name}
                    </Text>
                    <Text fontSize="xs" color={subColor} noOfLines={2}>
                      {item.prompt}
                    </Text>
                  </Box>
                ))}
              </VStack>
              {pitfallsText && (
                <Box bg={listHover} borderRadius="md" p={3}>
                  <Text fontSize="xs" color={subColor} whiteSpace="pre-wrap">
                    {pitfallsText}
                  </Text>
                </Box>
              )}
            </VStack>
          </LiquidGlassCard>

          {/* 右：编辑与出图 */}
          <VStack align="stretch" spacing={4} flex="1 1 380px" minW="min(20rem, 100%)">
            <LiquidGlassCard p={4}>
              <VStack align="stretch" spacing={3}>
                <HStack justify="space-between">
                  <Text fontSize="xs" color={labelColor}>
                    {t("aiImage.prompt")}
                  </Text>
                  <Text fontSize="xs" color={subColor}>
                    {promptChars} / 1500
                  </Text>
                </HStack>
                <Textarea
                  value={prompt}
                  onChange={(e) => {
                    editedRef.current = true;
                    setPrompt(e.target.value);
                  }}
                  minH="9.375rem"
                  fontSize="sm"
                  borderColor="rgba(128,128,128,0.28)"
                />
                <Text fontSize="xs" color={subColor}>
                  {t("aiImage.slotHint")}
                </Text>
                <Text fontSize="xs" color={labelColor}>
                  {t("aiImage.negative")}
                </Text>
                <Input
                  value={negative}
                  onChange={(e) => {
                    editedRef.current = true;
                    setNegative(e.target.value);
                  }}
                  fontSize="sm"
                  borderColor="rgba(128,128,128,0.28)"
                />
                <HStack spacing={3} wrap="wrap">
                  <Box>
                    <Text fontSize="xs" color={labelColor} mb={1}>
                      {t("aiImage.size")}
                    </Text>
                    <CustomSelect
                      value={size}
                      onChange={(v) => {
                        editedRef.current = true;
                        setSize(v);
                      }}
                      options={AGNES_SIZES.map((s) => ({ value: s, label: AGNES_SIZE_LABELS[s] || s }))}
                      width="min(8.125rem, 100%)"
                    />
                  </Box>
                  <Box>
                    <Text fontSize="xs" color={labelColor} mb={1}>
                      {t("aiImage.ratio")}
                    </Text>
                    <CustomSelect
                      value={ratio}
                      onChange={(v) => {
                        editedRef.current = true;
                        setRatio(v);
                      }}
                      options={AGNES_RATIOS.map((r) => ({ value: r, label: AGNES_RATIO_LABELS[r] || r }))}
                      width="min(8.125rem, 100%)"
                    />
                  </Box>
                  <Box>
                    <Text fontSize="xs" color={labelColor} mb={1}>
                      {t("aiImage.model")}
                    </Text>
                    <CustomSelect
                      value={model}
                      onChange={(v) => {
                        editedRef.current = true;
                        setModel(v);
                      }}
                      options={models.map((m) => ({ value: m, label: m }))}
                      width="min(13.125rem, 100%)"
                    />
                  </Box>
                </HStack>
                <HStack spacing={2}>
                  <Button
                    colorScheme="blue"
                    onClick={run}
                    isLoading={busy}
                    isDisabled={!enabled}
                    loadingText={t("aiImage.generating")}
                    minW="min(9.375rem, 100%)"
                  >
                    <HStack spacing={2}>
                      <Sparkles size={16} />
                      <Text>{t("aiImage.generate")}</Text>
                    </HStack>
                  </Button>
                  <Button variant="outline" leftIcon={<KeyRound size={15} />} onClick={() => setShowKey((v) => !v)}>
                    {t("aiImage.key")}
                  </Button>
                </HStack>
                {showKey && (
                  <HStack spacing={2}>
                    <Input
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={t("aiImage.keyPlaceholder")}
                      size="sm"
                    />
                    <Button size="sm" variant="outline" onClick={persistKey}>
                      {t("aiImage.saveKey")}
                    </Button>
                  </HStack>
                )}
                {showKey && (
                  <Text fontSize="xs" color={subColor}>
                    {t("aiImage.keyNote")}
                  </Text>
                )}
              </VStack>
            </LiquidGlassCard>

            <LiquidGlassCard p={4} minH="16.25rem">
              {busy && (
                <VStack spacing={3} py={8}>
                  <Spinner size="lg" color={activeColor} />
                  <Text fontSize="sm" color={subColor}>
                    {t("aiImage.waiting")}
                  </Text>
                </VStack>
              )}
              {!busy && result && (
                <VStack align="stretch" spacing={3}>
                  <Image
                    src={toDataUrl(result)}
                    alt={t("aiImage.resultAlt")}
                    borderRadius="md"
                    w="100%"
                    fit="contain"
                    maxH="min(26.25rem, 70vh)"
                  />
                  <HStack spacing={4} wrap="wrap">
                    <Text fontSize="xs" color={subColor}>
                      {result.width}×{result.height}
                    </Text>
                    <Text fontSize="xs" color={subColor}>
                      {result.model}
                    </Text>
                    <Text fontSize="xs" color={subColor}>
                      {result.size} / {result.ratio}
                    </Text>
                    <Text fontSize="xs" color={subColor}>
                      {(result.elapsed_ms / 1000).toFixed(1)}s
                    </Text>
                    <Text fontSize="xs" color={subColor}>
                      {t("aiImage.source", { from: result.source })}
                    </Text>
                  </HStack>
                  <HStack spacing={2}>
                    <Button size="sm" variant="outline" leftIcon={<Save size={14} />} onClick={save}>
                      {t("aiImage.save")}
                    </Button>
                  </HStack>
                  {saved && (
                    <Text fontSize="xs" color={subColor} wordBreak="break-all">
                      <Download size={12} style={{ display: "inline" }} /> {saved.path}{t("common.parenOpen")}{formatBytes(saved.size)}{t("common.parenClose")}
                    </Text>
                  )}
                </VStack>
              )}
              {!busy && !result && !error && (
                <VStack spacing={2} py={10} align="center">
                  <Wand2 size={26} color="rgba(128,128,128,0.45)" />
                  <Text fontSize="sm" color={subColor}>
                    {t("aiImage.empty")}
                  </Text>
                </VStack>
              )}
              {!busy && error && (
                <VStack align="stretch" spacing={2}>
                  <Text fontSize="sm" color="#E53E3E">
                    {error}
                  </Text>
                  <Text fontSize="xs" color={subColor}>
                    {t("aiImage.errorHint")}
                  </Text>
                </VStack>
              )}
            </LiquidGlassCard>
          </VStack>
        </HStack>
      </VStack>
    </Box>
  );
}
