import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { LuCheck } from "react-icons/lu";
import { demoMode } from "../lib/bridge";

interface UninstallingPageProps {
  /** 是否在用户确认后强制结束占用进程 */
  killBlocking: boolean;
  /** 是否保留用户数据（设置/登录状态/日志/缓存） */
  keepUserData: boolean;
  onComplete: () => void;
  onError: (msg: string) => void;
}

const STAGE_KEYS = ["uninstall_deleting", "uninstall_shortcuts", "uninstall_registry"] as const;

export default function UninstallingPage({ killBlocking, keepUserData, onComplete, onError }: UninstallingPageProps) {
  const { t } = useTranslation();
  const [progress, setProgress] = useState(0);
  const [stageIndex, setStageIndex] = useState(0);
  const [done, setDone] = useState(false);
  const hasStarted = useRef(false);

  useEffect(() => {
    if (hasStarted.current) return;
    hasStarted.current = true;

    const advance = (to: number) =>
      new Promise<void>((resolve) => {
        const from = progress;
        const startedAt = performance.now();
        const tick = () => {
          const k = Math.min(1, (performance.now() - startedAt) / 220);
          setProgress(Math.round(from + (to - from) * k));
          if (k < 1) requestAnimationFrame(tick);
          else resolve();
        };
        requestAnimationFrame(tick);
      });

    const run = async () => {
      try {
        await advance(18);
        setStageIndex(0);
        await advance(52);
        setStageIndex(1);
        await advance(72);

        if (demoMode()) {
          await new Promise((r) => setTimeout(r, 700));
        } else {
          // 真实卸载：一次性同步完成，进度条在这段时间里停在中段
          await invoke("start_uninstall", { killBlocking, keepUserData });
        }

        setStageIndex(2);
        await advance(100);
        setDone(true);
        await new Promise((r) => setTimeout(r, 480));
        onComplete();
      } catch (err) {
        onError(String(err));
      }
    };

    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">{t("uninstall_title")}</h1>
        <p className="page-sub">{t("uninstall_desc")}</p>
      </header>

      <div className="page-body">
        <div className="card progress-card">
          <div className="progress-head">
            <span className="progress-state">
              <span className={`spinner${done ? " spinner-done" : ""}`} aria-hidden="true">
                {done ? <LuCheck size={11} aria-hidden="true" /> : null}
              </span>
              <span className="progress-stage">{t(done ? "uninstall_done" : STAGE_KEYS[stageIndex])}</span>
            </span>
            <span className="progress-pct">
              {progress}
              <span className="progress-pct-unit">%</span>
            </span>
          </div>

          <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <span className="bar-fill" style={{ width: `${progress}%` }} />
          </div>

          <ol className="substeps">
            {STAGE_KEYS.map((key, index) => {
              const state = done || index < stageIndex ? "done" : index === stageIndex ? "active" : "pending";
              return (
                <li key={key} className={`substep is-${state}`}>
                  {/* 结构与安装器保持一致：mark 里放图标/圆点，text 放文案 */}
                  <span className="substep-mark">
                    {state === "done" ? <LuCheck size={11} aria-hidden="true" /> : <span className="substep-dot" />}
                  </span>
                  <span className="substep-text">{t(key)}</span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}
