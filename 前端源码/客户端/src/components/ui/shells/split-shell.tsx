import { Box, Flex, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useNavItems } from "@/hooks/use-nav-items";
import { useThemeColor } from "@/contexts/theme-color-context";
import { ContentFrame, NavGlyph, useSurface } from "./shared";

/** 左右分栏：窄侧栏常驻左侧，内容区右半边铺开，适合宽屏操控 */
export function SplitShell({ children }: { children: ReactNode }) {
  const items = useNavItems();
  const location = useLocation();
  const s = useSurface();
  const { getContrastTextColor } = useThemeColor();
  const activeText = getContrastTextColor();

  return (
    <Flex h="100vh" w="100vw" overflow="hidden">
      {/* 左侧窄导航 */}
      <Flex
        direction="column"
        w="56px"
        flexShrink={0}
        bg={s.dark ? "rgba(10,14,20,0.92)" : "rgba(248,250,252,0.92)"}
        borderRight="1px solid"
        borderColor={s.border}
        py={3}
        gap={1}
        align="center"
      >
        {items.map((item) => {
          const active = location.pathname === item.path || location.pathname.startsWith(item.path + "/");
          return (
            <Link key={item.path} to={item.path} style={{ textDecoration: "none" }}>
              <Flex
                direction="column"
                align="center"
                justify="center"
                w="44px"
                h="44px"
                borderRadius="10px"
                bg={active ? s.accent : "transparent"}
                color={active ? activeText : s.muted}
                transition="all 0.15s"
                _hover={{ bg: active ? s.accent : s.panel, color: active ? activeText : s.text }}
              >
                <NavGlyph item={item} size={20} />
                <Text fontSize="9px" mt={0.5} noOfLines={1}>
                  {item.shortLabel}
                </Text>
              </Flex>
            </Link>
          );
        })}
      </Flex>
      {/* 右侧内容区 */}
      <Box flex={1} overflow="auto" id="app-main-scroll">
        <ContentFrame paddingTop="18px" paddingBottom="36px" paddingLeft="24px" paddingRight="24px" maxWidth="1480px">
          {children}
        </ContentFrame>
      </Box>
    </Flex>
  );
}