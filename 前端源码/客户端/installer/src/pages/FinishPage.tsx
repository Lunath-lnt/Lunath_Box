import { useTranslation } from "react-i18next";
import { LuBookOpen, LuCheck, LuRocket } from "react-icons/lu";
import { closeInstallerWindow, launchInstalledApp, openExtensionGuide, scheduleInstallerCleanup } from "../lib/bridge";

interface FinishPageProps {
  targetDir: string;
  version: string;
  createDesktopShortcut: boolean;
}

export default function FinishPage({ targetDir, version, createDesktopShortcut }: FinishPageProps) {
  const { t } = useTranslation();

  // 关闭前统一调度安装程序自删除（仅在更新场景生效，逻辑在 installer.rs）
  const closeSelf = async () => {
    try {
      await scheduleInstallerCleanup();
    } catch {
      // 清理调度失败不影响关窗
    }
    await closeInstallerWindow();
  };

  const handleGuide = async () => {
    try {
      await openExtensionGuide(targetDir);
    } catch (e) {
      console.error("打开浏览器扩展教程失败:", e);
    }
  };

  const handleLaunch = async () => {
    try {
      await launchInstalledApp(targetDir);
    } catch {
      // 启动失败也要允许用户正常关掉安装器
    }
    await closeSelf();
  };

  return (
    <section className="page">
      <div className="page-body page-body-center">
        <div className="finish-hero">
          <span className="finish-badge">
            <LuCheck size={24} aria-hidden="true" />
          </span>
          <h1 className="finish-title">{t("finish_title")}</h1>
          <p className="finish-lead">{t("finish_lead")}</p>
        </div>

        <div className="card finish-card">
          <dl className="facts">
            <div className="fact">
              <dt>{t("finish_version")}</dt>
              <dd>{version || "—"}</dd>
            </div>
            <div className="fact">
              <dt>{t("finish_path")}</dt>
              <dd className="fact-path" title={targetDir}>
                {targetDir || "—"}
              </dd>
            </div>
          </dl>

          <ul className="finish-list">
            <li>
              <LuCheck size={12} aria-hidden="true" />
              {t("finish_item_files")}
            </li>
            <li>
              <LuCheck size={12} aria-hidden="true" />
              {t("finish_item_shortcuts")}
            </li>
            <li>
              <LuCheck size={12} aria-hidden="true" />
              {t("finish_item_uninstall")}
            </li>
          </ul>

          {createDesktopShortcut ? null : <p className="hint-text">{t("finish_no_desktop")}</p>}
        </div>
      </div>

      <footer className="page-foot page-foot-end">
        <button type="button" className="btn btn-ghost extension-guide-entry" onClick={() => void handleGuide()}>
          <LuBookOpen size={16} aria-hidden="true" />
          {t("finish_extension_guide")}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => void closeSelf()}>
          {t("finish_done")}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void handleLaunch()}>
          <LuRocket size={15} aria-hidden="true" />
          {t("launch_now")}
        </button>
      </footer>
    </section>
  );
}
