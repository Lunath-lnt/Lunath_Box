import { useAppStartup } from "@/contexts/app-startup-context";
import { asset } from "@/lib/asset-path";
import { useThemeColor } from "@/contexts/theme-color-context";
import { Box } from "@chakra-ui/react";
import { useEffect, useRef, useState } from "react";
import { store } from "@/lib/store";
import { useSplashWebgl } from "@/hooks/use-splash-webgl";

const DEFAULT_LOGO = asset("/logo/LunathBoxW.png");

export function SplashScreen() {
  const { startupProgress } = useAppStartup();
  const { getActiveColor } = useThemeColor();
  const primaryColor = getActiveColor();
  // WebGL 霓虹线动画背景（配色跟随主题色，与 Mineradio 区分）
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useSplashWebgl(canvasRef, primaryColor, startupProgress < 100);
  // 启动阶段一律不铺壁纸：背景要等初始化彻底完成后再出现（见 App.tsx 的揭示时序），
  // 这里只保留启动页自己的渐变 + WebGL 霓虹线。
  const [logoSrc, setLogoSrc] = useState<string>(() => {
    try {
      return localStorage.getItem("lunathbox_splash_logo") || DEFAULT_LOGO;
    } catch {
      return DEFAULT_LOGO;
    }
  });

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
      opacity={startupProgress >= 100 ? 0 : 1}
      transition="opacity 0.4s ease-out"
      // 淡出过程中已经完全透明的一整屏遮罩不能继续吃掉点击（bg 阶段它还要留在页面上做交叉淡入）
      pointerEvents={startupProgress >= 100 ? "none" : "auto"}
      willChange="opacity"
    >
      {/* 背景层：渐变斜光 + 网格线 + 呼吸（对应 Mineradio #splash::before） */}
      <Box className="lunathbox-splash-grid" />
      {/* 背景层：WebGL 霓虹线动画（对应 Mineradio #splash-canvas） */}
      <canvas className="lunathbox-splash-canvas" ref={canvasRef} />
      {/* 背景层：四周暗角（对应 Mineradio #splash::after） */}
      <Box className="lunathbox-splash-vignette" />
      {/* 背景层：胶片噪点（对应 Mineradio .splash-bg-noise） */}
      <Box className="lunathbox-splash-noise" />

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
