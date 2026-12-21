import { useAppStartupCore } from "@/contexts/app-startup-context";
import { asset } from "@/lib/asset-path";
import { useThemeColor } from "@/contexts/theme-color-context";
import { Box, Center, useColorModeValue } from "@chakra-ui/react";
import { useEffect, useRef, useState } from "react";
import { store } from "@/lib/store";
import { useSplashWebgl, useSplashParticles } from "@/hooks/use-splash-webgl";

const DEFAULT_LOGO = asset("/logo/LunathBoxW.png");

/** 启动页加载动画样式（v13.2.0 新增多种，默认极光） */
export type SplashStyle = "aurora" | "neon" | "particles" | "minimal";

export const SPLASH_STYLE_KEY = "lunathbox_splash_style";

const VALID_STYLES: SplashStyle[] = ["aurora", "neon", "particles", "minimal"];

export function isSplashStyle(v: string | null | undefined): v is SplashStyle {
  return !!v && (VALID_STYLES as string[]).includes(v);
}

/** 设置页下拉选项：value + i18n key */
export const SPLASH_STYLE_OPTIONS: { value: SplashStyle; labelKey: string }[] = [
  { value: "aurora", labelKey: "settings.generalSettings.splashAurora" },
  { value: "neon", labelKey: "settings.generalSettings.splashNeon" },
  { value: "particles", labelKey: "settings.generalSettings.splashParticles" },
  { value: "minimal", labelKey: "settings.generalSettings.splashMinimal" },
];

/** 默认样式：极光（比经典霓虹线更柔和、更有层次） */
export const DEFAULT_SPLASH_STYLE: SplashStyle = "aurora";

interface SplashScreenProps {
  /** 主界面与背景已一起就位（phase=ui）才开始淡出；此前保持不透明，
   *  避免启动页提前淡出后露出空布局黑底 / 单独壁纸 / 分批蹦元素。 */
  reveal?: boolean;
  /** 演示站：加载期只给对应主题的 UI 底色 + 居中转圈（与 index.html 预挂载态同款），
   *  不放 Logo / 进度条 / WebGL 霓虹线，就绪后整屏一起揭示。 */
  plain?: boolean;
}

export function SplashScreen({ reveal = false, plain = false }: SplashScreenProps) {
  const { startupProgress } = useAppStartupCore();
  const { getActiveColor } = useThemeColor();
  const primaryColor = getActiveColor();
  const plainBg = useColorModeValue("#fafafa", "#0a0a0a");
  const minimalBg = useColorModeValue("#f4f5f7", "#0b0d12");

  const [logoSrc, setLogoSrc] = useState<string>(() => {
    try {
      return localStorage.getItem("lunathbox_splash_logo") || DEFAULT_LOGO;
    } catch {
      return DEFAULT_LOGO;
    }
  });

  // 启动动画样式：优先 localStorage，其次 store（存量迁移），默认极光
  const [splashStyle, setSplashStyle] = useState<SplashStyle>(() => {
    try {
      const v = localStorage.getItem(SPLASH_STYLE_KEY);
      if (isSplashStyle(v)) return v;
    } catch {
      /* ignore */
    }
    return DEFAULT_SPLASH_STYLE;
  });

  useEffect(() => {
    (async () => {
      try {
        if (localStorage.getItem(SPLASH_STYLE_KEY)) return;
        const saved = await store.get<string>(SPLASH_STYLE_KEY);
        if (isSplashStyle(saved)) {
          setSplashStyle(saved);
          try {
            localStorage.setItem(SPLASH_STYLE_KEY, saved);
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* ignore */
      }
    })();
  }, []);

  useEffect(() => {
    // 仅当 localStorage 无自定义 LOGO 时，回退读取 store（存量迁移）
    try {
      if (localStorage.getItem("lunathbox_splash_logo")) return;
    } catch {
      /* ignore */
    }
    (async () => {
      const customLogo = await store.get<string>("lunathbox_splash_logo");
      if (customLogo) {
        setLogoSrc(customLogo);
      }
    })();
  }, []);

  // 两个画布引用分开：WebGL 与 2D 粒子不能共用同一个 canvas（上下文类型互斥）。
  // 未被选中的样式不渲染对应 canvas，ref 为 null，钩子直接跳过，互不干扰。
  const webglCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const particleCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const animating = startupProgress < 100 && !plain;
  const webglActive = animating && (splashStyle === "aurora" || splashStyle === "neon");
  const particleActive = animating && splashStyle === "particles";

  useSplashWebgl(
    webglCanvasRef,
    primaryColor,
    webglActive,
    splashStyle === "neon" ? "neon" : "aurora"
  );
  useSplashParticles(particleCanvasRef, primaryColor, particleActive);

  // 演示站加载态：底色 + 居中转圈，与预挂载层视觉连续，就绪前不露任何应用内容
  if (plain) {
    return (
      <Box
        w="100vw"
        h="100vh"
        className="lunathbox-splash lunathbox-splash-plain"
        position="fixed"
        top="0"
        left="0"
        zIndex="9999"
        bg={plainBg}
        opacity={reveal ? 0 : 1}
        transition="opacity 0.4s ease-out"
        pointerEvents={reveal ? "none" : "auto"}
        willChange="opacity"
      >
        <Center h="100%">
          <div className="lunathbox-native-spinner" />
        </Center>
      </Box>
    );
  }

  const isMinimal = splashStyle === "minimal";

  return (
    <Box
      w="100vw"
      h="100vh"
      className="lunathbox-splash"
      position="fixed"
      top="0"
      left="0"
      zIndex="9999"
      data-tauri-drag-region
      opacity={reveal ? 0 : 1}
      transition="opacity 0.4s ease-out"
      // 淡出过程中已经完全透明的一整屏遮罩不能继续吃掉点击
      pointerEvents={reveal ? "none" : "auto"}
      willChange="opacity"
    >
      {isMinimal ? (
        <>
          {/* 极简：单色渐变底，不绘制任何动态背景 */}
          <Box
            position="absolute"
            inset="0"
            bg={minimalBg}
          />
          <Box
            position="absolute"
            inset="0"
            bg={`radial-gradient(120% 80% at 50% 0%, ${primaryColor}22 0%, transparent 60%)`}
          />
        </>
      ) : (
        <>
          {/* 背景层：渐变斜光 + 网格线 + 呼吸（对应 Mineradio #splash::before） */}
          <Box className="lunathbox-splash-grid" />
          {/* 背景层：WebGL 极光 / 霓虹线动画 */}
          {(splashStyle === "aurora" || splashStyle === "neon") && (
            <canvas className="lunathbox-splash-canvas" ref={webglCanvasRef} />
          )}
          {/* 背景层：2D 粒子动画 */}
          {splashStyle === "particles" && (
            <canvas className="lunathbox-splash-canvas" ref={particleCanvasRef} />
          )}
          {/* 背景层：四周暗角（对应 Mineradio #splash::after） */}
          <Box className="lunathbox-splash-vignette" />
          {/* 背景层：胶片噪点（对应 Mineradio .splash-bg-noise） */}
          <Box className="lunathbox-splash-noise" />
        </>
      )}

      {/* Logo - 居中 */}
      <Box
        position="absolute"
        top="50%"
        left="50%"
        transform="translate(-50%, -50%)"
        zIndex="10"
        data-tauri-drag-region
      >
        <Box
          as="img"
          src={logoSrc}
          alt="Lunath Box Logo"
          maxH="min(9.375rem, 30vh)"
          maxW="min(18.75rem, 100%)"
          objectFit="contain"
          draggable={false}
        />
      </Box>

      {/* 进度条 - 中下方 */}
      <Box
        position="absolute"
        bottom="25%"
        left="50%"
        transform="translateX(-50%)"
        w="40%"
        maxW="min(10rem, 100%)"
        zIndex="10"
        pointerEvents="none"
      >
        <Box
          bg="rgba(255,255,255,0.15)"
          h="0.125rem"
          borderRadius="full"
          overflow="hidden"
        >
          <Box
            h="100%"
            bg={primaryColor}
            w={`${startupProgress}%`}
            transition="width 200ms ease-out"
            willChange="width"
          />
        </Box>
      </Box>
    </Box>
  );
}
