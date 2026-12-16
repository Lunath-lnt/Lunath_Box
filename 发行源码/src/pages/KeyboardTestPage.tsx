import { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  Button,
  Flex,
  Heading,
  HStack,
  SimpleGrid,
  Switch,
  Text,
  useColorModeValue,
  VStack,
} from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Layers, RotateCcw } from "lucide-react";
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

/* ---------------- 键盘测试：ANSI 104 布局 ---------------- */

type KeyDef = { code: string; label: string; w?: number };

const KB_ROWS: KeyDef[][] = [
  [
    { code: "Escape", label: "Esc", w: 2 },
    ...Array.from({ length: 12 }, (_, i) => ({ code: `F${i + 1}`, label: `F${i + 1}`, w: 2 })),
  ],
  [
    { code: "Backquote", label: "`", w: 2 },
    ...["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"].map((d) => ({ code: `Digit${d}`, label: d })),
    { code: "Minus", label: "-" }, { code: "Equal", label: "=" },
    { code: "Backspace", label: "Backspace", w: 4 },
  ],
  [
    { code: "Tab", label: "Tab", w: 3 },
    ..."QWERTYUIOP".split("").map((c) => ({ code: `Key${c}`, label: c })),
    { code: "BracketLeft", label: "[" }, { code: "BracketRight", label: "]" }, { code: "Backslash", label: "\\", w: 3 },
  ],
  [
    { code: "CapsLock", label: "Caps", w: 4 },
    ..."ASDFGHJKL".split("").map((c) => ({ code: `Key${c}`, label: c })),
    { code: "Semicolon", label: ";" }, { code: "Quote", label: "'" },
    { code: "Enter", label: "Enter", w: 5 },
  ],
  [
    { code: "ShiftLeft", label: "Shift", w: 5 },
    ..."ZXCVBNM".split("").map((c) => ({ code: `Key${c}`, label: c })),
    { code: "Comma", label: "," }, { code: "Period", label: "." }, { code: "Slash", label: "/" },
    { code: "ShiftRight", label: "Shift", w: 6 },
  ],
  [
    { code: "ControlLeft", label: "Ctrl", w: 3 }, { code: "MetaLeft", label: "Win", w: 3 },
    { code: "AltLeft", label: "Alt", w: 3 }, { code: "Space", label: "Space", w: 16 },
    { code: "AltRight", label: "Alt", w: 3 }, { code: "MetaRight", label: "Win", w: 3 },
    { code: "ContextMenu", label: "Menu", w: 3 }, { code: "ControlRight", label: "Ctrl", w: 3 },
  ],
];

const NAV_KEYS: KeyDef[][] = [
  [{ code: "PrintScreen", label: "PrtSc" }, { code: "ScrollLock", label: "ScrLk" }, { code: "Pause", label: "Pause" }],
  [{ code: "Insert", label: "Ins" }, { code: "Home", label: "Home" }, { code: "PageUp", label: "PgUp" }],
  [{ code: "Delete", label: "Del" }, { code: "End", label: "End" }, { code: "PageDown", label: "PgDn" }],
  [{ code: "ArrowUp", label: "↑" }],
  [{ code: "ArrowLeft", label: "←" }, { code: "ArrowDown", label: "↓" }, { code: "ArrowRight", label: "→" }],
];

const MOUSE_BUTTONS = [
  { id: 0, key: "left" },
  { id: 1, key: "middle" },
  { id: 2, key: "right" },
  { id: 3, key: "back" },
  { id: 4, key: "forward" },
] as const;

function KeyboardTestPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { config } = useThemeColor();
  const adaptiveTitle = useAdaptiveTextColor();

  const cardBg = useColorModeValue("whiteAlpha.800", "blackAlpha.400");
  const keyBg = useColorModeValue("gray.100", "whiteAlpha.200");
  const keyBorder = useColorModeValue("gray.300", "whiteAlpha.300");
  const subColor = useColorModeValue("gray.500", "gray.400");

  const [pressed, setPressed] = useState<Set<string>>(new Set());
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [lastKey, setLastKey] = useState<string>("");
  const [mouseCounts, setMouseCounts] = useState<Record<number, number>>({});
  const [dblMs, setDblMs] = useState<number | null>(null);
  const [wheel, setWheel] = useState({ up: 0, down: 0 });
  const lastClickAt = useRef<Record<number, number>>({});

  const resetAll = () => {
    setCounts({});
    setMouseCounts({});
    setDblMs(null);
    setWheel({ up: 0, down: 0 });
    lastClickAt.current = {};
  };

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      e.preventDefault();
      setPressed((prev) => {
        const next = new Set(prev);
        next.add(e.code);
        return next;
      });
      setCounts((prev) => ({ ...prev, [e.code]: (prev[e.code] ?? 0) + 1 }));
      setLastKey(e.code);
    };
    const up = (e: KeyboardEvent) => {
      e.preventDefault();
      setPressed((prev) => {
        const next = new Set(prev);
        next.delete(e.code);
        return next;
      });
    };
    const mdown = (e: MouseEvent) => {
      setMouseCounts((prev) => ({ ...prev, [e.button]: (prev[e.button] ?? 0) + 1 }));
      const now = performance.now();
      const last = lastClickAt.current[e.button];
      if (last !== undefined && now - last <= 800) setDblMs(Math.round(now - last));
      lastClickAt.current[e.button] = now;
    };
    const whl = (e: WheelEvent) => {
      setWheel((prev) => (e.deltaY < 0 ? { ...prev, up: prev.up + 1 } : { ...prev, down: prev.down + 1 }));
    };
    const ctx = (e: MouseEvent) => e.preventDefault();
    const clearPressed = () => {
      setPressed(() => new Set());
    };
    const onVisibility = () => {
      if (document.hidden) clearPressed();
    };
    const onFocusOut = (e: FocusEvent) => {
      if (!e.relatedTarget) clearPressed();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("mousedown", mdown);
    window.addEventListener("wheel", whl, { passive: true });
    window.addEventListener("contextmenu", ctx);
    window.addEventListener("blur", clearPressed);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focusout", onFocusOut);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("mousedown", mdown);
      window.removeEventListener("wheel", whl);
      window.removeEventListener("contextmenu", ctx);
      window.removeEventListener("blur", clearPressed);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  const Key = useCallback(
    ({ def }: { def: KeyDef }) => {
      const isDown = pressed.has(def.code);
      const n = counts[def.code] ?? 0;
      return (
        <Box
          minH="38px"
          flex={`${def.w ?? 1} 1 0`}
          px={1}
          borderRadius="6px"
          border="1px solid"
          borderColor={isDown ? config.primaryColor : keyBorder}
          bg={isDown ? config.primaryColor : (n > 0 ? keyBg : cardBg)}
          color={isDown ? "#ffffff" : adaptiveTitle.text}
          display="flex"
          flexDirection="column"
          alignItems="center"
          justifyContent="center"
          transition="background 60ms"
          userSelect="none"
        >
          <Text fontSize="0.625rem" noOfLines={1}>{def.label}</Text>
          {n > 0 && <Text fontSize="0.5625rem" opacity={0.85} sx={{ fontVariantNumeric: "tabular-nums" }}>{n}</Text>}
        </Box>
      );
    },
    [pressed, counts, config.primaryColor, keyBg, keyBorder, cardBg, adaptiveTitle.text],
  );

  const dblVerdict =
    dblMs === null ? "--" : dblMs <= 120 ? t("keyboardTest.dblFast") : dblMs <= 250 ? t("keyboardTest.dblNormal") : t("keyboardTest.dblSlow");

  return (
    <Box pt={8} pb={10}>
      <Flex mb={6} align="center" gap={3}>
        <Button size="sm" variant="ghost" leftIcon={<ArrowLeft size={16} />} onClick={() => navigate(-1)}>
          {t("common.back")}
        </Button>
        <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
          {t("keyboardTest.title")}
        </Heading>
        <Box flex={1} />
        <Button
          size="sm"
          leftIcon={<Layers size={16} />}
          variant="outline"
          onClick={() => navigate("/key-rollover")}
        >
          {t("keyboardTest.rolloverEntry")}
        </Button>
      </Flex>

      <VStack spacing={6} align="stretch">
        <Box bg={cardBg} borderRadius="12px" p={5} border="1px solid" borderColor={keyBorder}>
          <Flex justify="space-between" mb={4} wrap="wrap" gap={2}>
            <Text fontSize="md" fontWeight="bold" color={adaptiveTitle.text}>{t("keyboardTest.keyboardTab")}</Text>
            <HStack spacing={4}>
              <Text fontSize="xs" color={subColor}>
                {t("keyboardTest.lastKey")}: {lastKey || "--"}
              </Text>
              <Button size="xs" leftIcon={<RotateCcw size={12} />} variant="ghost" onClick={resetAll}>
                {t("keyboardTest.reset")}
              </Button>
            </HStack>
          </Flex>
          <VStack spacing={1.5} align="stretch">
            {KB_ROWS.map((row, i) => (
              <Flex key={i} gap={1.5}>
                {row.map((k) => <Key key={k.code} def={k} />)}
              </Flex>
            ))}
            <Flex gap={6} mt={3} justify="center">
              <VStack spacing={1.5}>
                {NAV_KEYS.slice(0, 3).map((row, i) => (
                  <Flex key={i} gap={1.5}>{row.map((k) => <Key key={k.code} def={k} />)}</Flex>
                ))}
              </VStack>
              <VStack spacing={1.5}>
                {NAV_KEYS.slice(3).map((row, i) => (
                  <Flex key={i} gap={1.5}>{row.map((k) => <Key key={k.code} def={k} />)}</Flex>
                ))}
              </VStack>
            </Flex>
          </VStack>
          <Text fontSize="xs" color={subColor} mt={3}>{t("keyboardTest.stuckHint")}</Text>
        </Box>

        <Box bg={cardBg} borderRadius="12px" p={5} border="1px solid" borderColor={keyBorder}>
          <Text fontSize="md" fontWeight="bold" color={adaptiveTitle.text} mb={4}>{t("keyboardTest.mouseTab")}</Text>
          <SimpleGrid columns={{ base: 2, md: 3 }} spacing={4}>
            {MOUSE_BUTTONS.map((b) => (
              <Box key={b.id} borderRadius="10px" border="1px solid" borderColor={keyBorder} p={3} textAlign="center">
                <Text fontSize="sm" color={subColor}>{t(`keyboardTest.btn_${b.key}`)}</Text>
                <Text fontSize="2xl" fontWeight="bold" color={adaptiveTitle.text} sx={{ fontVariantNumeric: "tabular-nums" }}>
                  {mouseCounts[b.id] ?? 0}
                </Text>
              </Box>
            ))}
            <Box borderRadius="10px" border="1px solid" borderColor={keyBorder} p={3} textAlign="center">
              <Text fontSize="sm" color={subColor}>{t("keyboardTest.wheel")}</Text>
              <Text fontSize="2xl" fontWeight="bold" color={adaptiveTitle.text} sx={{ fontVariantNumeric: "tabular-nums" }}>
                ↑{wheel.up} ↓{wheel.down}
              </Text>
            </Box>
            <Box borderRadius="10px" border="1px solid" borderColor={keyBorder} p={3} textAlign="center">
              <Text fontSize="sm" color={subColor}>{t("keyboardTest.dblTitle")}</Text>
              <Text fontSize="2xl" fontWeight="bold" color={adaptiveTitle.text} sx={{ fontVariantNumeric: "tabular-nums" }}>
                {dblMs === null ? "--" : `${dblMs}ms`}
              </Text>
              <Text fontSize="xs" color={subColor}>{dblVerdict}</Text>
            </Box>
          </SimpleGrid>
          <Text fontSize="xs" color={subColor} mt={3}>{t("keyboardTest.mouseHint")}</Text>
        </Box>
      </VStack>
    </Box>
  );
}

export default KeyboardTestPage;
