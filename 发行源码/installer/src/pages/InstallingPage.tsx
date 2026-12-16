import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuCheck, LuRefreshCw, LuTriangleAlert, LuX } from "react-icons/lu";
import { cancelInstall, closeInstallerWindow, demoMode, runInstall } from "../lib/bridge";
import { cx } from "../lib/classNames";

interface InstallingPageProps {
  targetDir: string;
  createDesktopShortcut: boolean;
  /** v13.2.1：装完是否删掉安装包本体（首页勾选项） */
  deleteInstaller: boolean;
  onComplete: () => void;
}

type Phase = "prepare" | "extract" | "finalize" | "done" | "error";

const STAGE_KEYS = ["install_stage_prep", "install_stage_extract", "install_stage_finalize"];
const DEMO = demoMode();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export default function InstallingPage({ targetDir, createDesktopShortcut, deleteInstaller, onComplete }: InstallingPageProps) {
  const { t } = useTranslation();
  const [display, setDisplay] = useState(0);
  const [phase, setPhase] = useState<Phase>("prepare");
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  const displayRef = useRef(0);
  const rawRef = useRef(0);
  const phaseRef = useRef<Phase>("prepare");
  const startedAtRef = useRef(0);
  const startedForRef = useRef(-1);
  const completedRef = useRef(false);

  const setPhaseBoth = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  /**
   * 进度动画：每帧朝目标值逼近。
   * 目标值来自真实事件（install:progress：解压百分比 0-100），
   * 事件还没来 / 已经解压完但 invoke 还没返回时，用可信的缓动目标兜住，
   * 保证单调递增、不倒退、到 100% 之前不会自己停下。
   */
  useEffect(() => {
    let raf = 0;
    let lastPainted = -1;
    const tick = () => {
      const current = phaseRef.current;
      let target: number;
      if (current === "extract") {
        target = 8 + rawRef.current * 0.82;
      } else if (current === "finalize") {
        const stalled = Math.min(1.4, (performance.now() - startedAtRef.current) / 100000);
        target = 96 + stalled; // 收尾最慢爬到 97.4，等 invoke 回来直接到 100
      } else if (current === "done") {
        target = 100;
      } else if (current === "error") {
        target = displayRef.current;
      } else {
        // 准备阶段：3% 起步，缓慢爬到 6%，不抢真实事件的戏
        target = 3 + Math.min(3, (performance.now() - startedAtRef.current) / 500);
      }

      const diff = target - displayRef.current;
      if (diff > 0.01) {
        const stepSize = Math.max(0.05, diff * 0.09);
        displayRef.current = Math.min(target, displayRef.current + stepSize);
      }
      const rounded = Math.round(displayRef.current * 10) / 10;
      if (rounded !== lastPainted) {
        lastPainted = rounded;
        setDisplay(rounded);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (startedForRef.current === attempt) return;
    startedForRef.current = attempt;
    completedRef.current = false;
    startedAtRef.current = performance.now();

    const handleProgress = (pct: number, isLive: boolean) => {
      if (phaseRef.current === "error" || phaseRef.current === "done") return;
      rawRef.current = Math.min(100, Math.max(rawRef.current, pct));
      if (isLive) setLive(true);
      if (phaseRef.current === "prepare") setPhaseBoth("extract");
      if (rawRef.current >= 100 && phaseRef.current === "extract") setPhaseBoth("finalize");
    };

    const run = async () => {
      try {
        await runInstall({ targetDir, createDesktopShortcut, deleteInstaller, onProgress: handleProgress });
        if (completedRef.current) return;
        completedRef.current = true;
        setPhaseBoth("done");
        await sleep(680);
        onComplete();
      } catch (err) {
        if (completedRef.current) return;
        completedRef.current = true;
        setError(String(err));
        setPhaseBoth("error");
      }
    };

    void run();
    // 只有显式重试才会让这段重新跑；StrictMode 的二次挂载会被 startedForRef 挡掉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const handleRetry = async () => {
    // 先清掉上一轮失败留下的半成品目录；清理失败不阻断重试
    try {
      await cancelInstall(targetDir);
    } catch {
      // 残留清理失败交由 Rust 安装前的校验/覆盖逻辑兜底
    }
    displayRef.current = 0;
    rawRef.current = 0;
    setDisplay(0);
    setError("");
    setLive(false);
    setPhaseBoth("prepare");
    setAttempt((n) => n + 1);
  };

  const handleCloseError = async () => {
    try {
      await cancelInstall(targetDir);
    } catch {
      // 忽略清理失败
    }
    await closeInstallerWindow();
  };

  const stageIndex = phase === "prepare" ? 0 : phase === "extract" ? 1 : 2;
  const activeStageKey = STAGE_KEYS[Math.min(stageIndex, STAGE_KEYS.length - 1)];
  const stageText = phase === "done" ? t("install_done") : phase === "error" ? t("install_failed") : t(activeStageKey);
  // 收尾阶段目标值最高 97.4，所以只有真正完成时才会显示 100
  const percent = Math.floor(display);

  if (phase === "error") {
    return (
      <section className="page">
        <header className="page-head">
          <h1 className="page-title">{t("install_failed")}</h1>
          <p className="page-sub">{t("install_failed_lead")}</p>
        </header>
        <div className="page-body page-body-center">
          <div className="error-box">
            <span className="error-icon">
              <LuTriangleAlert size={18} aria-hidden="true" />
            </span>
            <p className="error-text">{error || t("error_generic")}</p>
          </div>
          <p className="hint-text">{t("install_failed_hint")}</p>
        </div>
        <footer className="page-foot page-foot-end">
          <button type="button" className="btn btn-ghost" onClick={() => void handleCloseError()}>
            <LuX size={14} aria-hidden="true" />
            {t("close")}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void handleRetry()}>
            <LuRefreshCw size={14} aria-hidden="true" />
            {t("btn_retry")}
          </button>
        </footer>
      </section>
    );
  }

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">{t("install_title")}</h1>
        <p className="page-sub">{t("install_lead")}</p>
      </header>

      <div className="page-body">
        <div className="card progress-card">
          <div className="progress-head">
            <span className="progress-state">
              <span className={cx("spinner", phase === "done" && "spinner-done")} aria-hidden="true">
                {phase === "done" ? <LuCheck size={11} aria-hidden="true" /> : null}
              </span>
              <span className="progress-stage">{stageText}</span>
              {phase === "done" ? null : (
                <span className={cx("chip", live ? "chip-live" : "chip-demo")}>
                  {DEMO ? t("install_demo") : live ? t("install_live") : t("install_fallback")}
                </span>
              )}
            </span>
            <span className="progress-pct">
              {percent}
              <span className="progress-pct-unit">%</span>
            </span>
          </div>

          <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <span className="bar-fill" style={{ width: display + "%" }} />
          </div>

          <ol className="substeps">
            {STAGE_KEYS.map((key, index) => {
              const state = phase === "done" || index < stageIndex ? "done" : index === stageIndex ? "active" : "pending";
              return (
                <li key={key} className={cx("substep", "is-" + state)}>
                  <span className="substep-mark">
                    {state === "done" ? <LuCheck size={11} aria-hidden="true" /> : <span className="substep-dot" />}
                  </span>
                  <span className="substep-text">{t(key)}</span>
                </li>
              );
            })}
          </ol>
        </div>

        <p className="target-line">
          <span className="target-k">{t("install_to")}</span>
          <span className="target-v" title={targetDir}>
            {targetDir || t("dir_detecting")}
          </span>
        </p>
      </div>

      <footer className="page-foot page-foot-end">
        <span className="foot-note">{t("install_keep_open")}</span>
      </footer>
    </section>
  );
}
