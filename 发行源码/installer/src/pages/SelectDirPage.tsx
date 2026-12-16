import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuArrowLeft, LuChevronRight, LuFolderOpen, LuHardDrive } from "react-icons/lu";
import { checkDiskSpace, getDefaultInstallPath, listDrives, pickDirectory, type DriveEntry } from "../lib/bridge";
import { cx } from "../lib/classNames";

interface SelectDirPageProps {
  onDirChange: (dir: string) => void;
  onValidChange: (valid: boolean) => void;
  onInstall: () => void;
  onBack: () => void;
}

const REQUIRED_SPACE = 80_000_000;

/** 路径里不允许出现的字符（冒号只允许出现在盘符之后，这里先剔除盘符再判） */
const ILLEGAL_PATH_CHARS = /[<>:"|?*]/;
const MAX_PATH_LENGTH = 260;
/** 归一化后命中即拦截的系统受保护目录（盘符之后的尾部路径） */
const PROTECTED_PATH_TAILS = [
  "\\windows",
  "\\windows\\system32",
  "\\program files",
  "\\program files (x86)",
  "\\programdata",
  "\\users",
  "\\program files\\windowsapps",
];

function formatSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return (bytes / 1_000_000_000).toFixed(1) + " GB";
  if (bytes >= 1_000_000) return (bytes / 1_000_000).toFixed(0) + " MB";
  if (bytes >= 1_000) return (bytes / 1_000).toFixed(0) + " KB";
  return bytes + " B";
}

/** 去掉引号/首尾空白/尾部分隔符，结尾统一补应用子目录 LunathBox；已叫这个名字的不再套一层 */
function normalizeInstallDir(raw: string): string {
  const trimmed = raw.trim().replace(/^"|"$/g, "").replace(/[\\/]+$/, "");
  return /lunathbox$/i.test(trimmed) ? trimmed : trimmed + "\\LunathBox";
}

/** 校验安装目录；返回 null 表示通过，否则给出原因键（empty/illegal/long/root/protected） */
function validateInstallDir(raw: string): string | null {
  const trimmed = raw.trim().replace(/^"|"$/g, "").trim();
  if (!trimmed) return "empty";
  const body = trimmed.replace(/^[A-Za-z]:/, "");
  if (ILLEGAL_PATH_CHARS.test(body)) return "illegal";
  if (trimmed.length > MAX_PATH_LENGTH) return "long";
  const noSep = trimmed.replace(/[\\/]+$/, "");
  if (/^[A-Za-z]:[\\/]?$/.test(noSep)) return "root";
  const tail = noSep.toLowerCase().replace(/^[a-z]:/, "");
  if (PROTECTED_PATH_TAILS.includes(tail)) return "protected";
  return null;
}

export default function SelectDirPage({
  onDirChange,
  onValidChange,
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
        const normalized = normalizeInstallDir(path);
        setDir(normalized);
        onDirChange(normalized);
        void checkSpace(normalized);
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
  const dirIssue = validateInstallDir(dir);
  const dirValid = dirIssue === null;

  useEffect(() => {
    onValidChange(dirValid && enoughSpace);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available, dirValid]);

  const applyDir = (raw: string) => {
    const normalized = normalizeInstallDir(raw);
    setDir(normalized);
    onDirChange(normalized);
    setAvailable(-1);
    void checkSpace(normalized);
  };

  const handleInputChange = (raw: string) => {
    setDir(raw);
    const normalized = normalizeInstallDir(raw);
    onDirChange(dirValid ? normalized : "");
    setAvailable(-1);
    void checkSpace(normalized);
  };

  const handleBrowse = async () => {
    setBrowseError("");
    try {
      const picked = await pickDirectory(t("dir_title"));
      if (picked) applyDir(picked);
    } catch (error) {
      setBrowseError(t("dir_browse_failed") + " " + String(error));
    }
  };

  const canInstall = dirValid && enoughSpace && !checking;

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
              onChange={(event) => handleInputChange(event.target.value)}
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
                  onClick={() => applyDir(drive.letter + ":\\")}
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
          {dirIssue && !checking ? (
            <p className="alert">{t("dir_invalid")}</p>
          ) : null}
          {!enoughSpace && !checking ? (
            <p className="alert">
              {t("dir_need_more", { size: formatSize(REQUIRED_SPACE) })}
            </p>
          ) : null}
        </div>

        {/* v13.2.1：快捷方式勾选统一收到首页（与「我阅读并同意」同一套勾选框），
            这里不再重复问一次，避免同一个开关两处可改、状态容易对不上。 */}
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
