import { Box } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { GlassShell } from "./glass-shell";

/**
 * 棱镜晶体：与次元玻璃共用导航骨架，视觉差异由 index.css 的
 * `[data-ui-style="prism"]` 规则接管（斜切棱柱、菱形节点、顶部色散光带）。
 * 顶部光带单独渲染一层，避免改 GlassShell 的结构。
 */
export function PrismShell({ children }: { children: ReactNode }) {
  return (
    <>
      {/* 顶部色散光带：8px 柔光带（CSS 里羽化＋羽化边缘），不再是 2px 硬线 */}
      <Box
        className="lunath-prism-aura"
        position="fixed"
        left="0"
        top="46px"
        right="0"
        h="0.5rem"
        zIndex={998}
        pointerEvents="none"
      />
      <GlassShell>{children}</GlassShell>
    </>
  );
}
