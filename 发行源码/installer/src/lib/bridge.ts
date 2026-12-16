import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { open as openDirectoryDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * 安装器与后端（installer/src-tauri）之间的唯一通道。
 *
 * 纯浏览器预览（vite preview / dev，没有 Tauri 运行时）时所有命令都会失败，
 * 这里用 __TAURI_INTERNALS__ 判断分流，返回演示数据并把安装过程「演」一遍，
 * 只为让界面能看图验收；真实的 Tauri 窗口里走的仍然是原来的 invoke 命令，
 * 命令名与参数一个都没改。
 */

export interface DriveEntry {
  letter: string;
  free: number;
  total: number;
  kind: number;
}

export type ProgressHandler = (pct: number, live: boolean) => void;

const DEMO_DIR = "C:\\Program Files\\LunathBox";
const DEMO_ALT_DIR = "D:\\Games\\LunathBox";
const DEMO_FREE = 126_400_000_000;

const DEMO_DRIVES: DriveEntry[] = [
  { letter: "C", free: DEMO_FREE, total: 511_000_000_000, kind: 3 },
  { letter: "D", free: 402_800_000_000, total: 1_024_000_000_000, kind: 3 },
];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function demoMode(): boolean {
  return !isTauri();
}

/** 只用于预览验收的 URL 参数（?theme= / ?step= / ?upgrade=1） */
export function queryParam(name: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}

export async function getDefaultInstallPath(): Promise<string> {
  if (demoMode()) {
    await wait(90);
    return DEMO_DIR;
  }
  return invoke<string>("get_default_install_path");
}

export async function isExistingInstall(): Promise<boolean> {
  if (demoMode()) {
    await wait(60);
    return queryParam("upgrade") === "1";
  }
  return invoke<boolean>("is_existing_install");
}

export async function listDrives(): Promise<DriveEntry[]> {
  if (demoMode()) {
    await wait(60);
    return DEMO_DRIVES;
  }
  return invoke<DriveEntry[]>("list_drives");
}

export async function checkDiskSpace(path: string): Promise<number> {
  if (demoMode()) {
    await wait(240);
    return DEMO_FREE;
  }
  return invoke<number>("check_disk_space", { path });
}

export async function pickDirectory(title: string): Promise<string | null> {
  if (demoMode()) {
    await wait(300);
    return DEMO_ALT_DIR;
  }
  const picked = await openDirectoryDialog({ directory: true, multiple: false, title });
  return typeof picked === "string" ? picked : null;
}

export async function getAppVersion(): Promise<string> {
  if (demoMode()) return "12.8.5";
  try {
    return await getVersion();
  } catch {
    return "12.8.5";
  }
}

export async function openExtensionGuide(targetDir: string): Promise<void> {
  if (demoMode()) return;
  await invoke("open_extension_guide", { targetDir });
}

export async function launchInstalledApp(targetDir: string): Promise<void> {
  if (demoMode()) {
    await wait(120);
    return;
  }
  await invoke("launch_installed_app", { targetDir });
}

/** 安装失败后清理残留目录（后端 cancel_install 自带护栏：已有可运行本体时整目录保留） */
export async function cancelInstall(targetDir: string): Promise<void> {
  if (demoMode()) return;
  await invoke("cancel_install", { targetDir });
}

export async function closeInstallerWindow(): Promise<void> {
  if (!isTauri()) return;
  try {
    await getCurrentWindow().close();
  } catch {
    // 关窗失败就只能等用户手动关
  }
}

/** 立刻把窗口从屏幕上藏掉（进程继续收尾）：点「立即启动」时先用它，避免盯着完成页干等 */
export async function hideInstallerWindow(): Promise<void> {
  if (!isTauri()) return;
  try {
    await getCurrentWindow().hide();
  } catch {
    // 藏不掉不影响后续关闭
  }
}

/**
 * 首屏挂载并画出第一帧后调用：Rust 收到后才把窗口显示出来
 * （窗口创建时是隐藏的，免得 WebView2 初始化期间露出白屏，见 src-tauri/src/lib.rs）。
 * theme 用来让窗口底色跟页面主题对齐。非 Tauri 环境直接跳过；
 * 通知失败也不处理，Rust 那边另有超时兜底。
 */
export async function notifyFrontendReady(theme: string): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke("installer_frontend_ready", { theme });
  } catch {
    // 通知失败：Rust 的兜底定时器到点会把窗口显示出来
  }
}

export interface RunInstallOptions {
  targetDir: string;
  createDesktopShortcut: boolean;
  /** v13.2.1：安装成功后删除安装包本体 */
  deleteInstaller?: boolean;
  onProgress: ProgressHandler;
}

/**
 * 真实安装：先订阅 install:progress（installer.rs 第 477 行，payload 是解压百分比 0-100），
 * 再调用 install，结束后退订。事件拿不到时不报错，交给调用方走可信缓动。
 */
export async function runInstall(options: RunInstallOptions): Promise<void> {
  if (demoMode()) {
    const totalMs = queryParam("fast") === "1" ? 2600 : 6400;
    const startedAt = performance.now();
    for (;;) {
      const t = Math.min(1, (performance.now() - startedAt) / totalMs);
      const eased = 1 - Math.pow(1 - t, 2.4);
      options.onProgress(Math.min(100, Math.round(eased * 100)), false);
      if (t >= 1) break;
      await wait(80);
    }
    await wait(420);
    return;
  }

  let unlisten: (() => void) | null = null;
  try {
    unlisten = await listen<number>("install:progress", (event) => {
      const value = Number(event.payload);
      if (Number.isFinite(value)) {
        options.onProgress(Math.max(0, Math.min(100, value)), true);
      }
    });
  } catch {
    unlisten = null;
  }

  try {
    await invoke("install", {
      targetDir: options.targetDir,
      createDesktopShortcut: options.createDesktopShortcut,
      deleteInstaller: options.deleteInstaller ?? false,
    });
  } finally {
    if (unlisten) unlisten();
  }
}
