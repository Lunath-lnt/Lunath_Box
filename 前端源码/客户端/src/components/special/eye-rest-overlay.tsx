import { useEffect, useRef, useState } from "react";
import { Box, Button, HStack, Text, VStack } from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { Eye } from "lucide-react";
import {
  getEyeRestCache,
  isQuietNow,
  loadEyeRest,
  scheduleNext,
  saveEyeRest,
  subscribeEyeRest,
  type EyeRestConfig,
} from "@/lib/eye-rest";

/**
 * 护眼休息提醒的全局遮罩：挂在 App 根部，任何页面/任何界面风格外壳下到点都会弹出。
 * 到点时窗口被最小化/隐藏则静默顺延一分钟，不白弹。
 */
export function EyeRestOverlay() {
  const { t } = useTranslation();
  const [cfg, setCfg] = useState<EyeRestConfig>(() => getEyeRestCache());
  const [breaking, setBreaking] = useState(false);
  const [leftSec, setLeftSec] = useState(0);
  const [nextInMin, setNextInMin] = useState<number | null>(null);
  const breakingRef = useRef(false);

  useEffect(() => {
    void loadEyeRest();
    return subscribeEyeRest(setCfg);
  }, []);

  // 主循环：每秒核对是否到点；休息中则倒计时
  useEffect(() => {
    const tick = () => {
      const c = getEyeRestCache();
      if (breakingRef.current) return;
      if (!c.enabled || isQuietNow(c) || c.nextBreakAt === 0) {
        setNextInMin(null);
        return;
      }
      const remainMs = c.nextBreakAt - Date.now();
      if (remainMs > 0) {
        setNextInMin(Math.ceil(remainMs / 60_000));
        return;
      }
      // 到点但窗口不可见：静默顺延一分钟，避免用户根本看不见
      if (document.hidden) {
        scheduleNext(c, 60_000);
        return;
      }
      breakingRef.current = true;
      setBreaking(true);
      setLeftSec(c.breakSec);
    };
    const id = setInterval(tick, 1000);
    void tick();
    return () => clearInterval(id);
  }, []);

  // 休息倒计时
  useEffect(() => {
    if (!breaking) return;
    const id = setInterval(() => {
      setLeftSec((s) => {
        if (s <= 1) {
          clearInterval(id);
          finishBreak();
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [breaking]);

  const finishBreak = () => {
    breakingRef.current = false;
    setBreaking(false);
    scheduleNext(getEyeRestCache());
  };

  const postpone = (ms: number) => {
    breakingRef.current = false;
    setBreaking(false);
    scheduleNext(getEyeRestCache(), ms);
  };

  const quietToday = () => {
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    breakingRef.current = false;
    setBreaking(false);
    void saveEyeRest({ quietUntil: end.getTime() });
  };

  const startNow = () => {
    if (breakingRef.current) return;
    breakingRef.current = true;
    setBreaking(true);
    setLeftSec(getEyeRestCache().breakSec);
  };

  // 设置页「立即体验」通过自定义事件直达遮罩，省去全局命令通道
  useEffect(() => {
    const onTest = () => startNow();
    window.addEventListener("lunathbox-eye-rest-test", onTest);
    return () => window.removeEventListener("lunathbox-eye-rest-test", onTest);
  }, []);

  if (!breaking) {
    return cfg.enabled && !isQuietNow(cfg) && nextInMin !== null ? (
      <Text
        fontSize="xs"
        aria-label={t("eyeRest.nextIn", { min: nextInMin })}
        sx={{ position: "fixed", bottom: 2, right: 3, opacity: 0.35, zIndex: 1, pointerEvents: "none" }}
      >
        {t("eyeRest.nextIn", { min: nextInMin })}
      </Text>
    ) : null;
  }

  return (
    <Box
      role="dialog"
      aria-label={t("eyeRest.breakTitle")}
      sx={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        bg: "rgba(0,0,0,0.86)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <VStack spacing={8} color="#ffffff">
        <Eye size={72} strokeWidth={1.2} />
        <Text fontSize="3xl" fontWeight="bold">
          {t("eyeRest.breakTitle")}
        </Text>
        <Text fontSize="7xl" fontWeight="bold" lineHeight={1} sx={{ fontVariantNumeric: "tabular-nums" }} >
          {leftSec}
        </Text>
        <Text fontSize="lg" opacity={0.8} maxW="480px" textAlign="center">
          {t("eyeRest.breakTip")}
        </Text>
        <HStack spacing={4}>
          <Button variant="outline" colorScheme="gray" color="#ffffff" onClick={() => postpone(10 * 60_000)}>
            {t("eyeRest.postpone")}
          </Button>
          <Button variant="outline" colorScheme="gray" color="#ffffff" onClick={quietToday}>
            {t("eyeRest.quietToday")}
          </Button>
          <Button colorScheme="teal" onClick={finishBreak}>
            {t("eyeRest.finish")}
          </Button>
        </HStack>
      </VStack>
    </Box>
  );
}
