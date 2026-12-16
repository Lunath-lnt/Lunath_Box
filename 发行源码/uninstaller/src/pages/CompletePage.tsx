import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LuCheck } from "react-icons/lu";
import { demoMode } from "../lib/bridge";

export default function CompletePage() {
  const { t } = useTranslation();

  const handleClose = async () => {
    if (demoMode()) return;
    // 先让系统在后台把这个卸载器自身删掉，再立即关窗口
    invoke("self_delete").catch(() => {});
    getCurrentWindow().close().catch(() => {});
  };

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">{t("complete_title")}</h1>
        <p className="page-sub">{t("complete_desc")}</p>
      </header>

      <div className="page-body page-body-center">
        <div className="finish-badge">
          <LuCheck size={22} aria-hidden="true" />
        </div>
      </div>

      <footer className="page-foot page-foot-end">
        <button type="button" className="btn btn-primary" onClick={handleClose}>
          {t("complete_btn")}
        </button>
      </footer>
    </section>
  );
}
