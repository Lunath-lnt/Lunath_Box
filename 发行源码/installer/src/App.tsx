import { useCallback, useEffect, useState } from "react";
import InstallerLayout from "./components/InstallerLayout";
import ModeSelectPage from "./pages/ModeSelectPage";
import SelectDirPage from "./pages/SelectDirPage";
import InstallingPage from "./pages/InstallingPage";
import FinishPage from "./pages/FinishPage";
import {
  demoMode,
  getAppVersion,
  getDefaultInstallPath,
  isExistingInstall,
  notifyFrontendReady,
  queryParam,
} from "./lib/bridge";

export type Theme = "light" | "dark";

const THEME_KEY = "lunathbox.installer.theme";

function readInitialTheme(): Theme {
  // index.html 里的内联脚本已经按「URL 参数 → 本地记录 → 系统偏好」算过一次，
  // 这里优先沿用，避免首帧闪一下再切主题。
  const preset = document.documentElement.dataset.theme;
  if (preset === "light" || preset === "dark") return preset;
  const fromQuery = queryParam("theme");
  if (fromQuery === "light" || fromQuery === "dark") return fromQuery;
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // 隐私模式读不到记录，按系统偏好走
  }
  const prefersDark =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return prefersDark ? "dark" : "light";
}

// 纯浏览器预览时允许 ?step=1..4 直接定位页面，方便逐页截图验收；
// Tauri 窗口里这段永远返回 null，正常流程从第 1 步开始。
const previewStep = (() => {
  if (!demoMode()) return null;
  const n = Number(queryParam("step"));
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : null;
})();

export default function App() {
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const [version, setVersion] = useState("");
  const [step, setStep] = useState(previewStep ?? 1);
  const [defaultDir, setDefaultDir] = useState("");
  const [isUpgrade, setIsUpgrade] = useState(false);
  const [ready, setReady] = useState(false);
  const [targetDir, setTargetDir] = useState("");
  const [dirValid, setDirValid] = useState(false);
  const [createDesktopShortcut, setCreateDesktopShortcut] = useState(true);
  // v13.2.1：安装后删除安装包（首页勾选框，默认不勾，避免用户还想留着发给别人）
  const [deleteInstaller, setDeleteInstaller] = useState(false);

  // 纯浏览器预览时把界面按真实窗口尺寸（720x450）框出来，
  // 这样截图看到的就是 Tauri 窗口里的样子；Tauri 里这段不会触发。
  useEffect(() => {
    const useFrame = demoMode() && window.innerWidth > 820;
    document.documentElement.classList.toggle("is-preview-frame", useFrame);
  }, []);

  // 首屏挂载后通知 Rust 把窗口显示出来（窗口创建时是隐藏的，见 lib/bridge.ts 的 notifyFrontendReady）。
  // 正常等两帧（第二帧回调之前页面已经上屏）；窗口还藏着时浏览器可能不派发 requestAnimationFrame，
  // 所以同时留一个短超时兜底，两条路谁先到算谁。
  useEffect(() => {
    let done = false;
    let raf = 0;
    let timer = 0;
    const signal = () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      void notifyFrontendReady(theme);
    };
    // React 已提交、DOM 已就绪就直接发信号（真机 WebView2 隐藏窗口与
    // “等两帧 + 150ms 定时器”交错 A/B 实测无显著差异：808/839/842ms 对
    // 847/754/780ms，差值在波动范围内，不声称定时器省 150ms；直发只是少一处
    // 定时器依赖，在 requestAnimationFrame 被压制的环境不掉进 150ms 兜底）。
    // 窗口底色已与页面背景对齐，且 index.html 的 #boot-skeleton 首屏即显、
    // React 挂载后被替换，无白屏/空窗。可见场景（浏览器预览）仍等两帧再上屏。
    if (document.visibilityState === "hidden") {
      signal();
    } else {
      raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(signal);
      });
      timer = window.setTimeout(signal, 150);
    }
    return () => {
      done = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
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
    getAppVersion().then((v) => {
      if (!cancelled) setVersion(v);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 启动时拿默认（或已装）目录，并判断是不是覆盖更新
  useEffect(() => {
    let cancelled = false;
    Promise.all([getDefaultInstallPath(), isExistingInstall()])
      .then(([dir, existing]) => {
        if (cancelled) return;
        setDefaultDir(dir);
        setIsUpgrade(existing);
        setReady(true);
      })
      .catch(() => {
        // 查询失败也放行：目录页挂载时会自行查询，只是「快速安装」暂时不可用
        if (cancelled) return;
        setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 预览模式下直接落到安装/完成页时，用默认目录兜住，避免空路径
  useEffect(() => {
    if (step >= 3 && !targetDir && defaultDir) setTargetDir(defaultDir);
  }, [step, targetDir, defaultDir]);

  const handleQuick = useCallback(() => {
    if (!defaultDir) return;
    setTargetDir(defaultDir);
    // v13.2.1：不再强行把「创建桌面快捷方式」改成勾选，尊重用户在首页的选择
    setStep(3);
  }, [defaultDir]);

  const handleCustom = useCallback(() => {
    setStep(2);
  }, []);

  const handleInstallFromCustom = useCallback(() => {
    if (!dirValid) return;
    setStep(3);
  }, [dirValid]);

  const handleBackToMode = useCallback(() => {
    setStep(1);
  }, []);

  const handleInstallComplete = useCallback(() => {
    setStep(4);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }, []);

  const activeDir = step >= 3 ? targetDir || defaultDir : "";

  return (
    <InstallerLayout
      step={step}
      version={version}
      theme={theme}
      isDemo={demoMode()}
      onToggleTheme={handleToggleTheme}
      onClose={() => undefined}
    >
      {step === 1 && (
        <ModeSelectPage
          onQuick={handleQuick}
          onCustom={handleCustom}
          isUpgrade={isUpgrade}
          ready={ready && Boolean(defaultDir)}
          defaultDir={defaultDir}
          createDesktopShortcut={createDesktopShortcut}
          onCreateDesktopShortcutChange={setCreateDesktopShortcut}
          deleteInstaller={deleteInstaller}
          onDeleteInstallerChange={setDeleteInstaller}
        />
      )}
      {step === 2 && (
        <SelectDirPage
          onDirChange={setTargetDir}
          onValidChange={setDirValid}
          onInstall={handleInstallFromCustom}
          onBack={handleBackToMode}
        />
      )}
      {step === 3 && (
        <InstallingPage
          targetDir={activeDir}
          createDesktopShortcut={createDesktopShortcut}
          deleteInstaller={deleteInstaller}
          onComplete={handleInstallComplete}
        />
      )}
      {step === 4 && (
        <FinishPage
          targetDir={activeDir}
          version={version}
          createDesktopShortcut={createDesktopShortcut}
        />
      )}
    </InstallerLayout>
  );
}
