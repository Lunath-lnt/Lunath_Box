import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Camera, Copy, Eraser, ScanText } from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
  Box,
  Button,
  Heading,
  HStack,
  IconButton,
  Text,
  Textarea,
  Tooltip,
  useColorModeValue,
  useToast,
  VStack,
} from "@chakra-ui/react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";

interface ScreenSnapshot {
  dataUrl: string;
  width: number;
  height: number;
  originX: number;
  originY: number;
  scalePercent: number;
  monitorCount: number;
}

interface OcrOutcome {
  text: string;
  lang: string;
}

interface DragState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

function normRect(d: DragState) {
  return {
    x: Math.min(d.startX, d.curX),
    y: Math.min(d.startY, d.curY),
    w: Math.abs(d.curX - d.startX),
    h: Math.abs(d.curY - d.startY),
  };
}

export default function OcrPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();
  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "gray.400");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");

  const [snap, setSnap] = useState<ScreenSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<OcrOutcome | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const fillMinH = "calc(100vh - 152px)";

  const drawSelection = useCallback((canvas: HTMLCanvasElement, d: DragState | null) => {
    const img = imgRef.current;
    if (!img) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);
    if (d) {
      const r = normRect(d);
      ctx.fillStyle = "rgba(59,130,246,0.15)";
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = "rgba(59,130,246,0.95)";
      ctx.lineWidth = Math.max(2, Math.round(canvas.width / 800));
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
  }, []);

  // 截屏 -> 解码 -> 画到 canvas，坐标换算与取色器同一套口径
  const loadSnapshot = useCallback((shot: ScreenSnapshot) => {
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = shot.width;
        canvas.height = shot.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          drawSelection(canvas, null);
        }
      }
    };
    img.onerror = () => setError(t("ocr.decodeFailed"));
    img.src = shot.dataUrl;
  }, [t, drawSelection]);

  const capture = useCallback(async () => {
    setBusy(true);
    setError(null);
    setOutcome(null);
    setDrag(null);
    try {
      const shot = await invoke<ScreenSnapshot>("capture_screen");
      setSnap(shot);
      loadSnapshot(shot);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }, [loadSnapshot]);

  const toPhysical = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      const snapNow = snap;
      if (!canvas || !snapNow) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const x = Math.round(((clientX - rect.left) / rect.width) * snapNow.width);
      const y = Math.round(((clientY - rect.top) / rect.height) * snapNow.height);
      return {
        x: Math.max(0, Math.min(x, snapNow.width - 1)),
        y: Math.max(0, Math.min(y, snapNow.height - 1)),
      };
    },
    [snap],
  );

  const onDown = useCallback(
    (clientX: number, clientY: number) => {
      const p = toPhysical(clientX, clientY);
      if (!p) return;
      setDrag({ startX: p.x, startY: p.y, curX: p.x, curY: p.y });
    },
    [toPhysical],
  );

  const onMove = useCallback(
    (clientX: number, clientY: number) => {
      setDrag((prev) => {
        if (!prev) return prev;
        const p = toPhysical(clientX, clientY);
        if (!p) return prev;
        return { ...prev, curX: p.x, curY: p.y };
      });
    },
    [toPhysical],
  );

  // 拉框过程中重画选区
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas && imgRef.current) {
      drawSelection(canvas, drag);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag]);

  const recognize = useCallback(async () => {
    const snapNow = snap;
    if (!snapNow) return;
    const r = drag ? normRect(drag) : { x: 0, y: 0, w: snapNow.width, h: snapNow.height };
    if (r.w < 8 || r.h < 8) {
      toast({ title: t("ocr.tooSmall"), status: "warning", duration: 1500, isClosable: true });
      return;
    }
    setRecognizing(true);
    setError(null);
    try {
      const res = await invoke<OcrOutcome>("ocr_recognize", {
        dataUrl: snapNow.dataUrl,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
      });
      setOutcome(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setRecognizing(false);
    }
  }, [snap, drag, t, toast]);

  const copyText = useCallback(async () => {
    if (!outcome?.text) return;
    try {
      await navigator.clipboard.writeText(outcome.text);
      toast({ title: t("ocr.copied"), status: "success", duration: 1200, isClosable: true });
    } catch {
      // 剪贴板被拒时静默，文字已在界面上可手动选择
    }
  }, [outcome, t, toast]);

  const clear = useCallback(() => {
    setSnap(null);
    setOutcome(null);
    setDrag(null);
    setError(null);
    imgRef.current = null;
  }, []);

  useEffect(() => () => { imgRef.current = null; }, []);

  const hasRect = drag ? normRect(drag).w >= 8 && normRect(drag).h >= 8 : false;

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={3} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <ScanText color={activeColor} />
              <Heading size="lg">{t("ocr.title")}</Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Button
              size="sm"
              leftIcon={<Camera size={14} />}
              colorScheme="blue"
              isLoading={busy}
              loadingText={t("ocr.capturing")}
              onClick={() => capture()}
            >
              {snap ? t("ocr.recapture") : t("ocr.capture")}
            </Button>
            {snap && (
              <Button
                size="sm"
                leftIcon={<ScanText size={14} />}
                colorScheme="green"
                isLoading={recognizing}
                loadingText={t("ocr.recognizing")}
                onClick={() => recognize()}
              >
                {t("ocr.recognize")}
              </Button>
            )}
            {snap && (
              <Tooltip label={t("ocr.clear")}>
                <IconButton aria-label={t("ocr.clear")} icon={<Eraser size={16} />} variant="ghost" onClick={clear} />
              </Tooltip>
            )}
          </HStack>
        </HStack>

        {error && (
          <Text fontSize="sm" color="#E53E3E" whiteSpace="pre-wrap">
            {error}
          </Text>
        )}

        {snap && (
          <Text fontSize="sm" color={subColor}>
            {t("ocr.hint")}
          </Text>
        )}

        {!snap ? (
          <LiquidGlassCard p={8} textAlign="center">
            <VStack spacing={3}>
              <ScanText size={40} color={activeColor} />
              <Text color={subColor}>{t("ocr.emptyTip")}</Text>
              <Button colorScheme="blue" leftIcon={<Camera size={14} />} isLoading={busy} onClick={() => capture()}>
                {t("ocr.capture")}
              </Button>
            </VStack>
          </LiquidGlassCard>
        ) : (
          <Box
            borderWidth="1px"
            borderColor={borderColor}
            borderRadius="lg"
            overflow="hidden"
            onMouseDown={(e) => {
              e.preventDefault();
              onDown(e.clientX, e.clientY);
            }}
            onMouseMove={(e) => {
              if (drag) onMove(e.clientX, e.clientY);
            }}
            onMouseUp={(e) => {
              if (drag) onMove(e.clientX, e.clientY);
            }}
            sx={{ cursor: "crosshair", userSelect: "none" }}
          >
            <canvas ref={canvasRef} style={{ width: "100%", display: "block" }} />
          </Box>
        )}

        {snap && (
          <LiquidGlassCard p={4}>
            <VStack align="stretch" spacing={3}>
              <HStack justify="space-between">
                <Text fontWeight="semibold">{t("ocr.resultTitle")}</Text>
                <HStack spacing={2}>
                  {outcome?.lang && (
                    <Text fontSize="sm" color={subColor}>
                      {t("ocr.langLabel")} {outcome.lang}
                    </Text>
                  )}
                  <Button size="sm" variant="outline" leftIcon={<Copy size={14} />} onClick={() => copyText()} isDisabled={!outcome?.text}>
                    {t("ocr.copy")}
                  </Button>
                </HStack>
              </HStack>
              <Textarea
                value={outcome?.text || ""}
                readOnly
                minH="180px"
                fontSize="sm"
                placeholder={t("ocr.resultPlaceholder")}
              />
            </VStack>
          </LiquidGlassCard>
        )}
      </VStack>
    </Box>
  );
}
