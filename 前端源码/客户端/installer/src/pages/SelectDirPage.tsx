import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuArrowLeft, LuChevronRight, LuFolderOpen, LuHardDrive } from "react-icons/lu";
import { checkDiskSpace, getDefaultInstallPath, listDrives, pickDirectory, type DriveEntry } from "../lib/bridge";
import { cx } from "../lib/classNames";

interface SelectDirPageProps {
  onDirChange: (dir: string) => void;
  onValidChange: (valid: boolean) => void;
  onShortcutChange?: (create: boolean) => void;
  createDesktopShortcut?: boolean;
  onInstall: () => void;
  onBack: () => void;
}

const REQUIRED_SPACE = 80_000_000;

function formatSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return (bytes / 1_000_000_000).toFixed(1) + " GB";
  if (bytes >= 1_000_000) return (bytes / 1_000_000).toFixed(0) + " MB";
  if (bytes >= 1_000) return (bytes / 1_000).toFixed(0) + " KB";
  return bytes + " B";
}

export default function SelectDirPage({
  onDirChange,
  onValidChange,
  onShortcutChange,
  createDesktopShortcut = true,
  onInstall,
  onBack,
}: SelectDirPageProps) {
  const { t } = useTranslation();
  const [dir, setDir] = useState("");
  const [available, setAvailable] = useState(-1);
  const [checking, setChecking] = useState(true);
  const [drives, setDrives] = useState<DriveEntry[]>([]);
  const [browseError, setBrowseError] = useState("");

  const checkSpace = async (path: string) => {
    try {
      setChecking(true);
      const space = await checkDiskSpace(path);
      setAvailable(space);
    } catch {
      setAvailable(0);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    getDefaultInstallPath()
      .then((path) => {
        if (cancelled) return;
        setDir(path);
        onDirChange(path);
        void checkSpace(path);
      })
      .catch(() => {
        if (!cancelled) setChecking(false);
      });
    // 文件夹对话框在部分机器上会被安全软件拦掉，这里同时把盘符列出来供直接点选
    listDrives()
      .then((list) => {
        if (!cancelled) setDrives(list);
      })
      .catch(() => {
        if (!cancelled) setDrives([]);
      });
    return () => {
      cancelled = true;
    };
    // 只在挂载时取一次默认目录
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const enoughSpace = available >= REQUIRED_SPACE;

  useEffect(() => {
    onValidChange(enoughSpace);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available]);

  const applyDir = (path: string) => {
    setDir(path);
    onDirChange(path);
    setAvailable(-1);
    void checkSpace(path);
  };

  /** 选定目录统一落到 LunathBox 子目录；已经叫这个名字的别再套一层 */
  const withAppFolder = (base: string) => {
    const trimmed = base.replace(/[\\/]+$/, "");
    return /lunathbox$/i.test(trimmed) ? trimmed : trimmed + "\\LunathBox";
  };

  const handleBrowse = async () => {
    setBrowseError("");
    try {
      const picked = await pickDirectory(t("dir_title"));
      if (picked) applyDir(withAppFolder(picked));
    } catch (error) {
      setBrowseError(t("dir_browse_failed") + " " + String(error));
    }
  };

  const canInstall = enoughSpace && !checking;

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">{t("dir_title")}</h1>
        <p className="page-sub">{t("dir_lead")}</p>
      </header>

      <div className="page-body page-body-tight">
        <div className="card">
          <div className="card-head">
            <LuFolderOpen size={14} aria-hidden="true" />
            <span>{t("dir_location")}</span>
          </div>

          <div className="path-row">
            <input
              className="path-input"
              type="text"
              value={dir}
              spellCheck={false}
              onChange={(event) => applyDir(event.target.value)}
              placeholder="C:\\Program Files\\LunathBox"
              aria-label={t("dir_location")}
            />
            <button type="button" className="btn btn-ghost btn-sm" onClick={handleBrowse}>
              {t("dir_browse")}
            </button>
          </div>

          {drives.length > 1 ? (
            <div className="drive-row">
              <span className="drive-label">
                <LuHardDrive size={12} aria-hidden="true" />
                {t("dir_drives")}
              </span>
              {drives.map((drive) => (
                <button
                  key={drive.letter}
                  type="button"
                  className={cx(
                    "drive-chip",
                    dir.toUpperCase().startsWith(drive.letter.toUpperCase() + ":") && "is-on"
                  )}
                  onClick={() => applyDir(withAppFolder(drive.letter + ":\\"))}
                  title={t("drive_free", { size: formatSize(drive.free) })}
                >
                  <span className="drive-letter">{drive.letter}:</span>
                  <span className="drive-free">{formatSize(drive.free)}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="stat-row">
            <div className="stat">
              <span className="stat-k">{t("dir_space")}</span>
              <span className="stat-v">
                {checking ? <span className="spinner spinner-sm" aria-hidden="true" /> : formatSize(available)}
              </span>
            </div>
            <span className="stat-divider" aria-hidden="true" />
            <div className="stat">
              <span className="stat-k">{t("dir_required")}</span>
              <span className="stat-v">{formatSize(REQUIRED_SPACE)}</span>
            </div>
          </div>

          {browseError ? <p className="alert alert-soft">{browseError}</p> : null}
          {!enoughSpace && !checking ? (
            <p className="alert">
              {t("dir_need_more", { size: formatSize(REQUIRED_SPACE) })}
            </p>
          ) : null}
        </div>

        <div className="card card-flat">
          <label className="switch-row">
            <span className="switch-copy">
              <span className="switch-title">{t("option_desktop_shortcut")}</span>
              <span className="switch-desc">{t("option_desktop_shortcut_desc")}</span>
            </span>
            <input
              type="checkbox"
              checked={createDesktopShortcut}
              onChange={(event) => onShortcutChange?.(event.target.checked)}
            />
            <span className="switch" aria-hidden="true" />
          </label>
        </div>
      </div>

      <footer className="page-foot page-foot-between">
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          <LuArrowLeft size={14} aria-hidden="true" />
          {t("btn_back")}
        </button>
        <button type="button" className="btn btn-primary" disabled={!canInstall} onClick={onInstall}>
          {t("btn_install")}
          <LuChevronRight size={14} aria-hidden="true" />
        </button>
      </footer>
    </section>
  );
}
