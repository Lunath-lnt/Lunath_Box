import { Box, Flex, Text } from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useNavItems } from "@/hooks/use-nav-items";
import { ContentFrame, NavGlyph, useSurface, StyleWash } from "./shared";
import { UI_Z } from "@/lib/ui-layers";

const TILE_PATHS = ["/optimization", "/music", "/hardware", "/settings"];

/** 主页面快捷磁贴的副标题兜底字面量；渲染点用 t("mosaicShell.tagline."+id, 兜底) 包裹。 */
const TILE_SUBTITLE: Record<string, string> = {
  "/optimization": "一键提速与清理",
  "/music": "无损在线播放",
  "/hardware": "实时硬件与温度",
  "/settings": "外观与偏好设置",
};

/** 磁贴墙：顶部分段导航 + 主页快捷大磁贴，搜索留在标题栏 */
export function MosaicShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const items = useNavItems();
  const location = useLocation();
  const s = useSurface();
  const tiles = TILE_PATHS.map((p) => items.find((i) => i.path === p)).filter(Boolean);

  return (
    <>
      <StyleWash kind="mosaic" />
      {/* 顶栏与分段导航连成一条完整头部：原来导航条从 48px 起，
          上面那 48px 是裸壁纸 + 悬浮控件，两截断开、层次乱。
          现在条子铺到 y=0，搜索框与窗口按钮落在同一张面上，
          分段项贴着下缘排布（对应 48px 顶栏的下半带）。 */}
      <Flex
        position="fixed"
        top="0"
        left="0"
        right="0"
        h="6.5rem"
        align="flex-end"
        pb="0.6875rem"
        gap={1.5}
        px={5}
        overflowX="auto"
        bg={s.panel}
        borderBottom="1px solid"
        backdropFilter="blur(18px) saturate(150%)"
        zIndex={UI_Z.nav}
        className="lunath-mosaic-nav"
        sx={{ scrollbarWidth: "none" }}
      >
        {items.map((item) => {
          const isActive = item.path === location.pathname;
          return (
            <Link
              key={item.path}
              to={item.path}
              aria-label={item.ariaLabel}
              className="lunath-lift"
            >
              <Flex
                as="span"
                align="center"
                gap={2}
                h="2.125rem"
                px={3.5}
                whiteSpace="nowrap"
                bg={isActive ? s.accentFill : "transparent"}
                color={isActive ? (s.dark ? "#0b0b0b" : "#FFFFFF") : s.text}
                borderColor={isActive ? "transparent" : s.border}
                transition="background .15s ease-out, color .15s ease-out, transform .15s ease-out"
                _hover={{ transform: "translateY(-1px)" }}
              >
                <Box display="flex">
                  <NavGlyph
                    item={item}
                    size={16}
                    active={isActive}
                    accent={s.accent}
                    onAccent={s.dark ? "#0b0b0b" : "#FFFFFF"}
                  />
                </Box>
                <Text fontSize="0.8125rem" fontWeight={isActive ? 650 : 500}>
                  {item.shortLabel}
                </Text>
              </Flex>
            </Link>
          );
        })}
      </Flex>

      <ContentFrame
        paddingTop="7.5rem"
        paddingBottom="2rem"
        paddingLeft="2.5rem"
        paddingRight="2.5rem"
        maxWidth="min(90rem, 100%)"
        centerContent
      >
        {location.pathname === "/" && tiles.length > 0 && (
          <Flex gap="1px" mb={5} flexWrap="wrap" overflow="hidden" borderRadius="0.5rem" bg={s.border}>
            {tiles.map((item) => (
              <Link key={item!.path} to={item!.path} style={{ flex: "1 1 220px", minWidth: 0 }}>
                {/* 磁贴底色提到 0.86/0.8：原来 0.72 的半透面压在花壁纸上发灰发糊，
                    和下方白卡的「白」对不上（用户说的"一处白一处不白"）。 */}
                <Flex
                  as="span"
                  align="center"
                  gap={3}
                  h="4.75rem"
                  minW="0"
                  px={4}
                  borderRadius="0"
                  bg={s.dark ? "rgba(20,22,26,0.8)" : "rgba(255,255,255,0.86)"}
                  transition="background-color .15s ease-out"
                  _hover={{ bg: s.dark ? "rgba(30,33,38,0.88)" : "rgba(255,255,255,0.94)" }}
                >
                  <Flex as="span" boxSize="2rem" align="center" justify="center" color={s.muted}>
                    <NavGlyph
                      item={item!}
                      size={19}
                      active={false}
                      accent={s.accent}
                    />
                  </Flex>
                  <Box>
                    <Text fontSize="0.875rem" fontWeight="650" color={s.text} lineHeight="1.3">
                      {item!.shortLabel}
                    </Text>
                    <Text fontSize="0.71875rem" color={s.muted}>
                      {t("mosaicShell.tagline." + (item!.path === "/optimization" ? "boost" : item!.path.slice(1)), TILE_SUBTITLE[item!.path] ?? item!.ariaLabel)}
                    </Text>
                  </Box>
                </Flex>
              </Link>
            ))}
          </Flex>
        )}
        {children}
      </ContentFrame>
    </>
  );
}
