import { Box, Flex, Text } from "@chakra-ui/react";
import type { CSSProperties, ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useNavItems } from "@/hooks/use-nav-items";
import { useThemeColor } from "@/contexts/theme-color-context";
import { ContentFrame, NavGlyph, useSurface } from "./shared";
import { UI_Z } from "@/lib/ui-layers";

/**
 * 次元玻璃：竖排"图标在上、文字在下"的胶囊侧栏 + 全站壁纸 + 卡片统一毛玻璃。
 *
 * 侧栏刻意不做成一块大面板，而是一颗颗独立磨砂胶囊浮在壁纸上，
 * 这样滚动时只有 11 个小面积 backdrop-filter，比一整条 172×900 的
 * 大面板省 GPU（实测切页手感差别明显）。
 *
 * 卡片的毛玻璃不在这个文件里做，而是由 index.css 的
 * `:root[data-ui-style="glass"] .jelly-bounce-card` 统一覆盖，
 * 这样 59 处 LiquidGlassCard 调用点不用改就能整体换肤。
 */
export function GlassShell({ children }: { children: ReactNode }) {
  const items = useNavItems();
  const location = useLocation();
  const s = useSurface();
  const { getContrastTextColor } = useThemeColor();
  const activeText = getContrastTextColor();

  return (
    <>
      {/* 导航进场时短暂接管滚动条，避免首帧出现一条竖线 */}
      <Box
        as="nav"
        position="fixed"
        /* 顶栏 48px，导航紧贴其下：原来 top=104px 会在标题栏和导航之间
           留出 56px 空壁纸带，看起来就是"导航上方一块空白、衔接断开"。
           top=56 只留 8px，第一颗胶囊仍会顶在标题栏下缘；上下各加 10px 内边距
           （padding 会计入这个滚动容器的可滚动区域，margin 不会），
           首尾胶囊就有了 18px / 24px 的呼吸间距，滚到两端也不会被裁。
           短窗口里 10 颗 60px 胶囊放不下，index.css 的 .lunath-glass-nav
           媒体查询会把胶囊收到 58px、间距 12px，和这里的 padding 一起保证
           默认窗口首屏能完整看到「首页」和「设置」。 */
        top="3.5rem"
        bottom="0.875rem"
        pt="0.625rem"
        pb="0.625rem"
        left="0.125rem"
        w="clamp(5.25rem, 7.5vw, 5.875rem)"
        display="flex"
        flexDirection="column"
        gap="0.875rem"
        overflowY="auto"
        overflowX="hidden"
        zIndex={UI_Z.nav}
        className="lunath-glass-nav"
        sx={{
          scrollbarWidth: "none",
          "&::-webkit-scrollbar": { width: 0, height: 0 },
          WebkitOverflowScrolling: "touch",
        }}
      >
        {items.map((item, i) => {
          const isActive = item.path === location.pathname;
          return (
            <Box
              as={Link}
              key={item.path}
              to={item.path}
              aria-label={item.ariaLabel}
              title={item.shortLabel}
              display="block"
              className="lunath-glass-pill"
              style={{ "--nav-i": i } as CSSProperties}
            >
              <Flex
                as="span"
                w="100%"
                h="3.75rem"
                direction="column"
                align="center"
                justify="center"
                gap="0.1875rem"
                borderRadius="1.25rem"
                border="1px solid"
                borderColor={
                  isActive
                    ? "transparent"
                    : s.dark
                      ? "rgba(255,255,255,0.12)"
                      : "rgba(255,255,255,0.45)"
                }
                bg={
                  isActive
                    ? s.accentFill
                    : s.dark
                      ? "rgba(18,22,30,0.45)"
                      : "rgba(255,255,255,0.5)"
                }
                color={isActive ? activeText : s.text}
                boxShadow={
                  isActive
                    ? `0 0 0 2px ${s.accentFill}, 0 2px 10px rgba(0,0,0,0.08)`
                    : "0 2px 10px rgba(15,23,42,0.06)"
                }
                backdropFilter={isActive ? "none" : "blur(14px) saturate(160%)"}
                transition="transform .18s cubic-bezier(.34,1.56,.64,1), background-color .18s ease-out, color .18s ease-out, box-shadow .18s ease-out, border-color .18s ease-out"
                sx={{ WebkitBackdropFilter: isActive ? "none" : "blur(14px) saturate(160%)" }}
                _hover={{
                  transform: "translateY(-2px)",
                  bg: isActive
                    ? s.accentFill
                    : s.dark
                      ? "rgba(30,36,48,0.62)"
                      : "rgba(255,255,255,0.72)",
                }}
                _active={{ transform: "translateY(0) scale(0.95)" }}
              >
                <Box
                  display="flex"
                  flexShrink={0}
                  lineHeight={0}
                  opacity={isActive ? 1 : 0.85}
                  sx={{ "& img": { width: "1.25rem", height: "1.25rem", objectFit: "contain" } }}
                >
                  <NavGlyph
                    item={item}
                    size={20}
                    active={isActive}
                    accent={s.accent}
                    onAccent={activeText}
                  />
                </Box>
                <Text
                  fontSize="0.6875rem"
                  fontWeight={isActive ? 600 : 500}
                  letterSpacing="0.01em"
                  whiteSpace="nowrap"
                  lineHeight="1.1"
                  maxW="min(5.5rem, 100%)"
                  overflow="hidden"
                  textOverflow="ellipsis"
                >
                  {item.shortLabel}
                </Text>
              </Flex>
            </Box>
          );
        })}
      </Box>

      <ContentFrame
        paddingTop="3.75rem"
        paddingBottom="2.25rem"
        paddingLeft="calc(clamp(5.25rem, 7.5vw, 5.875rem) + 1.5rem)"
        paddingRight="1.875rem"
        maxWidth="min(97.5rem, 100%)"
      >
        {children}
      </ContentFrame>
    </>
  );
}
