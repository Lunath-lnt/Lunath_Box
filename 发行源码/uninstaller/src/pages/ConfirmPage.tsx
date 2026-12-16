import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { LuTriangleAlert } from "react-icons/lu";
import { demoMode } from "../lib/bridge";

interface ConfirmPageProps {
  onStart: () => void;
  error?: string;
  /** 是否保留用户数据（设置、登录状态、日志与缓存）；默认不勾 */
  keepUserData: boolean;
  onKeepUserDataChange: (next: boolean) => void;
}

export default function ConfirmPage({ onStart, error, keepUserData, onKeepUserDataChange }: ConfirmPageProps) {
  const { t } = useTranslation();
  const [installDir, setInstallDir] = useState("");

  useEffect(() => {
    if (demoMode()) {
      setInstallDir("C:\\Program Files\\LunathBox");
      return;
    }
    invoke<{ install_dir: string }>("get_install_info")
      .then((info) => setInstallDir(info.install_dir))
      .catch(() => setInstallDir("—"));
  }, []);

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">{t("confirm_title")}</h1>
        <p className="page-sub">{t("confirm_desc")}</p>
      </header>

      <div className="page-body">
        <div className="card card-flat">
          <div className="alert alert-soft">
            <span className="error-icon">
              <LuTriangleAlert size={14} aria-hidden="true" />
            </span>
            <span className="error-text">{t("confirm_warning")}</span>
          </div>

          <div className="target-line">
            <span className="target-k">{t("confirm_location")}</span>
            <span className="target-v" title={installDir || undefined}>{installDir || "—"}</span>
          </div>

          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 10,
              marginTop: 14,
              paddingTop: 12,
              borderTop: "1px solid currentColor",
              borderColor: "rgba(127,127,127,0.25)",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={keepUserData}
              onChange={(e) => onKeepUserDataChange(e.target.checked)}
              style={{ marginTop: 2, accentColor: "#3b82f6", width: 14, height: 14 }}
            />
            <span>
              <span style={{ display: "block", fontSize: 13 }}>{t("confirm_keep_data")}</span>
              <span style={{ display: "block", fontSize: 11, opacity: 0.6, marginTop: 2 }}>
                {t("confirm_keep_data_hint")}
              </span>
            </span>
          </label>
        </div>

        {error ? (
          <div className="error-box">
            <span className="error-icon">
              <LuTriangleAlert size={14} aria-hidden="true" />
            </span>
            <p className="error-text">{error}</p>
          </div>
        ) : null}
      </div>

      <footer className="page-foot page-foot-end">
        <button type="button" className="btn btn-primary" onClick={onStart}>
          {t("confirm_btn")}
        </button>
      </footer>
    </section>
  );
}
