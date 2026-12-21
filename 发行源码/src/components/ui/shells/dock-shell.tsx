import { Box, Flex, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useNavItems } from "@/hooks/use-nav-items";
import { ContentFrame, NavGlyph, useSurface, StyleWash } from "./shared";
import { Link } from "react-router-dom";
import { UI_Z } from "@/lib/ui-layers";

/** 悬浮坞：导航收进底部胶囊，内容全宽铺开 */
export function DockShell({ children }: { children: ReactNode }) {
  const items = useNavItems();
  const location = useLocation();
  const s = useSurface();
  const active = items.find((i) => i.path === location.pathname);

  return (
    <>
      <StyleWash kind="dock" />
      <ContentFrame paddingTop="3.5rem" paddingBottom="7rem" paddingLeft="2rem" paddingRight="2rem" maxWidth="min(87.5rem, 100%)" centerContent>
        {children}
      </ContentFrame>

      <Flex
        position="fixed"
        left="50%"
        bottom="18px"
        transform="translateX(-50%)"
        align="center"
        gap={1}
        px={3}
        py={2}
        borderRadius="999px"
        bg={s.panel}
        border="1px solid"
        borderColor={s.border}
        boxShadow={s.dark ? "0 18px 48px rgba(0,0,0,0.55)" : "0 14px 36px rgba(15,23,42,0.14)"}
        backdropFilter="blur(22px) saturate(160%)"
        zIndex={UI_Z.nav}
        className="lunath-dock"
      >
        {items.map((item) => {
          const isActive = item.path === location.pathname;
          return (
            <Link key={item.path} to={item.path} aria-label={item.ariaLabel} className="lunath-dock-item">
              <Flex
                as="span"
                boxSize="44px"
                align="center"
                justify="center"
                borderRadius="999px"
                color={isActive ? s.dark ? "#0b0b0b" : "#FFFFFF" : s.text}
                bg={isActive ? s.accentFill : "transparent"}
                transition="transform .16s ease-out, background .16s ease-out, color .16s ease-out"
                _hover={{ transform: "translateY(-6px) scale(1.1)" }}
              >
                <NavGlyph
                  item={item}
                  size={21}
                  active={isActive}
                  accent={s.accent}
                  onAccent={s.dark ? "#0b0b0b" : "#FFFFFF"}
                />
              </Flex>
            </Link>
          );
        })}
      </Flex>

      {active && (
        <Text
          position="fixed"
          left="50%"
          bottom="76px"
          transform="translateX(-50%)"
          fontSize="0.75rem"
          letterSpacing="0.08em"
          color={s.muted}
          zIndex={UI_Z.nav}
          pointerEvents="none"
        >
          {active.shortLabel}
        </Text>
      )}
    </>
  );
}
