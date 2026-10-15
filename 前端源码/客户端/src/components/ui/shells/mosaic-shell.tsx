import { Box, Flex, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useNavItems } from "@/hooks/use-nav-items";
import { ContentFrame, NavGlyph, useSurface, StyleWash } from "./shared";

const TILE_PATHS = ["/optimization", "/music", "/hardware", "/settings"];

/** 主页面快捷磁贴的中文副标题：按路由固定文案，不随语言切换（磁贴风格化布局按字面渲染）。 */
const TILE_SUBTITLE: Record<string, string> = {
  "/optimization": "一键提速与清理",
  "/music": "无损在线播放",
  "/hardware": "实时硬件与温度",
  "/settings": "外观与偏好设置",
};

/** 磁贴墙：顶部分段导航 + 主页快捷大磁贴，搜索留在标题栏 */
export function MosaicShell({ children }: { children: ReactNode }) {
  const items = useNavItems();
  const location = useLocation();
  const s = useSurface();
  const tiles = TILE_PATHS.map((p) => items.find((i) => i.path === p)).filter(Boolean);

  return (
    <>
      <StyleWash kind="mosaic" />
      <Flex
        position="fixed"
        top="48px"
        left="0"
        right="0"
        h="56px"
        align="center"
        gap={1.5}
        px={5}
        overflowX="auto"
        bg={s.panel}
        borderBottom="1px solid"
        borderColor={s.border}
        backdropFilter="blur(18px) saturate(150%)"
        zIndex={996}
        className="lunath-mosaic-nav"
        sx={{ scrollbarWidth: "none" }}
      >
        {items.map((item) => {
          const isActive = item.path === location.pathname;
          return (
            <Link key={item.path} to={item.path} aria-label={item.ariaLabel} className="lunath-lift">
              <Flex
                as="span"
                align="center"
                gap={2}
                h="34px"
                px={3.5}
                borderRadius="10px"
                whiteSpace="nowrap"
                bg={isActive ? s.accent : "transparent"}
                color={isActive ? (s.dark ? "#0b0b0b" : "#FFFFFF") : s.text}
                border="1px solid"
                borderColor={isActive ? "transparent" : s.border}
                transition="background .15s ease-out, color .15s ease-out, transform .15s ease-out"
                _hover={{ transform: "translateY(-1px)" }}
              >
                <Box display="flex">
                  <NavGlyph item={item} size={16} />
                </Box>
                <Text fontSize="13px" fontWeight={isActive ? 650 : 500}>
                  {item.shortLabel}
                </Text>
              </Flex>
            </Link>
          );
        })}
      </Flex>

      <ContentFrame paddingTop="120px" paddingBottom="32px" paddingLeft="40px" paddingRight="40px" maxWidth="1440px" centerContent>
        {location.pathname === "/" && tiles.length > 0 && (
          <Flex gap={3} mb={5} flexWrap="wrap">
            {tiles.map((item) => (
              <Link key={item!.path} to={item!.path} className="lunath-lift">
                <Flex
                  as="span"
                  align="center"
                  gap={3}
                  h="76px"
                  minW="200px"
                  px={4}
                  borderRadius="14px"
                  bg={s.dark ? "rgba(255,255,255,0.05)" : "rgba(255,255,255,0.75)"}
                  border="1px solid"
                  borderColor={s.border}
                  boxShadow={s.dark ? "none" : "0 6px 18px rgba(15,23,42,0.06)"}
                  transition="transform .16s ease-out, border-color .16s ease-out"
                  _hover={{ transform: "translateY(-2px)", borderColor: s.accent }}
                >
                  <Flex
                    as="span"
                    boxSize="38px"
                    borderRadius="10px"
                    align="center"
                    justify="center"
                    bg={s.accent}
                    color={s.dark ? "#0b0b0b" : "#FFFFFF"}
                  >
                    <NavGlyph item={item!} size={19} />
                  </Flex>
                  <Box>
                    <Text fontSize="14px" fontWeight="650" color={s.text} lineHeight="1.3">
                      {item!.shortLabel}
                    </Text>
                    <Text fontSize="11.5px" color={s.muted}>
                      {TILE_SUBTITLE[item!.path] ?? item!.ariaLabel}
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
