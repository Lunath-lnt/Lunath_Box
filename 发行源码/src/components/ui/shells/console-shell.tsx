import { Box, Flex, Text } from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useColorMode } from "@chakra-ui/react";
import { useNavItems } from "@/hooks/use-nav-items";
import { APP_VERSION_TAG } from "@/lib/app-version";
import { UI_Z } from "@/lib/ui-layers";
import { ContentFrame, NavGlyph, useSurface, StyleWash } from "./shared";

const MONO = "ui-monospace, Consolas, 'Cascadia Mono', Menlo, monospace";
const GROUP_ORDER: Array<"系统" | "优化" | "娱乐" | "其他"> = ["系统", "优化", "娱乐", "其他"];
/** 分组小标题用等宽大写拉丁标签，比直接把中文 .toUpperCase()（无变化、还占更窄字号）易读 */
const GROUP_TAG: Record<(typeof GROUP_ORDER)[number], string> = {
  系统: "SYSTEM",
  优化: "OPTIMIZE",
  娱乐: "FUN",
  其他: "TOOLS",
};

/** 任务控制台：左侧分组导航 + 等宽排版 + 底部状态栏 */
export function ConsoleShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const items = useNavItems();
  const location = useLocation();
  const s = useSurface();
  const { colorMode } = useColorMode();

  return (
    <>
      <StyleWash kind="console" />
      {/* 左栏铺到 y=0，与透明标题栏连成一条完整的左列：
          原来从 48px 起板，顶部那条裸壁纸把搜索框和面板截成两段，衔接生硬。
          内容从 56px 起（顶栏之下），标签不会钻进拖动条。 */}
      <Flex
        position="fixed"
        top="0"
        left="0"
        bottom="1.625rem"
        w="clamp(13rem, 18vw, 14.75rem)"
        direction="column"
        px={3}
        pt="3.5rem"
        pb={4}
        overflowY="auto"
        bg={s.dark ? "rgba(10,14,18,0.86)" : "rgba(248,250,252,0.9)"}
        borderRight="1px solid"
        borderColor={s.border}
        backdropFilter="blur(14px)"
        zIndex={UI_Z.nav}
        className="lunath-console-nav"
        sx={{ scrollbarWidth: "none" }}
      >
        <Text fontFamily={MONO} fontSize="0.6875rem" letterSpacing="0.16em" color={s.accent} mb={1}>
          LUNATH//CONSOLE
        </Text>
        <Box h="1px" bg={s.border} mb={4} />

        {GROUP_ORDER.map((group) => {
          const rows = items.filter((i) => i.group === group);
          if (rows.length === 0) return null;
          return (
            <Box key={group} mb={5}>
              <Text
                fontFamily={MONO}
                fontSize="0.625rem"
                letterSpacing="0.14em"
                color={s.muted}
                mb={1.5}
              >
                {GROUP_TAG[group]} · {group}
              </Text>
              {rows.map((item) => {
                const isActive = item.path === location.pathname;
                return (
                  <Link key={item.path} to={item.path} aria-label={item.ariaLabel}>
                    <Flex
                      align="center"
                      gap={2.5}
                      h="1.875rem"
                      pl={2}
                      borderLeft="2px solid"
                      borderColor={isActive ? s.accentFill : "transparent"}
                      bg={
                        isActive
                          ? s.dark
                            ? "rgba(255,255,255,0.06)"
                            : "rgba(15,23,42,0.05)"
                          : "transparent"
                      }
                      color={isActive ? s.accent : s.text}
                      transition="background .14s ease-out, border-color .14s ease-out"
                      _hover={{ bg: s.dark ? "rgba(255,255,255,0.05)" : "rgba(15,23,42,0.04)" }}
                    >
                      <Box display="flex" opacity={isActive ? 1 : 0.7}>
                        <NavGlyph
                          item={item}
                          size={15}
                          active={isActive}
                          accent={s.accent}
                        />
                      </Box>
                      <Text fontFamily={MONO} fontSize="0.78125rem" letterSpacing="0.02em">
                        {item.shortLabel}
                      </Text>
                    </Flex>
                  </Link>
                );
              })}
            </Box>
          );
        })}
      </Flex>

      <ContentFrame paddingTop="3rem" paddingBottom="2.75rem" paddingLeft="calc(clamp(13rem, 18vw, 14.75rem) + 1.5rem)" paddingRight="1.75rem">
        {children}
      </ContentFrame>

      <Flex
        position="fixed"
        bottom="0"
        left="0"
        right="0"
        h="1.625rem"
        align="center"
        gap={4}
        px={3}
        pl="calc(clamp(13rem, 18vw, 14.75rem) + 0.75rem)"
        fontFamily={MONO}
        fontSize="0.6875rem"
        color={s.muted}
        bg={s.dark ? "rgba(10,14,18,0.9)" : "rgba(248,250,252,0.92)"}
        borderTop="1px solid"
        borderColor={s.border}
        zIndex={UI_Z.nav}
      >
        <Text as="span" color={s.accent}>
          {items.find((i) => i.path === location.pathname)?.shortLabel ?? location.pathname}
        </Text>
        <Text as="span">Lunath Box {APP_VERSION_TAG}</Text>
        <Text as="span" ml="auto">
          {colorMode === "dark" ? "DARK" : "LIGHT"} {t("consoleShell.suffix")}</Text>
      </Flex>
    </>
  );
}
