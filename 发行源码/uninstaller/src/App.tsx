import { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import UninstallerLayout from "./components/UninstallerLayout";
import ConfirmPage from "./pages/ConfirmPage";
import UninstallingPage from "./pages/UninstallingPage";
import CompletePage from "./pages/CompletePage";
import BlockingModal from "./components/BlockingModal";
import { demoMode, queryParam } from "./lib/bridge";

export type Theme = "light" | "dark";

const THEME_KEY = "lunathbox.uninstaller.theme";

function readInitialTheme(): Theme {
  // index.html 里的内联脚本已经算过一次，这里优先沿用，避免首帧闪一下
  const preset = document.documentElement.dataset.theme;
  if (preset === "light" || preset === "dark") return preset;
  const fromQuery = queryParam("theme");
  if (fromQuery === "light" || fromQuery === "dark") return fromQuery;
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // 隐私模式读不到记录
  }
  const prefersDark =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return prefersDark ? "dark" : "light";
}

/** 浏览器预览可用 ?step=1..3 直接定位页面，方便逐页截图 */
const previewStep = (() => {
  if (!demoMode()) return null;
  const n = Number(queryParam("step"));
  return Number.isInteger(n) && n >= 1 && n <= 3 ? n : null;
})();

export default function App() {
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const [version, setVersion] = useState("");
  const [step, setStep] = useState(previewStep ?? 1);
  const [error, setError] = useState("");
  /** 预检到的占用进程；非空时弹窗询问，用户确认后带 killBlocking 继续 */
  const [blocking, setBlocking] = useState<string[]>([]);
  const [killBlocking, setKillBlocking] = useState(false);
  /** 保留用户数据（设置/登录状态/日志/缓存）；默认不勾，即默认清干净 */
  const [keepUserData, setKeepUserData] = useState(false);

  useEffect(() => {
    const useFrame = demoMode() && window.innerWidth > 820;
    document.documentElement.classList.toggle("is-preview-frame", useFrame);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // 存不了就只在本次会话生效
    }
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    getVersion()
      .then((v) => { if (!cancelled) setVersion(v); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  /** 点「开始卸载」：先查有没有进程占用，再决定是直接删还是先问用户 */
  const handleStart = useCallback(async () => {
    setError("");
    if (demoMode()) {
      setStep(2);
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const running = await invoke<string[]>("detect_blocking_processes");
      if (running.length > 0) {
        setBlocking(running);
        return;
      }
    } catch {
      // 预检失败不拦流程，交给 start_uninstall 自己兜底
    }
    setKillBlocking(false);
    setStep(2);
  }, []);

  const handleConfirmKill = useCallback(() => {
    setBlocking([]);
    setKillBlocking(true);
    setStep(2);
  }, []);

  const handleCancelKill = useCallback(() => {
    setBlocking([]);
  }, []);

  const handleComplete = useCallback(() => setStep(3), []);
  const handleError = useCallback((msg: string) => {
    setError(msg);
    setStep(1);
  }, []);
  const handleToggleTheme = useCallback(() => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }, []);

  return (
    <UninstallerLayout
      step={step}
      version={version}
      theme={theme}
      isDemo={demoMode()}
      onToggleTheme={handleToggleTheme}
    >
      {step === 1 && (
        <ConfirmPage
          onStart={handleStart}
          error={error}
          keepUserData={keepUserData}
          onKeepUserDataChange={setKeepUserData}
        />
      )}
      {step === 2 && (
        <UninstallingPage
          killBlocking={killBlocking}
          keepUserData={keepUserData}
          onComplete={handleComplete}
          onError={handleError}
        />
      )}
      {step === 3 && <CompletePage />}

      <BlockingModal
        open={blocking.length > 0}
        processes={blocking}
        onConfirm={handleConfirmKill}
        onCancel={handleCancelKill}
      />
    </UninstallerLayout>
  );
}
