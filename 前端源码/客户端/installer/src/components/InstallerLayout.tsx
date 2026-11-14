import type { ReactNode } from "react";
import TitleBar from "./TitleBar";
import StepIndicator from "./StepIndicator";
import type { Theme } from "../App";

interface InstallerLayoutProps {
  step: number;
  version: string;
  theme: Theme;
  isDemo: boolean;
  onToggleTheme: () => void;
  onClose: () => void;
  children: ReactNode;
}

/**
 * 安装器外壳：左侧常驻步骤栏 + 右侧分步内容。
 * 背景是两团缓慢漂浮的柔光（.orb），给毛玻璃卡片提供层次，不参与交互。
 */
export default function InstallerLayout({
  step,
  version,
  theme,
  isDemo,
  onToggleTheme,
  children,
}: InstallerLayoutProps) {
  return (
    <div className="app">
      <div className="backdrop" aria-hidden="true">
        <span className="orb orb-a" />
        <span className="orb orb-b" />
        <span className="orb orb-c" />
        <span className="backdrop-grid" />
      </div>

      <TitleBar theme={theme} version={version} isDemo={isDemo} onToggleTheme={onToggleTheme} />

      <div className="workspace">
        <StepIndicator currentStep={step} />
        <main className="stage">{children}</main>
      </div>
    </div>
  );
}
