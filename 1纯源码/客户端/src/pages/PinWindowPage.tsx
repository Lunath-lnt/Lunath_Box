/**
 * 窗口置顶：把任意可见窗口钉在最前面（HWND_TOPMOST），或取消置顶。
 * 只改窗口层级，不动窗口内容，也不模拟键盘鼠标。
 */
import { Box, Text, Heading, VStack, HStack, IconButton, Button, Input, Switch, Badge, useColorModeValue } from "@chakra-ui/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Pin, RefreshCw } from "lucide-react";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useNavigate } from "react-router-dom";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { useNavPosition } from "@/components/ui/main-layout";

interface DesktopWindow {
  hwnd: number;
  title: string;
  topmost: boolean;
  minimized: boolean;
}

export default function PinWindowPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getActiveColor } = useThemeColor();

  const activeColor = getActiveColor();
  const subColor = useColorModeValue("gray.500", "#888888");
  const mainTextColor = useColorModeValue("#000000", "#ffffff");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const rowBg = useColorModeValue("whiteAlpha.50", "whiteAlpha.100");

  const [windows, setWindows] = useState<DesktopWindow[]>([]);
  const [keyword, setKeyword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyHwnd, setBusyHwnd] = useState<number | null>(null);

  const adaptiveTitle = useAdaptiveTextColor();
  const navPosition = useNavPosition();
  const fillMinH = navPosition === "top" ? "calc(100vh - 152px)" : "calc(100vh - 88px)";

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setWindows(await invoke<DesktopWindow[]>("list_desktop_windows"));
    } catch (err) {
      console.error("list desktop windows failed:", err);
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const toggle = useCallback(
    async (win: DesktopWindow, topmost: boolean) => {
      setBusyHwnd(win.hwnd);
      setError(null);
      try {
        await invoke("set_window_topmost", { hwnd: win.hwnd, topmost });
        setWindows((prev) => prev.map((w) => (w.hwnd === win.hwnd ? { ...w, topmost } : w)));
      } catch (err) {
        console.error("set window topmost failed:", err);
        setError(String(err));
        // 窗口可能已经关闭：刷新列表把失效项清掉
        refresh();
      } finally {
        setBusyHwnd(null);
      }
    },
    [refresh]
  );

  const pinnedCount = useMemo(() => windows.filter((w) => w.topmost).length, [windows]);
  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return windows;
    return windows.filter((w) => w.title.toLowerCase().includes(kw));
  }, [windows, keyword]);

  return (
    <Box pt={2} minH={fillMinH} display="flex" flexDirection="column">
      <VStack align="stretch" spacing={4} flex={1}>
        <HStack justify="space-between" align="center" flexWrap="wrap">
          <HStack spacing={3}>
            <IconButton aria-label="back" icon={<ArrowLeft size={20} />} variant="ghost" onClick={() => navigate(-1)} />
            <HStack spacing={2}>
              <Pin color={activeColor} />
              <Heading size="lg" color={adaptiveTitle.text} textShadow={adaptiveTitle.shadow}>
                {t("pinWindow.title")}
              </Heading>
            </HStack>
          </HStack>
          <HStack spacing={2}>
            <Badge px={2} py={0.5} borderRadius="full" fontSize="xs" colorScheme={pinnedCount > 0 ? "green" : "gray"}>
              {t("pinWindow.pinnedCount", { n: pinnedCount })}
            </Badge>
            <Button size="sm" variant="outline" leftIcon={<RefreshCw size={13} />} isLoading={loading} onClick={refresh}>
              {t("pinWindow.refresh")}
            </Button>
          </HStack>
        </HStack>

        {error && (
          <Text fontSize="sm" color="#E53E3E">
            {error}
          </Text>
        )}

        <Input
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder={t("pinWindow.searchPlaceholder")}
          size="sm"
          borderRadius="lg"
          border="1px solid"
          borderColor={borderColor}
          bg={rowBg}
        />

        <LiquidGlassCard p={3} flex={1}>
          {filtered.length === 0 ? (
            <Text fontSize="sm" color={subColor}>
              {windows.length === 0 ? t("pinWindow.empty") : t("pinWindow.noMatch")}
            </Text>
          ) : (
            <VStack align="stretch" spacing={2} maxH="100%" overflowY="auto">
              {filtered.map((win) => (
                <HStack
                  key={win.hwnd}
                  justify="space-between"
                  spacing={3}
                  p={2.5}
                  borderRadius="lg"
                  border="1px solid"
                  borderColor={win.topmost ? activeColor : borderColor}
                  bg={rowBg}
                >
                  <VStack spacing={0} align="start" flex={1} minW={0}>
                    <HStack spacing={2}>
                      <Text fontSize="sm" fontWeight="medium" color={mainTextColor} noOfLines={1} title={win.title}>
                        {win.title}
                      </Text>
                      {win.minimized && (
                        <Badge size="sm" colorScheme="gray" variant="subtle">
                          {t("pinWindow.minimized")}
                        </Badge>
                      )}
                    </HStack>
                    <Text fontSize="xs" color={subColor}>
                      {win.topmost ? t("pinWindow.onTop") : t("pinWindow.normal")}
                    </Text>
                  </VStack>
                  <Switch
                    size="sm"
                    isChecked={win.topmost}
                    isDisabled={busyHwnd === win.hwnd}
                    colorScheme="blue"
                    onChange={(e) => toggle(win, e.target.checked)}
                  />
                </HStack>
              ))}
            </VStack>
          )}
        </LiquidGlassCard>

        <Text fontSize="xs" color={subColor}>
          {t("pinWindow.note")}
        </Text>
      </VStack>
    </Box>
  );
}
