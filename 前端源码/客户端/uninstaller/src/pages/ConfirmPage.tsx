import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { LuTriangleAlert } from "react-icons/lu";
import { demoMode } from "../lib/bridge";

interface ConfirmPageProps {
  onStart: () => void;
  error?: string;
}

export default function ConfirmPage({ onStart, error }: ConfirmPageProps) {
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
