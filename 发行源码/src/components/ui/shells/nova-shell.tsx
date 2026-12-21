"use client";

import { Box, Flex, IconButton, Text, useColorMode } from "@chakra-ui/react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { LuBell, LuCopy, LuMinus, LuMoon, LuSquare, LuSun, LuX } from "react-icons/lu";
import { useNavItems } from "@/hooks/use-nav-items";
import { useThemeMode } from "@/contexts/theme-mode-context";
import { store } from "@/lib/store";
import { GlobalSearch } from "../global-search";
import { CloseConfirmDialog } from "../../CloseConfirmDialog";
import { ContentFrame, NavGlyph, useSurface } from "./shared";
import { UI_Z } from "@/lib/ui-layers";
import {
  NotificationHistoryModal,
  useNotificationHistory,
} from "../notification-center";

/**
 * 极简控制台（nova）：第 8 套界面风格，结构上与前七套完全不同
 *
 * 1) 没有常驻左侧图标栏：导航是顶部一条横向可滚动的主导航（图标 + 文字）；
 * 2) 没有独立标题栏：搜索框、当前页面标题与窗口控制合并进一条 44px 命条；
 * 3) 内容区全宽铺开、左右内边距至少 32px、卡片间距更大，走"少而清楚"。
 *
 * 配色与质感不在这里写：实色画布、1px 细边、极轻阴影全部交给
 * index.css 里 `:root[data-ui-style="nova"]` 作用域下的规则，
 * 圆角一律吃 var(--lb-radius-*)。本组件只负责结构与交互。
 */

/** 命令条高度（px），index.css 的 nova 规则与此对齐 */
const CMD_BAR_H = 44;
/** 主导航高度（px） */
const NAV_BAR_H = 56;
/**
 * 左右留白：与内容区完全同一套，命令条搜索框、主导航图标、内容卡片左边缘
 * 因此落在同一条竖线上（最小 32px，宽屏最多 56px）。
 */
const SIDE_PAD = "clamp(2rem, 3.5vw, 3.5rem)";

export function NovaShell({ children }: { children: ReactNode }) {
  const items = useNavItems();
  const location = useLocation();
  const surface = useSurface();
  const { t } = useTranslation();
  const { colorMode } = useColorMode();
  const { setThemeMode } = useThemeMode();
  const dark = colorMode === "dark";
  const { unread } = useNotificationHistory();

  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showCloseDialog, setShowCloseDialog] = useState(false);
  // 沉浸页面（如在线音乐的整页模式）全屏时把搜索与标题淡出，只留窗口按钮
  const [pageFs, setPageFs] = useState(false);
  const [notificationOpen, setNotificationOpen] = useState(false);

  // 当前页面标题：先用导航条目的无障碍标签精确命中，
  // 子页面（/optimize/xxx 这类）退到前缀最长的父级条目标签，都命中不了再用兜底文案。
  const navItem = items.find((i) => i.path === location.pathname);
  const parentItem = items
    .filter((i) => i.path !== "/" && location.pathname.startsWith(i.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  const pageTitle = navItem?.ariaLabel ?? parentItem?.ariaLabel ?? t("nova.fallbackTitle");

  // 窗口最大化 / 全屏状态同步：nova 不渲染 TitleBar，这套逻辑得在外壳里自带
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        setIsMaximized(await appWindow.isMaximized());
        setIsFullscreen(await appWindow.isFullscreen());
        unlisten = await appWindow.onResized(async () => {
          if (disposed) return;
          try {
            setIsMaximized(await appWindow.isMaximized());
            setIsFullscreen(await appWindow.isFullscreen());
          } catch {
            // 窗口已销毁时读状态会抛错，忽略即可
          }
        });
      } catch (error) {
        console.error("Failed to init nova window state:", error);
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // F11 切换全屏；全屏下 Esc 退出全屏（没全屏时不拦 Esc，交给弹窗等组件）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        void (async () => {
          const fs = await getCurrentWindow().isFullscreen().catch(() => false);
          await getCurrentWindow().setFullscreen(!fs).catch(() => undefined);
          setIsFullscreen(!fs);
          (window as unknown as { __lunathboxFullscreen?: boolean }).__lunathboxFullscreen = !fs;
        })();
      } else if (e.key === "Escape" && isFullscreen) {
        e.preventDefault();
        void (async () => {
          await getCurrentWindow().setFullscreen(false).catch(() => undefined);
          setIsFullscreen(false);
          (window as unknown as { __lunathboxFullscreen?: boolean }).__lunathboxFullscreen = false;
        })();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFullscreen]);

  useEffect(() => {
    const handler = (e: Event) => setPageFs(!!(e as CustomEvent<boolean>).detail);
    window.addEventListener("immersive-page-fullscreen", handler as EventListener);
    return () => window.removeEventListener("immersive-page-fullscreen", handler as EventListener);
  }, []);

  // 拖动窗口：命令条是唯一可拖区，落在按钮 / 输入框 / 搜索框上时放行给控件
  const handleDrag = useCallback(async (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("button") || target.closest("input") || target.closest('[role="search"]')) return;
    try {
      await getCurrentWindow().startDragging();
    } catch (error) {
      console.error("Failed to start dragging:", error);
    }
  }, []);

  const handleMinimize = async () => {
    try {
      await getCurrentWindow().minimize();
    } catch (error) {
      console.error("Failed to minimize window:", error);
    }
  };

  const handleMaximize = async () => {
    try {
      const appWindow = getCurrentWindow();
      if (await appWindow.isMaximized()) await appWindow.unmaximize();
      else await appWindow.maximize();
      setIsMaximized(await appWindow.isMaximized());
    } catch (error) {
      console.error("Failed to toggle maximize:", error);
    }
  };

  // 关闭行为与 TitleBar 完全一致：直接关 / 最小化到托盘 / 每次先问
  const readCloseBehavior = useCallback(async (): Promise<string> => {
    const cb = await store.get<string>("lunathbox_close_behavior");
    return cb || localStorage.getItem("lunathbox_close_behavior") || "ask";
  }, []);

  const performMinimizeToTray = async (savePreference = false) => {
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

  const performClose = async (savePreference = false) => {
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

  const handleClose = async () => {
    const behavior = await readCloseBehavior();
    if (behavior === "close") await performClose();
    else if (behavior === "minimize") await performMinimizeToTray();
    else setShowCloseDialog(true);
  };

  const winBtnProps = {
    variant: "ghost" as const,
    className: "lunath-nova-winbtn",
    h: "1.75rem",
    minW: "1.75rem",
    w: "1.75rem",
    borderRadius: "md" as const,
  };

  return (
    <>
      {/* 实色画布：极简控制台不叠壁纸，深浅分别贴近日白 / 近日黑 */}
      <Box
        position="fixed"
        inset="0"
        zIndex={0}
        className="lunath-nova-canvas"
        bg={dark ? "#0b0b0c" : "#fbfbfc"}
        pointerEvents="none"
      />

      {/* 命令条：搜索框 + 当前页面标题 + 右侧窗口控制，一条 44px 窄条 */}
      <Flex
        as="header"
        className="lunath-nova-cmd"
        position="fixed"
        top="0"
        left="0"
        right="0"
        h={`${CMD_BAR_H}px`}
        zIndex={UI_Z.titleBar}
        align="center"
        gap={3}
        pl={SIDE_PAD}
        pr={SIDE_PAD}
        onMouseDown={handleDrag}
        aria-label={t("nova.commandBar")}
      >
        <Box
          className="lunath-nova-search"
          opacity={pageFs ? 0 : 1}
          pointerEvents={pageFs ? "none" : "auto"}
          transition="opacity 0.25s ease-out"
        >
          <GlobalSearch />
        </Box>

        <Box
          className="lunath-nova-cmd-title"
          opacity={pageFs ? 0 : 1}
          transition="opacity 0.25s ease-out"
          minW="0"
        >
          <Text as="span" fontSize="0.8125rem" fontWeight={600} noOfLines={1} letterSpacing="0.01em">
            {pageTitle}
          </Text>
        </Box>

        <Box flex="1" />

        <Flex align="center" gap={0.5} className="lunath-nova-winbtns">
          <Box position="relative">
            <IconButton
              {...winBtnProps}
              aria-label={t("notificationCenter.title")}
              icon={<LuBell size={15} />}
              onClick={() => setNotificationOpen(true)}
            />
            {unread > 0 && (
              <Box
                as="span"
                position="absolute"
                top="-2px"
                right="-2px"
                minW="14px"
                h="14px"
                px="3px"
                borderRadius="full"
                bg="red.500"
                color="white"
                fontSize="8px"
                fontWeight="700"
                lineHeight="14px"
                textAlign="center"
                pointerEvents="none"
              >
                {unread > 99 ? "99+" : unread}
              </Box>
            )}
          </Box>
          <IconButton
            {...winBtnProps}
            aria-label={dark ? t("nova.switchToLight") : t("nova.switchToDark")}
            icon={dark ? <LuSun size={15} /> : <LuMoon size={15} />}
            onClick={() => setThemeMode(dark ? "light" : "dark")}
          />
          <IconButton
            {...winBtnProps}
            aria-label={t("nova.minimize")}
            icon={<LuMinus size={15} />}
            onClick={handleMinimize}
          />
          {!isFullscreen && (
            <IconButton
              {...winBtnProps}
              aria-label={isMaximized ? t("nova.restore") : t("nova.maximize")}
              icon={isMaximized ? <LuCopy size={13} /> : <LuSquare size={13} />}
              onClick={handleMaximize}
            />
          )}
          <IconButton
            {...winBtnProps}
            className="lunath-nova-winbtn lunath-nova-winbtn-close"
            aria-label={t("nova.close")}
            icon={<LuX size={15} />}
            onClick={handleClose}
          />
        </Flex>
      </Flex>

      {/* 横向主导航：图标 + 文字，窗口变窄时可横向滚动 */}
      <Flex
        as="nav"
        className="lunath-nova-nav"
        position="fixed"
        top={`${CMD_BAR_H}px`}
        left="0"
        right="0"
        h={`${NAV_BAR_H}px`}
        zIndex={UI_Z.nav}
        align="center"
        gap="0.25rem"
        pl={`calc(${SIDE_PAD} - 0.875rem)`}
        pr={SIDE_PAD}
        overflowX="auto"
        overflowY="hidden"
        aria-label={t("nova.navLabel")}
      >
        {items.map((item) => {
          const isActive = item.path === location.pathname;
          return (
            <Link
              key={item.path}
              to={item.path}
              aria-label={item.ariaLabel}
              aria-current={isActive ? "page" : undefined}
              className="lunath-nova-navitem"
              data-active={isActive ? "1" : "0"}
            >
              <Flex as="span" align="center" gap={2}>
                <Box display="flex" flexShrink={0}>
                  <NavGlyph
                    item={item}
                    size={16}
                    active={isActive}
                    accent={surface.accent}
                  />
                </Box>
                <Text as="span" fontSize="0.8125rem" fontWeight={isActive ? 600 : 500} whiteSpace="nowrap">
                  {item.shortLabel}
                </Text>
              </Flex>
            </Link>
          );
        })}
      </Flex>

      <ContentFrame
        paddingTop={`${CMD_BAR_H + NAV_BAR_H + 24}px`}
        paddingBottom="3rem"
        paddingLeft={SIDE_PAD}
        paddingRight={SIDE_PAD}
        maxWidth="100%"
      >
        {children}
      </ContentFrame>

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
