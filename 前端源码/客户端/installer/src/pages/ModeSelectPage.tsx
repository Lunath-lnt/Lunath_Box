import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LuCheck, LuChevronRight, LuFolderCog, LuRocket, LuSlidersHorizontal } from "react-icons/lu";
import LicensePage from "./LicensePage";
import { cx } from "../lib/classNames";
import { demoMode, queryParam } from "../lib/bridge";

interface ModeSelectPageProps {
  onQuick: () => void;
  onCustom: () => void;
  isUpgrade: boolean;
  ready: boolean;
  defaultDir: string;
}

export default function ModeSelectPage({ onQuick, onCustom, isUpgrade, ready, defaultDir }: ModeSelectPageProps) {
  const { t } = useTranslation();
  const [agreed, setAgreed] = useState(true);
  // 浏览器预览时 ?license=1 直接展开协议弹窗，方便逐页截图；Tauri 里恒为 false
  const [showLicense, setShowLicense] = useState(() => demoMode() && queryParam("license") === "1");

  const quickEnabled = agreed && ready;

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">{isUpgrade ? t("mode_update_title") : t("welcome_title")}</h1>
        <p className="page-sub">{isUpgrade ? t("mode_update_lead") : t("mode_lead")}</p>
      </header>

      <div className="page-body">
        <div className="choice-list">
          <button
            type="button"
            className={cx("choice", "choice-quick", !quickEnabled && "is-disabled")}
            disabled={!quickEnabled}
            onClick={onQuick}
          >
            <span className="choice-icon">
              {isUpgrade ? <LuFolderCog size={19} aria-hidden="true" /> : <LuRocket size={19} aria-hidden="true" />}
            </span>
            <span className="choice-body">
              <span className="choice-row">
                <span className="choice-title">{isUpgrade ? t("upgrade") : t("quick_install")}</span>
                <span className="badge badge-accent">
                  {isUpgrade ? t("existing_install") : t("recommended")}
                </span>
              </span>
              <span className="choice-desc">
                {isUpgrade ? t("mode_update_desc") : t("mode_quick_desc")}
              </span>
              <span className="choice-path" title={defaultDir || undefined}>
                {defaultDir || t("dir_detecting")}
              </span>
            </span>
            <LuChevronRight className="choice-go" size={17} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={cx("choice", !agreed && "is-disabled")}
            disabled={!agreed}
            onClick={onCustom}
          >
            <span className="choice-icon">
              <LuSlidersHorizontal size={19} aria-hidden="true" />
            </span>
            <span className="choice-body">
              <span className="choice-row">
                <span className="choice-title">{t("custom_install")}</span>
              </span>
              <span className="choice-desc">{t("mode_custom_desc")}</span>
              <span className="choice-path choice-path-muted">{t("mode_custom_hint")}</span>
            </span>
            <LuChevronRight className="choice-go" size={17} aria-hidden="true" />
          </button>
        </div>
      </div>

      <footer className="page-foot">
        <label className="check">
          <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
          <span className="check-box">
            <LuCheck size={11} aria-hidden="true" />
          </span>
          <span className="check-text">{t("agree_prefix")}</span>
        </label>
        <button type="button" className="link-btn" onClick={() => setShowLicense(true)}>
          {t("agree_terms_name")}
        </button>
        {agreed ? null : <span className="foot-hint">{t("agree_hint")}</span>}
      </footer>

      <LicensePage open={showLicense} onClose={() => setShowLicense(false)} />
    </section>
  );
}
