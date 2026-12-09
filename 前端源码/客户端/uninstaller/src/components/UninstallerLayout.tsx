import type { ReactNode } from "react";
import TitleBar from "./TitleBar";
import StepRail from "./StepRail";
import type { Theme } from "../App";

interface UninstallerLayoutProps {
  step: number;
  version: string;
  theme: Theme;
  isDemo: boolean;
  onToggleTheme: () => void;
  children: ReactNode;
}

/**
 * 卸载器外壳：与安装器逐像素对齐——同一套 .app / .backdrop 柔光 / .workspace 布局、
 * 同款标题栏与左侧步骤栏。v13.2.0 之前这里是另一套 .installer-app + 角落 logo 的设计，
 * 和安装器明显不像同一款软件，这一版统一过来。
 */
export default function UninstallerLayout({
  step,
  version,
  theme,
  isDemo,
  onToggleTheme,
  children,
}: UninstallerLayoutProps) {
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
        <StepRail currentStep={step} />
        <main className="stage">{children}</main>
      </div>
    </div>
  );
}
