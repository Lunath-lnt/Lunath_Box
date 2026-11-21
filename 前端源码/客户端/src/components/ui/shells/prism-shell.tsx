import { Box } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { GlassShell } from "./glass-shell";

/**
 * 棱镜晶体：与次元玻璃共用导航骨架，视觉差异由 index.css 的
 * `[data-ui-style="prism"]` 规则接管（斜切棱柱与菱形节点）。
 * 顶部不叠色散条，避免非整数缩放时模糊边缘被光栅化为横贯蓝线。
 */
export function PrismShell({ children }: { children: ReactNode }) {
  return (
    <>
      <GlassShell>{children}</GlassShell>
    </>
  );
}
