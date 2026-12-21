"use client";

import { Box, HStack, Text, useColorModeValue } from "@chakra-ui/react";
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ChangelogGroup } from "@/lib/changelog";

// 与官网更新日志页同一套配色：第 1 组绿 / 第 2 组琥珀 / 第 3 组蓝，超出按序循环。
const GROUP_ACCENTS = ["#22c55e", "#f59e0b", "#3b82f6"];

interface ChangelogGroupsProps {
  groups: ChangelogGroup[];
  /** 无分组结构时的纯文本兜底 */
  body?: string;
  /** 给定高度时内部滚动，用于弹窗等空间受限的容器 */
  maxH?: string;
  emptyText?: string;
  /** 滚动条用主题色，和页面其它滚动区保持一致 */
  accentColor?: string;
  /** 固定列数（弹窗等窄容器传 1）；不传则宽屏三栏、窄屏单栏 */
  columns?: number;
  /** 是否允许点击分组标题折叠条目 */
  collapsible?: boolean;
}

/** 更新日志分组展示：三段分栏，每段一个带色小标题和圆点列表 */
export function ChangelogGroups({ groups, body, maxH, emptyText, accentColor, columns, collapsible = false }: ChangelogGroupsProps) {
  const titleColor = useColorModeValue("gray.700", "#ffffff");
  const itemColor = useColorModeValue("gray.600", "gray.300");
  const cardBg = useColorModeValue("rgba(0, 0, 0, 0.03)", "rgba(255, 255, 255, 0.05)");
  const cardBorder = useColorModeValue("gray.200", "#2a2a2a");
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());

  if (!groups.length) {
    return (
      <Text color={titleColor} fontSize="sm" lineHeight="1.8" wordBreak="break-word" whiteSpace="pre-wrap">
        {body || emptyText || ""}
      </Text>
    );
  }

  const wrapStyle = maxH
    ? { maxH, overflowY: "auto" as const, pr: "6px" }
    : undefined;

  return (
    <Box
      {...wrapStyle}
      display="grid"
      gridTemplateColumns={
        columns
          ? `repeat(${columns}, 1fr)`
          : { base: "1fr", xl: `repeat(${Math.min(groups.length, 3)}, 1fr)` }
      }
      gap={3}
      alignItems="start"
      sx={{
        scrollbarGutter: "stable",
        "&::-webkit-scrollbar": { width: "4px" },
        "&::-webkit-scrollbar-track": { background: "transparent" },
        "&::-webkit-scrollbar-thumb": {
          background: accentColor ? `${accentColor}88` : "rgba(128,128,128,0.45)",
          borderRadius: "2px",
        },
        "&::-webkit-scrollbar-thumb:hover": accentColor ? { background: accentColor } : undefined,
      }}
    >
      {groups.map((group, gi) => {
        const accent = GROUP_ACCENTS[gi % GROUP_ACCENTS.length];
        const isCollapsed = collapsible && collapsed.has(gi);
        const toggle = () => {
          if (!collapsible) return;
          setCollapsed((previous) => {
            const next = new Set(previous);
            if (next.has(gi)) next.delete(gi);
            else next.add(gi);
            return next;
          });
        };
        return (
          <Box key={`${group.label}-${gi}`} p={4} borderRadius="lg" bg={cardBg} border="1px solid" borderColor={cardBorder}>
            <HStack
              as="button"
              type="button"
              role="button"
              tabIndex={collapsible ? 0 : -1}
              aria-expanded={collapsible ? !isCollapsed : undefined}
              spacing={1.5}
              w="full"
              align="center"
              mb={isCollapsed ? 0 : 2}
              color={accent}
              cursor={collapsible ? "pointer" : "default"}
              bg="transparent"
              border="none"
              p={0}
              textAlign="left"
              onClick={toggle}
              onKeyDown={(event) => {
                if (!collapsible || (event.key !== "Enter" && event.key !== " ")) return;
                event.preventDefault();
                toggle();
              }}
              _focusVisible={{ outline: "2px solid", outlineColor: accent, outlineOffset: "3px", borderRadius: "sm" }}
            >
              {collapsible && (isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />)}
              <Text
                fontSize="xs"
                fontWeight="bold"
                letterSpacing="0.12em"
                color={accent}
                userSelect="none"
              >
                {`· ${group.label}`}
              </Text>
              <Box flex={1} />
              {collapsible && (
                <Text fontSize="10px" color={accent} opacity={0.8} userSelect="none">
                  {group.items.length}
                </Text>
              )}
            </HStack>
            {!isCollapsed && (
              <Box>
                {group.items.map((item, ii) => (
                  <HStack key={`${gi}-${ii}`} align="start" spacing={2} py="3px">
                    <Box w="6px" h="6px" borderRadius="full" bg={accent} opacity={0.6} mt="7px" flexShrink={0} />
                    <Text fontSize="sm" color={itemColor} lineHeight="1.7" wordBreak="break-word">
                      {item}
                    </Text>
                  </HStack>
                ))}
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
