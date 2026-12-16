import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { LuInfo, LuMinus, LuMoon, LuSun, LuX } from "react-icons/lu";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../lib/bridge";
import type { Theme } from "../App";

interface TitleBarProps {
  theme: Theme;
  version: string;
  isDemo: boolean;
  onToggleTheme: () => void;
}

export default function TitleBar({ theme, version, isDemo, onToggleTheme }: TitleBarProps) {
  const { t } = useTranslation();

  const handleDrag = useCallback(async (event: React.MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, label")) return;
    if (!isTauri()) return;
    try {
      await getCurrentWindow().startDragging();
    } catch {
      // 拖动失败不影响按钮可用
    }
  }, []);

  const handleMinimize = useCallback(async () => {
    if (!isTauri()) return;
    try {
      await getCurrentWindow().minimize();
    } catch {
      // 忽略
    }
  }, []);

  const handleClose = useCallback(async () => {
    if (!isTauri()) return;
    try {
      await getCurrentWindow().close();
    } catch {
      // 忽略
    }
  }, []);

  const logoSrc = theme === "dark" ? "/logo/LunathBoxW.png" : "/logo/LunathBoxB.png";

  return (
    <header className="titlebar" onMouseDown={handleDrag}>
      <div className="tb-brand">
        <span className="tb-logo-wrap">
          <img className="tb-logo" src={logoSrc} alt="" draggable={false} />
        </span>
        <span className="tb-name">Lunath Box</span>
        <span className="tb-dot" aria-hidden="true" />
        <span className="tb-sub">{t("app_installer")}</span>
        {version ? <span className="tb-version">v{version}</span> : null}
      </div>

      <div className="tb-actions">
        {isDemo ? (
          <span className="demo-chip" title={t("demo_mode_hint")}>
            <LuInfo size={12} aria-hidden="true" />
            {t("demo_mode")}
          </span>
        ) : null}

        <button
          type="button"
          className="tb-btn"
          onClick={onToggleTheme}
          aria-label={t("theme_toggle")}
          title={t("theme_toggle")}
        >
          {theme === "dark" ? <LuSun size={16} aria-hidden="true" /> : <LuMoon size={16} aria-hidden="true" />}
        </button>

        <span className="tb-divider" aria-hidden="true" />

        <button type="button" className="tb-btn" onClick={handleMinimize} aria-label={t("minimize")} title={t("minimize")}>
          <LuMinus size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="tb-btn tb-btn-close"
          onClick={handleClose}
          aria-label={t("close")}
          title={t("close")}
        >
          <LuX size={16} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
