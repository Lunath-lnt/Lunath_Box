/**
 * 屏幕取色器：把主窗口所在显示器的画面冻结成 1:1 物理像素图，
 * 在图上移动光标即可读出任意像素的 HEX / RGB / HSL。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Tooltip, useColorModeValue, useToast } from "@chakra-ui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Camera, Copy, Eraser, Pipette } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface ScreenSnapshot {
  dataUrl: string;
  width: number;
  height: number;
  originX: number;
  originY: number;
  scalePercent: number;
  monitorCount: number;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

const ZOOM_GRID = 11;
const ZOOM_SIZE = 121;
const HISTORY_LIMIT = 12;

function toHex({ r, g, b }: RGB): string {
  const p = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
  return `#${p(r)}${p(g)}${p(b)}`;
}

function rgbToHsl({ r, g, b }: RGB): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: Math.round(l * 100) };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export default function ColorPickerPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");

  const [snap, setSnap] = useState<ScreenSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pixel, setPixel] = useState<RGB | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [history, setHistory] = useState<RGB[]>([]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const zoomRef = useRef<HTMLCanvasElement | null>(null);
  const dataRef = useRef<ImageData | null>(null);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  // 截屏 -> 解码 -> 画到 canvas -> 取像素数据
  const loadSnapshot = useCallback((shot: ScreenSnapshot) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const img = new Image();
    img.onload = () => {
      canvas.width = shot.width;
      canvas.height = shot.height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      try {
        dataRef.current = ctx.getImageData(0, 0, shot.width, shot.height);
      } catch (e) {
        console.error("read pixels failed:", e);
        dataRef.current = null;
      }
    };
    img.onerror = () => setError(t("colorPicker.decodeFailed"));
    img.src = shot.dataUrl;
  }, [t]);

  const capture = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const shot = await invoke<ScreenSnapshot>("capture_screen");
      setSnap(shot);
      setPixel(null);
      setPos(null);
      loadSnapshot(shot);
    } catch (err) {
      console.error("capture screen failed:", err);
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }, [loadSnapshot]);

  const readPixel = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const data = dataRef.current;
    const snapNow = snap;
    if (!canvas || !data || !snapNow) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.floor(((clientX - rect.left) / rect.width) * snapNow.width);
    const y = Math.floor(((clientY - rect.top) / rect.height) * snapNow.height);
    if (x < 0 || y < 0 || x >= snapNow.width || y >= snapNow.height) return;
    const i = (y * snapNow.width + x) * 4;
    setPixel({ r: data.data[i], g: data.data[i + 1], b: data.data[i + 2] });
    setPos({ x, y });

    const zoom = zoomRef.current;
    if (zoom) {
      zoom.width = ZOOM_SIZE;
      zoom.height = ZOOM_SIZE;
      const zctx = zoom.getContext("2d");
      if (zctx) {
        zctx.imageSmoothingEnabled = false;
        zctx.clearRect(0, 0, ZOOM_SIZE, ZOOM_SIZE);
        const half = Math.floor(ZOOM_GRID / 2);
        zctx.drawImage(
          canvas,
          x - half,
          y - half,
          ZOOM_GRID,
          ZOOM_GRID,
          0,
          0,
          ZOOM_SIZE,
          ZOOM_SIZE,
        );
        // 十字中心格就是当前取到的那个像素
        zctx.strokeStyle = "rgba(255,255,255,0.85)";
        zctx.lineWidth = 1;
        const cell = ZOOM_SIZE / ZOOM_GRID;
        zctx.strokeRect(half * cell + 0.5, half * cell + 0.5, cell, cell);
      }
    }
  }, [snap]);

  const copyText = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        toast({ title: t("colorPicker.copied"), status: "success", duration: 1200, isClosable: true });
      } catch (err) {
        console.error("copy failed:", err);
      }
    },
    [t, toast],
  );

  const pick = useCallback(() => {
    if (!pixel) return;
    copyText(toHex(pixel));
    setHistory((prev) => [pixel, ...prev.filter((p) => toHex(p) !== toHex(pixel))].slice(0, HISTORY_LIMIT));
  }, [pixel, copyText]);

  const clear = useCallback(() => {
    setSnap(null);
    setPixel(null);
    setPos(null);
    dataRef.current = null;
    setError(null);
  }, []);

  // 离开页面时释放像素数据（一张 2K 全屏图约 20MB）
  useEffect(() => () => { dataRef.current = null; }, []);

  const hex = pixel ? toHex(pixel) : "--";
  const rgbText = pixel ? `rgb(${pixel.r}, ${pixel.g}, ${pixel.b})` : "--";
  const hsl = pixel ? rgbToHsl(pixel) : null;
  const hslText = hsl ? `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)` : "--";

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={3} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <Pipette color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("colorPicker.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Button
              size="sm"
              leftIcon={<Camera size={14} />}
              colorScheme="blue"
              isLoading={busy}
              loadingText={t("colorPicker.capturing")}
              onClick={() => capture()}
            >
              {snap ? t("colorPicker.recapture") : t("colorPicker.capture")}
            </Button>
            {snap && (
              <Tooltip label={t("colorPicker.clear")}>
                <IconButton aria-label={t("colorPicker.clear")} icon={<Eraser size={16} />} variant="ghost" onClick={clear} />
              </Tooltip>
            )}
          </HStack>
        </HStack>

        {error && (
          <Text fontSize="sm" color="#E53E3E">
            {error}
          </Text>
        )}

        {!snap ? (
          <LiquidGlassCard p={8} textAlign="center">
            <VStack spacing={3}>
              <Pipette size={40} color={activeColor} />
              <Text color={subColor}>{t("colorPicker.emptyHint")}</Text>
              <Text fontSize="xs" color={subColor}>
                {t("colorPicker.captureNote")}
              </Text>
            </VStack>
          </LiquidGlassCard>
        ) : (
          <HStack align="start" spacing={3} flexWrap="wrap" gap={3}>
            <LiquidGlassCard p={2} flex={1} minW="min(20rem, 100%)">
              <Box
                position="relative"
                overflow="hidden"
                borderRadius="md"
                borderWidth="1px"
                borderColor={borderColor}
              >
                <canvas
                  ref={canvasRef}
                  style={{ width: "100%", display: "block", cursor: "crosshair" }}
                  onMouseMove={(e) => readPixel(e.clientX, e.clientY)}
                  onMouseLeave={() => setPixel(null)}
                  onClick={() => pick()}
                />
              </Box>
              <HStack justify="space-between" mt={2} flexWrap="wrap">
                <Text fontSize="xs" color={subColor}>
                  {t("colorPicker.imageSize")}: {snap.width} × {snap.height}
                  {pos ? `  |  X:${pos.x} Y:${pos.y}` : ""}
                </Text>
                <Text fontSize="xs" color={subColor}>
                  {t("colorPicker.monitor")}: {snap.monitorCount} · {snap.scalePercent}%
                </Text>
              </HStack>
            </LiquidGlassCard>

            <VStack spacing={3} w={{ base: "100%", lg: "300px" }} align="stretch" flexShrink={0}>
              <LiquidGlassCard p={3}>
                <VStack spacing={2} align="stretch">
                  <HStack spacing={2}>
                    <Box
                      w="2.75rem"
                      h="2.75rem"
                      borderRadius="md"
                      borderWidth="1px"
                      borderColor={borderColor}
                      bg={pixel ? hex : "transparent"}
                      flexShrink={0}
                    />
                    <canvas
                      ref={zoomRef}
                      style={{ width: "88px", height: "88px", imageRendering: "pixelated" }}
                    />
                    <Box flex={1} minW={0}>
                      <Text fontSize="xs" color={subColor}>
                        {t("colorPicker.zoomHint")}
                      </Text>
                    </Box>
                  </HStack>

                  {(["hex", "rgb", "hsl"] as const).map((mode) => {
                    const value = mode === "hex" ? hex : mode === "rgb" ? rgbText : hslText;
                    return (
                      <HStack key={mode} justify="space-between" spacing={2}>
                        <Text fontSize="xs" color={subColor} textTransform="uppercase" w="2.625rem" flexShrink={0}>
                          {t(`colorPicker.${mode}`)}
                        </Text>
                        <Text
                          flex={1}
                          minW={0}
                          fontSize="sm"
                          fontWeight="semibold"
                          color={mainTextColor}
                          style={{ fontVariantNumeric: "tabular-nums" }}
                          noOfLines={1}
                        >
                          {value}
                        </Text>
                        <IconButton
                          aria-label={t("colorPicker.copy")}
                          icon={<Copy size={13} />}
                          size="xs"
                          variant="ghost"
                          isDisabled={!pixel}
                          onClick={() => copyText(value)}
                        />
                      </HStack>
                    );
                  })}

                  <Button size="sm" variant="outline" borderColor={activeColor} color={activeColor} isDisabled={!pixel} onClick={pick}>
                    {t("colorPicker.pickAndCopy")}
                  </Button>
                </VStack>
              </LiquidGlassCard>

              <LiquidGlassCard p={3}>
                <VStack spacing={2} align="stretch">
                  <HStack justify="space-between">
                    <Text fontSize="xs" color={subColor}>
                      {t("colorPicker.history")}
                    </Text>
                    {history.length > 0 && (
                      <Button size="xs" variant="ghost" onClick={() => setHistory([])}>
                        {t("colorPicker.clearHistory")}
                      </Button>
                    )}
                  </HStack>
                  {history.length === 0 ? (
                    <Text fontSize="xs" color={subColor}>
                      {t("colorPicker.historyEmpty")}
                    </Text>
                  ) : (
                    <Box display="grid" gridTemplateColumns="repeat(6, 1fr)" gap={1.5}>
                      {history.map((c, i) => (
                        <Tooltip key={`${toHex(c)}-${i}`} label={toHex(c)}>
                          <Box
                            as="button"
                            h="1.625rem"
                            borderRadius="sm"
                            borderWidth="1px"
                            borderColor={borderColor}
                            bg={toHex(c)}
                            _hover={{ transform: "scale(1.08)" }}
                            transition="transform 0.12s ease"
                            onClick={() => copyText(toHex(c))}
                          />
                        </Tooltip>
                      ))}
                    </Box>
                  )}
                </VStack>
              </LiquidGlassCard>
            </VStack>
          </HStack>
        )}

        <Text fontSize="xs" color={subColor}>
          {t("colorPicker.footNote")}
        </Text>
      </VStack>
    </Box>
  );
}
