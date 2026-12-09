import { useTranslation } from "react-i18next";
import { LuTriangleAlert } from "react-icons/lu";

interface BlockingModalProps {
  open: boolean;
  processes: string[];
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * v13.2.1：卸载前发现有进程占用安装目录时，先问用户再关。
 * 旧行为是直接 taskkill 强杀，用户什么都没点程序就没了；现在改成明确列出进程名，
 * 由用户决定「关闭并继续」还是自己先关。
 * 样式复用安装器的 .modal 一族，与确认框/协议框同一套观感。
 */
export default function BlockingModal({ open, processes, onConfirm, onCancel }: BlockingModalProps) {
  const { t } = useTranslation();
  if (!open) return null;

  return (
    <div className="modal-overlay" role="presentation">
      <div className="modal modal-narrow" role="dialog" aria-modal="true" aria-labelledby="blocking-title">
        <header className="modal-head">
          <div>
            <h2 className="modal-title" id="blocking-title">{t("blocking_title")}</h2>
            <p className="modal-sub">{t("blocking_desc")}</p>
          </div>
        </header>

        <div className="modal-scroll">
          <div className="card card-flat">
            <ul className="blocking-list">
              {processes.map((name) => (
                <li key={name}>
                  <LuTriangleAlert size={13} aria-hidden="true" />
                  <span>{name}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <footer className="modal-foot">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
            {t("blocking_cancel")}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onConfirm}>
            {t("blocking_kill")}
          </button>
        </footer>
      </div>
    </div>
  );
}
