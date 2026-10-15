import { Box, Flex, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useNavItems } from "@/hooks/use-nav-items";
import { ContentFrame, useSurface, StyleWash } from "./shared";

/** 素纸：极窄文字导航、大留白、无玻璃拟态 */
export function PaperShell({ children }: { children: ReactNode }) {
  const items = useNavItems();
  const location = useLocation();
  const s = useSurface();
  const current = items.find((i) => i.path === location.pathname);

  return (
    <>
      <StyleWash kind="paper" />
      <Box
        position="fixed"
        top="48px"
        left="0"
        bottom="0"
        w="168px"
        px={5}
        py={8}
        borderRight="1px solid"
        borderColor={s.border}
        zIndex={996}
        className="lunath-paper-nav"
      >
        {items.map((item) => {
          const isActive = item.path === location.pathname;
          return (
            <Link key={item.path} to={item.path} aria-label={item.ariaLabel}>
              <Box as="span" display="block" mb={4}>
                <Text
                  fontSize="13px"
                  fontWeight={isActive ? 600 : 400}
                  letterSpacing="0.04em"
                  color={isActive ? s.accent : s.text}
                  opacity={isActive ? 1 : 0.78}
                  borderBottom={isActive ? "1px solid" : "1px solid transparent"}
                  borderColor={isActive ? s.accent : "transparent"}
                  pb="2px"
                  display="inline-block"
                  transition="color .15s ease-out, opacity .15s ease-out"
                  _hover={{ opacity: 1 }}
                >
                  {item.shortLabel}
                </Text>
              </Box>
            </Link>
          );
        })}
      </Box>

      <ContentFrame paddingTop="92px" paddingBottom="64px" paddingLeft="212px" paddingRight="48px" maxWidth="920px">
        <Box mb={6}>
          <Text fontSize="26px" fontWeight={300} letterSpacing="0.01em" color={s.text} lineHeight="1.25">
            {current?.shortLabel ?? "总览"}
          </Text>
          <Box h="1px" bg={s.border} mt={3} />
        </Box>
        {children}
      </ContentFrame>
    </>
  );
}
