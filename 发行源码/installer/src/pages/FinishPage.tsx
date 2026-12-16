import { useTranslation } from "react-i18next";
import { LuBookOpen, LuCheck, LuRocket } from "react-icons/lu";
import { closeInstallerWindow, hideInstallerWindow, launchInstalledApp, openExtensionGuide } from "../lib/bridge";

interface FinishPageProps {
  targetDir: string;
  version: string;
  createDesktopShortcut: boolean;
}

export default function FinishPage({ targetDir, version, createDesktopShortcut }: FinishPageProps) {
  const { t } = useTranslation();

  const closeSelf = async () => {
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
    // 点下就先把窗口藏掉：启动主程序在后台跑，用户感知是立刻消失，
    // 不用盯着完成页干等。进程随后由关闭链路收尾，另有强制退出兜底。
    void hideInstallerWindow();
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
