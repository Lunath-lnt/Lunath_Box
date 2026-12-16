// 自 SettingsPage.tsx 拆分：页面入口薄壳。
// 各设置分组实现按模块拆分至 ./settings/ 目录（GeneralSection/AppearanceSection/NetworkSection/
// SponsorSection/AboutSection/HotkeysSection，子菜单常量见 nav-items.ts），
// 此处仅保持默认导出不变，供路由懒加载使用。

import { useRef, useState, useEffect } from "react";
import { Box, Flex, VStack } from "@chakra-ui/react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { LiquidGlassMenuItem } from "@/components/special/liquid-glass-menu-item";
import { useBackground } from "@/contexts/background-context";
import { useThemeColor } from "@/contexts/theme-color-context";
import { useAdaptiveTextColor } from "@/hooks/use-adaptive-text-color";
import { SETTINGS_TAB_KEY, settingItems } from "./settings/nav-items";
import GeneralSettings from "./settings/GeneralSection";
import AppearanceSettings from "./settings/AppearanceSection";
import HotkeySettings from "./settings/HotkeysSection";
import NetworkSettings from "./settings/NetworkSection";
import ExtensionSettings from "./settings/ExtensionSection";
import SponsorSettings from "./settings/SponsorSection";
import AboutSettings from "./settings/AboutSection";

export default function SettingsPage() {
  // 切换界面风格会重建 MainLayout 子树、本页随之重挂载；不记住当前子菜单的话
  // 用户点一下风格卡就会被弹回「通用」。
  const [activeItem, setActiveItem] = useState(
    () => {
      const saved = localStorage.getItem(SETTINGS_TAB_KEY);
      return saved && settingItems.some((item) => item.id === saved) ? saved : "general";
    },
  );
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const { config } = useThemeColor();
  const { jellyBounceEnabled } = useBackground();
  const isFirstRender = useRef(true);
  const adaptiveTitle = useAdaptiveTextColor();

  // 支持通过 URL ?section=xxx 定位子菜单（如托盘"检查更新"导航到 /settings?section=about）
  useEffect(() => {
    const section = searchParams.get("section");
    if (section && settingItems.some((item) => item.id === section)) {
      setActiveItem(section);
    }
  }, [searchParams]);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_TAB_KEY, activeItem);
    } catch {
      /* localStorage 不可用时忽略 */
    }
  }, [activeItem]);

  // 子菜单切换时触发果冻弹跳动画（跳过首次挂载，避免与路由切换动画重复）
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    if (!jellyBounceEnabled) return;
    document.body.classList.remove("jelly-bounce-active");
    void document.body.offsetWidth; // 强制 reflow
    document.body.classList.add("jelly-bounce-active");
    const timer = setTimeout(() => {
      document.body.classList.remove("jelly-bounce-active");
    }, 700);
    return () => {
      clearTimeout(timer);
      document.body.classList.remove("jelly-bounce-active");
    };
  }, [activeItem, jellyBounceEnabled]);

  return (
    <Flex gap={6} pt={8} flexDirection={{ base: "column", md: "row" }}>
      <Box w={{ base: "100%", md: "clamp(9.5rem, 15vw, 11.25rem)" }} flexShrink={0} position={{ base: "static", md: "sticky" }} top={8} alignSelf="flex-start">
        <VStack spacing={0.5} align="stretch">
          {settingItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeItem === item.id;

            return (
              <LiquidGlassMenuItem
                key={item.id}
                isActive={isActive}
                onClick={() => setActiveItem(item.id)}
                icon={item.icon}
              >
                {t(item.labelKey)}
              </LiquidGlassMenuItem>
            );
          })}
        </VStack>
      </Box>

      <Box flex={1} minW={0} textShadow={adaptiveTitle.shadow}>
        {/* 直接渲染子菜单，不做 motion 动画：opacity/transform 动画会让 backdrop-filter 失效，
            导致液态玻璃卡片在切换时先透明、动画结束后瞬间出现模糊 */}
        <div key={activeItem} style={{ position: 'relative', zIndex: 1 }}>
          {activeItem === "general" && <GeneralSettings />}
          {activeItem === "appearance" && <AppearanceSettings />}
          {activeItem === "hotkeys" && <HotkeySettings />}
          {activeItem === "network" && <NetworkSettings />}
          {activeItem === "extension" && <ExtensionSettings />}
          {activeItem === "sponsor" && <SponsorSettings />}
          {activeItem === "about" && <AboutSettings />}
        </div>
      </Box>
    </Flex>
  );
}
