"use client";

import { Box, useColorMode } from "@chakra-ui/react";
import { asset } from "@/lib/asset-path";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  backgroundRotationIntervalMs,
  startBackgroundRotation,
} from "@/lib/background-rotation";

/**
 * 管理端下发的全站背景。
 *
 * 与用户自选背景互斥使用：用户没有主动挑过背景时（首启自动写入的默认渐变不算主动挑）
 * 由这一层兜底，避免整个客户端是一片死黑。
 *
 * 用 <img> 而不是 CSS background-image：CSS value 有约 2MB 上限，
 * 大图 data URL 会被截断导致只剩黑色；同时 <img> 能拿到 onError，
 * 断网/图挂了可以回落到随包内置壁纸。
 */

/** 随包内置兜底壁纸：远程图取不到时用它，保证首启动离线也不黑屏 */
export const OFFLINE_BACKGROUND = asset("/backgrounds/preset1.webp");

// ── 当前真正铺在底下的托管壁纸 ──────────────────────────────────────
// 标题取色（use-adaptive-text-color）需要知道屏幕上实际是哪张图，
// 但托管层挂在 MainLayout 里、拿不到 hook 上下文，用一个极小的外部 store 传话。
let currentManagedSrc: string | null = null;
const managedListeners = new Set<() => void>();

function reportManagedSrc(src: string | null) {
  if (currentManagedSrc === src) return;
  currentManagedSrc = src;
  for (const fn of managedListeners) fn();
}

export function getManagedBackgroundSrc(): string | null {
  return currentManagedSrc;
}

export function subscribeManagedBackground(fn: () => void): () => void {
  managedListeners.add(fn);
  return () => managedListeners.delete(fn);
}

/** 托管壁纸上叠的遮罩亮度：浅色主题压白、深色主题压黑，取色时要把它算进去 */
export function managedScrimLuma(colorMode: "light" | "dark"): number {
  return colorMode === "dark" ? 0.05 : 0.9;
}

interface ManagedBackgroundProps {
  /** 管理端下发的壁纸地址列表，按顺序轮播 */
  urls: string[];
  /** 跟随用户的背景模糊设置 */
  blur: number;
  /** 是否自动轮播（复用设置里的"壁纸轮播"开关） */
  rotate: boolean;
  /** 叠加在壁纸上的可读性遮罩强度：0=不压暗，1=完全压暗 */
  dim?: number;
  /** 首张壁纸真正解码上屏（或确定取不到）时回调一次，用于"先出背景再进主界面"的时序 */
  onReady?: () => void;
  /** 与设置中的壁纸轮播间隔保持一致（秒） */
  intervalSec?: number;
}

export function ManagedBackground({
  urls,
  blur,
  rotate,
  dim = 1,
  onReady,
  intervalSec = 30,
}: ManagedBackgroundProps) {
  const { colorMode } = useColorMode();
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const [index, setIndex] = useState(0);
  const readyRef = useRef(false);

  const fireReady = useCallback(() => {
    if (readyRef.current) return;
    readyRef.current = true;
    onReady?.();
  }, [onReady]);

  // 只保留没加载失败的地址；全部失败时走内置兜底图
  const usable = useMemo(() => urls.filter((u) => !broken[u]), [urls, broken]);
  const src = usable.length > 0 ? usable[index % usable.length] : OFFLINE_BACKGROUND;

  // 列表变短（图挂了）时把下标收回来，避免取模后视觉跳序
  useEffect(() => {
    if (index > 0 && index >= usable.length) setIndex(0);
  }, [index, usable.length]);

  useEffect(() => {
    return startBackgroundRotation({
      enabled: rotate && usable.length >= 2,
      intervalMs: backgroundRotationIntervalMs(intervalSec),
      isHidden: () => document.hidden,
      onTick: () => setIndex((prev) => (prev + 1) % usable.length),
    });
  }, [rotate, usable.length, intervalSec]);

  const dark = colorMode === "dark";
  // 遮罩刻意压得很轻：壁纸是主角，只保证文字可读，不要把图洗成一片白
  const scrim = dark
    ? `linear-gradient(180deg, rgba(8,10,16,${0.34 * dim}) 0%, rgba(8,10,16,${0.55 * dim}) 100%)`
    : `linear-gradient(180deg, rgba(255,255,255,${0.14 * dim}) 0%, rgba(255,255,255,${0.3 * dim}) 100%)`;

  // 把"屏幕上现在是哪张壁纸"告诉取色逻辑
  useEffect(() => {
    reportManagedSrc(src);
    return () => reportManagedSrc(null);
  }, [src]);

  return (
    /* 全屏壁纸层固定提升到合成层：理由同 main-layout 的 bgLayers ——
       不提升时首帧光栅化会被推迟，表现为"启动后整屏发黑"。 */
    <Box position="fixed" inset={0} zIndex={0} overflow="hidden" pointerEvents="none" transform="translateZ(0)">
      {/* key={src} 让换图时重新挂载。不做挂载动画（lunathbox-bg-fade 曾挂在这里，
          合成器冻结中途帧时会黑屏一整屏），换图瞬间直切最稳。 */}
      <Box key={src} position="absolute" inset={0}>
        <img loading="eager" src={src}
          alt=""
          decoding="async"
          // 图片命中缓存时 onLoad 可能不再补发，用 ref 兜底判一次 complete
          ref={(node) => {
            if (node && node.complete && node.naturalWidth > 0) fireReady();
          }}
          onLoad={fireReady}
          onError={() => {
            setBroken((prev) => ({ ...prev, [src]: true }));
            fireReady();
          }}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
            filter: blur > 0 ? `blur(${blur}px)` : undefined,
            // 模糊会把边缘吃进去一圈，放大一点补回来
            transform: blur > 0 ? "scale(1.06)" : undefined,
            willChange: blur > 0 ? "filter" : undefined,
          }}
        />
      </Box>
      <Box position="absolute" inset={0} bg={scrim} />
    </Box>
  );
}
