"use client";

import { Box, Flex, HStack, IconButton, Image, useColorMode, useColorModeValue } from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { asset } from "@/lib/asset-path";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { LuMinus, LuSquare, LuCopy, LuX, LuMoon, LuSun, LuBell } from "react-icons/lu";
import { useCallback, useState, useEffect } from "react";
import { GlobalSearch } from "./global-search";
import { GameModeSwitch } from "./game-mode-switch";
import { CloseConfirmDialog } from "../CloseConfirmDialog";
import { store } from "@/lib/store";
import { useThemeMode } from "@/contexts/theme-mode-context";
import { useUiStyle } from "@/contexts/ui-style-context";
import { UI_Z } from "@/lib/ui-layers";
import {
  NotificationHistoryModal,
  useNotificationHistory,
} from "./notification-center";

export function TitleBar() {
  const { t } = useTranslation();
  const iconColor = useColorModeValue("gray.600", "gray.400");
  const hoverColor = useColorModeValue("gray.800", "gray.200");
  // 关闭键悬停统一用这个红：与 index.css 的 .lunath-window-close:hover 同色，
  // 浅/深两种主题下都保证"红底 + 白图标"，不再依赖主题色推导。
  const closeHoverColor = "#e5484d";
  const minimizeHoverBg = useColorModeValue("gray.100", "gray.700");
  const bgColor = useColorModeValue("whiteAlpha.800", "blackAlpha.800");
  const logoSrc = useColorModeValue(asset("/logo/LunathBoxB.png"), asset("/logo/LunathBoxW.png"));
  const { colorMode } = useColorMode();
  const { setThemeMode } = useThemeMode();
  const { style } = useUiStyle();
  const { unread } = useNotificationHistory();

  const [showCloseDialog, setShowCloseDialog] = useState(false);
  const [searchBarVisible, setSearchBarVisible] = useState(true);
  const [gameModeVisible, setGameModeVisible] = useState(true);
  const [navPosition, setNavPosition] = useState<"left" | "top">("left");
  const [isMaximized, setIsMaximized] = useState(false);
  // 音乐沉浸页面级全屏状态：全屏时淡出搜索框/游戏模式，左上角显示"缩小"按钮
  const [pageFs, setPageFs] = useState(false);
  const [notificationOpen, setNotificationOpen] = useState(false);

  useEffect(() => {
    const handler = (e: Event) => {
      setPageFs(!!(e as CustomEvent<boolean>).detail);
    };
    window.addEventListener("immersive-page-fullscreen", handler as EventListener);
    return () => {
      window.removeEventListener("immersive-page-fullscreen", handler as EventListener);
    };
  }, []);

  /**
   * 顶栏遮挡：主滚动区从 y=0 起，顶栏是浮在上面的 48px 透明条。
   * 页面一下滚，卡片和标题就会滑进这条带子里，和搜索框、窗口按钮叠在一起
   * （用户圈的"板块重叠"就是这个场景）。
   * 这里只负责打一个 data-scrolled 标记，遮罩长什么样交给 index.css，
   * 六种壳和深浅色各自决定观感，组件不掺和样式。
   * scroll 不冒泡，但会在捕获阶段经过 window，所以监听 window 就不用管
   * 滚动容器换壳重挂的问题。
   */
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t || t.id !== "app-main-scroll") return;
      const on = t.scrollTop > 6;
      setScrolled((prev) => (prev === on ? prev : on));
    };
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, []);

  useEffect(() => {
    (async () => {
      // lunathbox_search_bar_enabled
      const sv = await store.get<boolean>("lunathbox_search_bar_enabled");
      if (sv !== null && sv !== undefined) {
        setSearchBarVisible(sv);
      } else {
        const ls = localStorage.getItem("lunathbox_search_bar_enabled");
        setSearchBarVisible(ls === null ? true : ls === "true");
      }
      // lunathbox_game_mode_enabled（顶栏游戏模式切换条显示）
      const gm = await store.get<boolean>("lunathbox_game_mode_enabled");
      if (gm !== null && gm !== undefined) {
        setGameModeVisible(gm);
      } else {
        const ls = localStorage.getItem("lunathbox_game_mode_enabled");
        setGameModeVisible(ls === null ? true : ls === "true");
      }
      // lunathbox_nav_position
      const nv = await store.get<string>("lunathbox_nav_position");
      if (nv === "top" || nv === "left") {
        setNavPosition(nv);
      } else {
        const ls = localStorage.getItem("lunathbox_nav_position");
        setNavPosition(ls === "top" ? "top" : "left");
      }
    })();
  }, []);

  useEffect(() => {
    const handler = (e: CustomEvent) => {
      setGameModeVisible(!!e.detail);
    };
    window.addEventListener("game-mode-setting-changed", handler as EventListener);
    return () => {
      window.removeEventListener("game-mode-setting-changed", handler as EventListener);
    };
  }, []);

  useEffect(() => {
    const handler = (e: CustomEvent) => {
      setNavPosition(e.detail === "top" ? "top" : "left");
    };
    window.addEventListener("nav-position-changed", handler as EventListener);
    return () => {
      window.removeEventListener("nav-position-changed", handler as EventListener);
    };
  }, []);

  useEffect(() => {
    const handler = (e: CustomEvent) => {
      setSearchBarVisible(!!e.detail);
    };
    window.addEventListener("search-bar-setting-changed", handler as EventListener);
    return () => {
      window.removeEventListener("search-bar-setting-changed", handler as EventListener);
    };
  }, []);

  // 每次点关闭都现读一次。原来是在挂载时读进 ref 缓存的，而顶栏整个进程只挂载一次 ——
  // 设置页改了「关闭行为」要重启才生效（设置页派发的 close-behavior-changed 全项目无人监听），
  // 用户在那头选了"直接关闭"，✕ 却照旧只藏进托盘，看上去就是关闭按钮失灵。
  const readCloseBehavior = useCallback(async (): Promise<string> => {
    const cb = await store.get<string>("lunathbox_close_behavior");
    return cb || localStorage.getItem("lunathbox_close_behavior") || "ask";
  }, []);

  const handleMouseDown = useCallback(async (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("button") || target.closest("input") || target.closest('[role="search"]')) {
      return;
    }
    try {
      const appWindow = getCurrentWindow();
      await appWindow.startDragging();
    } catch (error) {
      console.error("Failed to start dragging:", error);
    }
  }, []);

  const handleMinimize = async () => {
    try {
      const appWindow = getCurrentWindow();
      await appWindow.minimize();
    } catch (error) {
      console.error("Failed to minimize window:", error);
    }
  };

  // 同步窗口最大化状态（拖拽到屏幕边缘触发最大化时也能同步图标）
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        setIsMaximized(await appWindow.isMaximized());
        unlisten = await appWindow.onResized(async () => {
          setIsMaximized(await appWindow.isMaximized());
        });
      } catch (error) {
        console.error("Failed to init maximize state:", error);
      }
    })();
    return () => {
      unlisten?.();
    };
  }, []);

  // F11 全屏（29）：进入/退出全屏；全屏时隐藏最大化按钮；Esc/F11 退出
  const [isFullscreen, setIsFullscreen] = useState(false);
  // 全局标记：ESC 返回钩子据此判断"当前是全屏，ESC 只退出全屏"。
  const applyFullscreen = (fs: boolean) => {
    setIsFullscreen(fs);
    (window as unknown as { __lunathboxFullscreen?: boolean }).__lunathboxFullscreen = fs;
  };
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let disposed = false;
    const sync = async () => {
      try {
        if (!disposed) applyFullscreen(await appWindow.isFullscreen());
      } catch { /* noop */ }
    };
    void sync();
    const un = appWindow.onResized(() => void sync());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        void (async () => {
          const fs = await appWindow.isFullscreen().catch(() => false);
          await appWindow.setFullscreen(!fs);
          applyFullscreen(!fs);
        })();
      } else if (e.key === "Escape") {
        e.preventDefault();
        void (async () => {
          const fs = await appWindow.isFullscreen().catch(() => false);
          if (fs) {
            await appWindow.setFullscreen(false);
            applyFullscreen(false);
          }
        })();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      disposed = true;
      void un.then((f) => f());
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const handleMaximize = async () => {
    try {
      const appWindow = getCurrentWindow();
      const maximized = await appWindow.isMaximized();
      if (maximized) {
        await appWindow.unmaximize();
      } else {
        await appWindow.maximize();
      }
      setIsMaximized(await appWindow.isMaximized());
    } catch (error) {
      console.error("Failed to toggle maximize:", error);
    }
  };

  const handleClose = async () => {
    const behavior = await readCloseBehavior();
    switch (behavior) {
      case "close":
        await performClose();
        break;
      case "minimize":
        await performMinimizeToTray();
        break;
      case "ask":
      default:
        setShowCloseDialog(true);
        break;
    }
  };

  // 各外壳的左导航宽度不同：只有经典壳需要 96px 侧栏 + 留白；
  // 控制台壳从 y=0 就铺了约 13~14.75rem 左栏；其余壳顶栏不压左导航。
  const titleBarLeftInset =
    style === "console"
      ? "calc(clamp(13rem, 18vw, 14.75rem) + 1rem)"
      : style === "classic" && navPosition !== "top"
        ? "7rem"
        : "1rem";

  const performMinimizeToTray = async (savePreference: boolean = false) => {
    if (savePreference) {
      localStorage.setItem("lunathbox_close_behavior", "minimize");
      await store.set("lunathbox_close_behavior", "minimize");
      await store.save();
    }
    try {
      await invoke("minimize_to_tray");
    } catch (error) {
      console.error("Failed to minimize to tray:", error);
    }
    setShowCloseDialog(false);
  };

  const performClose = async (savePreference: boolean = false) => {
    if (savePreference) {
      localStorage.setItem("lunathbox_close_behavior", "close");
      await store.set("lunathbox_close_behavior", "close");
      await store.save();
    }
    try {
      await invoke("exit_app");
    } catch (error) {
      console.error("Failed to exit app:", error);
    }
    setShowCloseDialog(false);
  };

  return (
    <>
      <Box
        position="fixed"
        top={0}
        left={0}
        right={0}
        h="3rem"
        zIndex={UI_Z.titleBar}
        className="lunathbox-titlebar"
        data-scrolled={scrolled ? "1" : "0"}
        onMouseDown={handleMouseDown}
      >
        {/* 这里原来有一层 .lunathbox-titlebar-scrim：下滚后铺 0.94 白 + 模糊，
            再向下多铺 26px 做渐隐。浅色壁纸下那 26px 就是用户圈出来的白带（§3.9），
            现已删除。顶栏自身的常亮渐变薄纱（index.css 的 .lunathbox-titlebar）
            仍然让内容在按钮下方淡出；data-scrolled 标记保持原样，后续要做滚动反馈
            请直接用它加阴影/描边，不要再铺白色填充。 */}
        <Flex justify="space-between" align="center" h="full" pl={4} pr={4}>
          <Flex
            align="center"
            gap={3}
            ml={titleBarLeftInset}
            transition="margin 0.4s cubic-bezier(0.4, 0, 0.2, 1)"
            onMouseDown={(e) => e.stopPropagation()}
          >
            {/* 沉浸页面全屏：搜索框淡出，左上角显示"缩小"（退出全屏）按钮 */}
            {searchBarVisible && (
              <Box
                opacity={pageFs ? 0 : 1}
                visibility={pageFs ? "hidden" : "visible"}
                transition="opacity 0.3s ease"
                pointerEvents={pageFs ? "none" : "auto"}
              >
                <GlobalSearch />
              </Box>
            )}
          </Flex>
          <HStack id="window-controls" spacing={2} h="2.5rem" align="center">
            {/* 沉浸页面全屏时游戏模式切换淡出，保留最小化/最大化/关闭 */}
            <Box
              transform="translateX(-12px)"
              opacity={pageFs ? 0 : 1}
              visibility={pageFs ? "hidden" : "visible"}
              transition="opacity 0.3s ease"
              pointerEvents={pageFs ? "none" : "auto"}
            >
              {gameModeVisible && <GameModeSwitch />}
            </Box>
            <Box position="relative">
              <IconButton
                icon={<LuBell size={17} />}
                aria-label={t("notificationCenter.title")}
                className="lunath-window-btn"
                variant="solid"
                borderRadius="full"
                bg={bgColor}
                backdropFilter="blur(12px) saturate(150%)"
                color={iconColor}
                h="2.25rem"
                minW="2.25rem"
                w="2.25rem"
                _hover={{ color: hoverColor, bg: minimizeHoverBg }}
                _active={{ color: hoverColor, bg: minimizeHoverBg }}
                onClick={() => setNotificationOpen(true)}
              />
              {unread > 0 && (
                <Box
                  as="span"
                  position="absolute"
                  top="-3px"
                  right="-3px"
                  minW="16px"
                  h="16px"
                  px="4px"
                  borderRadius="full"
                  bg={closeHoverColor}
                  color="white"
                  fontSize="9px"
                  fontWeight="700"
                  lineHeight="16px"
                  textAlign="center"
                  pointerEvents="none"
                  boxShadow="0 1px 4px rgba(0,0,0,0.3)"
                >
                  {unread > 99 ? "99+" : unread}
                </Box>
              )}
            </Box>
            {/* 浅/深快捷切换：三态主题下点一下就在浅色与深色之间来回，
                再点第 3 次不回到"跟随系统"（那是设置页的事），避免用户按半天按不回来 */}
            <IconButton
              icon={colorMode === "dark" ? <LuSun size={17} /> : <LuMoon size={17} />}
              aria-label={colorMode === "dark" ? t("titleBar.toLight") : t("titleBar.toDark")}
              className="lunath-window-btn"
              variant="solid"
              borderRadius="full"
              bg={bgColor}
              backdropFilter="blur(12px) saturate(150%)"
              color={iconColor}
              h="2.25rem"
              minW="2.25rem"
              w="2.25rem"
              _hover={{
                color: hoverColor,
                bg: minimizeHoverBg,
              }}
              _active={{
                color: hoverColor,
                bg: minimizeHoverBg,
              }}
              onClick={() => setThemeMode(colorMode === "dark" ? "light" : "dark")}
            />
            <IconButton
              icon={<LuMinus size={18} />}
              aria-label={t("nova.minimize")}
              className="lunath-window-btn"
              variant="solid"
              borderRadius="full"
              bg={bgColor}
              backdropFilter="blur(12px) saturate(150%)"
              color={iconColor}
              h="2.25rem"
              minW="2.25rem"
              w="2.25rem"
              _hover={{
                color: hoverColor,
                bg: minimizeHoverBg,
              }}
              _active={{
                color: hoverColor,
                bg: minimizeHoverBg,
              }}
              onClick={handleMinimize}
            />
            {!isFullscreen && (
            <IconButton
              icon={isMaximized ? <LuCopy size={15} /> : <LuSquare size={15} />}
              aria-label={isMaximized ? t("nova.restore") : t("nova.maximize")}
              className="lunath-window-btn"
              variant="solid"
              borderRadius="full"
              bg={bgColor}
              backdropFilter="blur(12px) saturate(150%)"
              color={iconColor}
              h="2.25rem"
              minW="2.25rem"
              w="2.25rem"
              _hover={{
                color: hoverColor,
                bg: minimizeHoverBg,
              }}
              _active={{
                color: hoverColor,
                bg: minimizeHoverBg,
              }}
              onClick={handleMaximize}
            />
            )}
            <IconButton
              icon={<LuX size={18} />}
              aria-label={t("common.close")}
              className="lunath-window-btn lunath-window-close"
              variant="solid"
              borderRadius="full"
              bg={bgColor}
              backdropFilter="blur(12px) saturate(150%)"
              color={iconColor}
              h="2.25rem"
              minW="2.25rem"
              w="2.25rem"
              _hover={{
                color: "white",
                bg: closeHoverColor,
              }}
              // 按下时保持红底白图标，只收一点亮度；顶部有壁纸时 index.css 的
              // 玻璃态规则会接管颜色与阴影（那边的选择器权重更高）。
              _active={{
                color: "white",
                bg: "#c22f36",
              }}
              onClick={handleClose}
            />
          </HStack>
        </Flex>
      </Box>

      <CloseConfirmDialog
        isOpen={showCloseDialog}
        onClose={() => setShowCloseDialog(false)}
        onCloseApp={(savePreference) => performClose(savePreference)}
        onMinimizeToTray={(savePreference) => performMinimizeToTray(savePreference)}
      />
      <NotificationHistoryModal
        isOpen={notificationOpen}
        onClose={() => setNotificationOpen(false)}
      />
    </>
  );
}
