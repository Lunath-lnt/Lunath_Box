"use client";

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useDynamicIsland } from "@/components/ui/dynamic-island";
import { useTranslation } from "react-i18next";
import { store } from "@/lib/store";
import { useAppStartupCore } from "@/contexts/app-startup-context";
import { fetchLatestRelease, compareVersions, type ReleaseInfo } from "@/lib/update-checker";
import { fetchBox } from "@/lib/site";
import { IS_STORE_BUILD } from "@/lib/build-flags";
import { APP_VERSION_TAG } from "@/lib/app-version";
import { localizeBackendError } from "@/lib/localize-backend-error";
import i18n from "i18next";
/** 界面文案：i18next 就绪后走语言包；未就绪（模块单测）回退中文原文并做 {{var}} 插值 */
const tSafe = (key: string, zh: string, opts?: Record<string, string>): string => {
  if (i18n.isInitialized) return i18n.t(key, { ...opts, defaultValue: zh });
  return zh
    .split("{{")
    .map((seg, i) => {
      if (i === 0) return seg;
      const end = seg.indexOf("}}");
      if (end < 0) return "{{" + seg;
      return String(opts?.[seg.slice(0, end)] ?? "") + seg.slice(end + 2);
    })
    .join("");
};

const CURRENT_VERSION = APP_VERSION_TAG;
const AUTO_UPDATE_KEY = "lunathbox_auto_update";
/** 灵动岛更新下载岛的固定 id */
const UPDATE_ISLAND_ID = "update-download";

export interface UpdateInstallMetadata {
  expectedSize?: number;
  expectedSha256?: string;
}

/** 只有用户点击“立即安装/点击重启”时才调用；元数据存在时交给后端二次校验。 */
export function buildInstallUpdateArgs(
  filePath: string,
  metadata?: UpdateInstallMetadata | null,
): Record<string, unknown> {
  const args: Record<string, unknown> = { filePath };
  if (
    typeof metadata?.expectedSize === "number" &&
    Number.isSafeInteger(metadata.expectedSize) &&
    metadata.expectedSize > 0
  ) {
    args.expectedSize = metadata.expectedSize;
  }
  if (metadata?.expectedSha256) {
    args.expectedSha256 = metadata.expectedSha256;
  }
  return args;
}

/**
 * 官方下载地址：读云端 downloads.json（与官网下载页同一份配置）。
 *
 * v13.2.0 起安装包统一由 GitCode 发行版提供，配置里不再有 mirrors；
 * 命中 asset_name 时直接用 exe_url，否则在候选地址里找文件名对得上的那个。
 */
export async function fetchMirrorUrl(assetName: string): Promise<string | null> {
  try {
    const res = await fetchBox("update-mirror", "/config/downloads.json");
    if (!res) return null;
    const data: unknown = await res.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const config = data as {
      mirrors?: unknown;
      exe_url?: unknown;
      zip_url?: unknown;
      asset_name?: unknown;
    };
    const mirrors = Array.isArray(config.mirrors)
      ? config.mirrors.map((m: unknown) =>
          m && typeof m === "object" ? (m as { url?: unknown }).url : undefined,
        )
      : [];
    const urls = [...mirrors, config.exe_url, config.zip_url].filter(
      (u): u is string => typeof u === "string" && u.length > 0,
    );
    const safeHttps = (value: string): URL | null => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password ? url : null;
      } catch {
        return null;
      }
    };
    if (config.asset_name === assetName && typeof config.exe_url === "string") {
      const primary = safeHttps(config.exe_url);
      if (primary) return primary.toString();
    }
    const named = urls.find((value) => {
      const url = safeHttps(value);
      if (!url) return false;
      const name = url.pathname.split("/").pop() ?? "";
      try {
        return decodeURIComponent(name) === assetName;
      } catch {
        return false;
      }
    });
    if (named) return named;
    return null;
  } catch {
    return null;
  }
}

/** 把后端原始报错翻成用户能看懂的一句中文（细节仍进 console） */
function explainDownloadError(error: unknown): string {
  const raw = typeof error === "string" ? error : error instanceof Error ? error.message : String(error ?? "");
  if (raw.includes("405") || raw.includes("403")) return tSafe("appUpdate.download.sourceRejected", "下载源拒绝了本次请求，已尝试备用地址仍失败，请稍后重试或到官网手动下载。");
  if (raw.toLowerCase().includes("stalled")) return tSafe("appUpdate.download.stalled", "下载停滞超过 30 秒，网络可能已中断，请检查网络后重试。");
  if (raw.toLowerCase().includes("incomplete")) return tSafe("appUpdate.download.incomplete", "下载不完整（文件被截断），残包已删除，请重试。");
  if (raw.toLowerCase().includes("network") || raw.includes("connect")) return tSafe("appUpdate.download.connectFailed", "连不上下载服务器，请检查网络或代理后重试。");
  return tSafe("appUpdate.download.failed", "下载失败：{{error}}", { error: localizeBackendError(raw, i18n.t).slice(0, 160) });
}

interface UpdateContextValue {
  latestRelease: ReleaseInfo | null;
  hasUpdate: boolean;
  isChecking: boolean;
  isDownloading: boolean;
  downloadProgress: number;
  /** 已下载字节：服务端不给总长时靠它显示进度，避免界面停在 0% 像卡死 */
  downloadBytes: number;
  /** 总字节，0 表示服务端未提供 Content-Length */
  downloadTotal: number;
  /** 下载失败的可读原因；非空时弹窗给「重试」入口 */
  downloadError: string;
  isDownloadComplete: boolean;
  downloadedFilePath: string;
  isModalOpen: boolean;
  autoUpdateEnabled: boolean;
  setAutoUpdateEnabled: (value: boolean) => Promise<void>;
  openModal: () => void;
  closeModal: () => void;
  toggleModal: () => void;
  handleCheckUpdate: () => Promise<void>;
  manualDownload: () => Promise<void>;
  /** 中止当前下载并等待后端任务收尾，允许用户随后重试 */
  cancelDownload: () => Promise<void>;
  /** 失败后重试：清掉失败态，用上次的发行版重新下载 */
  retryDownload: () => Promise<void>;
  handleInstall: () => Promise<void>;
  handleSkip: () => Promise<void>;
}

const UpdateContext = createContext<UpdateContextValue | null>(null);

export function useUpdate() {
  const ctx = useContext(UpdateContext);
  if (!ctx) {
    throw new Error("useUpdate must be used within UpdateProvider");
  }
  return ctx;
}

export function UpdateProvider({ children }: { children: ReactNode }) {
  const { isStartupComplete } = useAppStartupCore();
  const navigate = useNavigate();
  const toast = useDynamicIsland("download");
  const { t } = useTranslation();

  const [autoUpdateEnabled, setAutoUpdateEnabledState] = useState(true);
  const [latestRelease, setLatestRelease] = useState<ReleaseInfo | null>(null);
  const [hasUpdate, setHasUpdate] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [autoUpdateLoaded, setAutoUpdateLoaded] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0); // 目标进度
  const [displayProgress, setDisplayProgress] = useState(0); // 平滑显示的进度
  const [isDownloadComplete, setIsDownloadComplete] = useState(false);
  const [downloadedFilePath, setDownloadedFilePath] = useState<string>("");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [downloadBytes, setDownloadBytes] = useState(0);
  const [downloadTotal, setDownloadTotal] = useState(0);

  const downloadStartedRef = useRef(false);
  const autoUpdateLoadedRef = useRef(false);
  const autoUpdateEnabledRef = useRef(true);
  const downloadCancelledRef = useRef(false);
  const isDownloadingRef = useRef(false);
  const targetProgressRef = useRef(0);
  const displayProgressRef = useRef(0);
  // 下载完成后的安装包路径 ref：供灵动岛内 onClick 等闭包读取最新值，避免过期捕获
  const downloadedFilePathRef = useRef("");
  // 下载时拿到的发行资产元数据，供用户点击安装时交给 Rust 做大小/SHA-256 二次校验
  const downloadedUpdateMetaRef = useRef<UpdateInstallMetadata | null>(null);
  // 完成态标记：进度监听器据此阻止回写，避免延迟事件覆盖「点击重启」导致进度条回退/闪烁
  const isDownloadCompleteRef = useRef(false);
  // 岛内进度只涨不跌的保险
  const lastIslandProgressRef = useRef(0);

  // 平滑动画：显示值每 50ms 向目标值逼近，且强制单调递增、永不倒退
  useEffect(() => {
    if (targetProgressRef.current <= displayProgressRef.current) return;
    const id = setInterval(() => {
      const target = targetProgressRef.current;
      const current = displayProgressRef.current;
      // 目标值 ≤ 当前显示值时保持不动（进度只涨不跌）；否则缓动逼近
      const next = Math.max(current, current + (target - current) * 0.4);
      if (next === current) {
        clearInterval(id);
        return;
      }
      const settled = Math.abs(target - next) < 0.05;
      const value = settled ? target : next;
      displayProgressRef.current = value;
      setDisplayProgress(value);
      if (settled) clearInterval(id);
    }, 50);
    return () => clearInterval(id);
  }, [downloadProgress]);

  // 读取静默更新设置（默认开启，强制布尔化防止字符串/数字等 truthy 假值误判）
  useEffect(() => {
    (async () => {
      try {
        const raw = await store.get<unknown>(AUTO_UPDATE_KEY);
        let v: boolean;
        if (raw === null || raw === undefined) {
          const ls = localStorage.getItem(AUTO_UPDATE_KEY);
          v = ls === null ? true : ls === "true";
        } else {
          v = raw === true || raw === "true" || raw === 1;
        }
        setAutoUpdateEnabledState(v);
        autoUpdateEnabledRef.current = v;
      } catch (error) {
        console.error("Failed to load auto update setting:", error);
      } finally {
        autoUpdateLoadedRef.current = true;
        setAutoUpdateLoaded(true);
      }
    })();
  }, []);

  // 监听静默更新设置变更广播（设置页等同步）
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<boolean>).detail;
      if (typeof detail === "boolean") {
        setAutoUpdateEnabledState(detail);
        autoUpdateEnabledRef.current = detail;
      }
    };
    window.addEventListener("auto-update-setting-changed", handler as EventListener);
    return () => {
      window.removeEventListener("auto-update-setting-changed", handler as EventListener);
    };
  }, []);

  // 保持 ref 与 state 同步，供回调读取最新值
  useEffect(() => {
    autoUpdateEnabledRef.current = autoUpdateEnabled;
  }, [autoUpdateEnabled]);
  useEffect(() => {
    isDownloadingRef.current = isDownloading;
  }, [isDownloading]);
  useEffect(() => {
    downloadedFilePathRef.current = downloadedFilePath;
  }, [downloadedFilePath]);
  useEffect(() => {
    isDownloadCompleteRef.current = isDownloadComplete;
  }, [isDownloadComplete]);

  const setAutoUpdateEnabled = useCallback(async (value: boolean) => {
    setAutoUpdateEnabledState(value);
    autoUpdateEnabledRef.current = value;
    localStorage.setItem(AUTO_UPDATE_KEY, String(value));
    window.dispatchEvent(new CustomEvent("auto-update-setting-changed", { detail: value }));
    if (!value) {
      // 关闭静默更新：立即置取消标志（先于任何 await），确保下载 catch 分支静默处理
      downloadCancelledRef.current = true;
    }
    try {
      await store.set(AUTO_UPDATE_KEY, value);
      await store.save();
    } catch (error) {
      console.error("Failed to save auto update setting:", error);
    }
    if (!value) {
      // 关闭静默更新：立即取消进行中的下载；退出软件永远不会自动安装更新
      try {
        await invoke("cancel_download");
      } catch (error) {
        console.error("Failed to cancel download:", error);
      }
      // 仅当下载已不在进行时才重置互斥锁；进行中的下载由其后端中止后的分支负责重置，
      // 避免用户重新开启后触发并发下载
      if (!isDownloadingRef.current) {
        downloadStartedRef.current = false;
      }
      setIsDownloading(false);
      setIsDownloadComplete(false);
      setDownloadedFilePath("");
      downloadedUpdateMetaRef.current = null;
      setDownloadProgress(0);
      setDisplayProgress(0);
      targetProgressRef.current = 0;
      displayProgressRef.current = 0;
      // 关闭更新弹窗与"有新版本"标记，彻底隐藏更新入口
      setIsModalOpen(false);
      setHasUpdate(false);
      // 关闭灵动岛更新下载岛
      toast.closePersistent(UPDATE_ISLAND_ID);
    }
  }, [toast]);

  // 下载进度事件：后端已按 200ms 节流，此处直接更新目标值，并静默同步灵动岛进度
  useEffect(() => {
    const unlisten = listen<{ progress: number; total: number; downloaded?: number }>("download-progress", (event) => {
      targetProgressRef.current = event.payload.progress;
      setDownloadProgress(event.payload.progress);
      // 服务端不给 Content-Length（total=0）时进度恒为 0，界面改用已下载字节显示，
      // 否则用户看到的就是「进度条闪一下再也没动静」
      setDownloadTotal(event.payload.total ?? 0);
      setDownloadBytes(event.payload.downloaded ?? 0);
      // 完成态不再回写进度，避免延迟事件覆盖「点击重启」导致进度条回退/闪烁
      if (isDownloadCompleteRef.current) return;
      // 岛内进度只涨不跌（保险，杜绝任何回退）
      const next = Math.max(lastIslandProgressRef.current, event.payload.progress);
      lastIslandProgressRef.current = next;
      // 静默更新（animate=false），避免每 200ms 触发缩→扩动画
      toast.updatePersistent(UPDATE_ISLAND_ID, { progress: next }, false);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [toast]);

  // 重启安装：路径从 ref 读取，供灵动岛内 onClick 闭包获取最新值（不捕获过期 state）
  const handleInstall = useCallback(async () => {
    const filePath = downloadedFilePathRef.current;
    if (!filePath) return;
    try {
      await invoke(
        "install_update",
        buildInstallUpdateArgs(filePath, downloadedUpdateMetaRef.current),
      );
    } catch (error) {
      console.error("Failed to install:", error);
      toast({
        title: t("settings.aboutSettings.installFailed") || "安装失败",
        status: "error",
        duration: 2000,
        isClosable: true,
      });
    }
  }, [t, toast]);

  // 核心下载逻辑（静默与手动共用，互斥进行）
  // manual=true 表示用户手动点击下载：始终允许，不受静默开关限制
  const startDownload = useCallback(
    async (release: ReleaseInfo, openModalOnStart: boolean, manual = false) => {
      // 商店版无应用内更新：一律不下载（版本由微软商店更新）
      if (IS_STORE_BUILD) return;
      if (downloadStartedRef.current) return;
      // 硬门禁：自动下载（manual=false）在静默更新关闭时拒绝；手动下载始终允许
      if (!manual && !autoUpdateEnabledRef.current) {
        console.warn("[Update] 静默更新已关闭，拒绝自动下载");
        return;
      }
      downloadStartedRef.current = true;
      downloadCancelledRef.current = false;
      try {
        await invoke("reset_download_cancel");
      } catch (error) {
        console.error("Failed to reset download cancel flag:", error);
      }
      setLatestRelease(release);
      setHasUpdate(true);
      setIsDownloading(true);
      targetProgressRef.current = 0;
      displayProgressRef.current = 0;
      setDownloadProgress(0);
      setDisplayProgress(0);
      setIsDownloadComplete(false);
      if (openModalOnStart) setIsModalOpen(true);

      // 重置岛内进度/完成标记
      lastIslandProgressRef.current = 0;
      isDownloadCompleteRef.current = false;
      downloadedUpdateMetaRef.current = null;
      setDownloadedFilePath("");

      // 灵动岛显示更新下载基线（持久，不自动关闭）
      toast.showPersistent({
        id: UPDATE_ISLAND_ID,
        iconKey: "download",
        status: "blue",
        persistent: true,
        title: t("settings.aboutSettings.islandDownloading") || "新版本下载",
        description: release.tag_name,
        progress: 0,
      });

      try {
        const asset = release.assets.find(
          (a) => a.name.endsWith(".msi") || a.name.endsWith(".exe"),
        );
        if (asset) {
          setDownloadError("");
          setDownloadBytes(0);
          setDownloadTotal(0);
          // GitCode API 返回的资产 URL 落在 test.gitcode.net 等不可达 CDN，
          // 替换为主站域名后由其 302 重定向到 file-cdn.gitcode.com 正常下载
          const downloadUrl = asset.browser_download_url.replace(
            "https://test.gitcode.net/",
            "https://gitcode.com/",
          );
          let filePath: string;
          try {
            filePath = await invoke<string>("download_update", {
              url: downloadUrl,
              fileName: asset.name,
              silent: !manual,
              expectedSize: asset.size,
              expectedSha256: asset.sha256,
            });
          } catch (primaryError) {
            // 主链整段失败（源站拒绝 / 5xx / 停滞超时）时换云端 downloads.json 的镜像
            // 再试一次：用户看到的是「换条线路继续」，而不是进度条闪一下就没动静
            const mirror = await fetchMirrorUrl(asset.name);
            if (!mirror || downloadCancelledRef.current) throw primaryError;
            console.warn("[Update] 主链下载失败，改用镜像重试:", mirror, primaryError);
            filePath = await invoke<string>("download_update", {
              url: mirror,
              fileName: asset.name,
              silent: !manual,
              expectedSize: asset.size,
              expectedSha256: asset.sha256,
            });
          }
          // 若下载期间用户关闭了静默更新：删除文件并静默重置，绝不进入完成态
          if (downloadCancelledRef.current) {
            try {
              await invoke("delete_download_file", { filePath });
            } catch (error) {
              console.error("Failed to delete cancelled download:", error);
            }
            toast.closePersistent(UPDATE_ISLAND_ID);
            downloadStartedRef.current = false;
            setIsDownloading(false);
            setIsDownloadComplete(false);
            setDownloadedFilePath("");
            downloadedUpdateMetaRef.current = null;
            setDownloadProgress(0);
            setDisplayProgress(0);
            targetProgressRef.current = 0;
            displayProgressRef.current = 0;
            return;
          }
          setDownloadedFilePath(filePath);
          downloadedUpdateMetaRef.current = {
            expectedSize: asset.size,
            expectedSha256: asset.sha256,
          };
          // 下载完成后延迟 1 秒再进入"点击重启"态：sync_all 之后给磁盘落盘
          // 与杀软首次扫描留出缓冲，避免文件尚未就绪就显示重启安装导致安装失败
          await new Promise((resolve) => setTimeout(resolve, 1000));
          // 延迟期间若静默开关被关闭或下载被取消：只清理本次缓存包，绝不留下自动安装路径
          if (downloadCancelledRef.current || (!manual && !autoUpdateEnabledRef.current)) {
            try {
              await invoke("delete_download_file", { filePath });
            } catch (error) {
              console.error("Failed to delete stale download:", error);
            }
            toast.closePersistent(UPDATE_ISLAND_ID);
            downloadStartedRef.current = false;
            setIsDownloading(false);
            setIsDownloadComplete(false);
            setDownloadedFilePath("");
            downloadedUpdateMetaRef.current = null;
            setDownloadProgress(0);
            setDisplayProgress(0);
            targetProgressRef.current = 0;
            displayProgressRef.current = 0;
            return;
          }
          targetProgressRef.current = 100;
          setDownloadProgress(100);
          // 同步置完成标记，杜绝延迟进度事件回写
          isDownloadCompleteRef.current = true;
          setIsDownloadComplete(true);
          setIsDownloading(false);
          // 灵动岛切换为「点击重启」，点击直接重启安装；常驻显示直至用户点击或跳过
          toast.updatePersistent(UPDATE_ISLAND_ID, {
            title: t("settings.aboutSettings.islandClickRestart") || "点击重启",
            status: "success",
            progress: undefined,
            onClick: handleInstall,
          });
          // 自动下载完成后也只停在“点击重启”；用户不点击就退出，绝不自动启动安装器
        } else {
          toast.closePersistent(UPDATE_ISLAND_ID);
          downloadStartedRef.current = false;
          setIsDownloading(false);
          try {
            const { open } = await import("@tauri-apps/plugin-shell");
            await open(release.html_url);
          } catch (error) {
            console.error("Failed to open link:", error);
          }
        }
      } catch (error) {
        // 静默更新已关闭（用户主动取消 / 后端拒绝）：静默重置，绝不提示"下载失败"
        if (downloadCancelledRef.current || !autoUpdateEnabledRef.current) {
          toast.closePersistent(UPDATE_ISLAND_ID);
          downloadStartedRef.current = false;
          setIsDownloading(false);
          setIsDownloadComplete(false);
          setDownloadedFilePath("");
          downloadedUpdateMetaRef.current = null;
          setDownloadProgress(0);
          setDisplayProgress(0);
          targetProgressRef.current = 0;
          displayProgressRef.current = 0;
          return;
        }
        console.error("Failed to download:", error);
        // 失败必须留在界面上：旧实现只弹 2 秒提示，用户看到的就是「进度条闪一下就没动静」
        const reason = explainDownloadError(error);
        setDownloadError(reason);
        setIsModalOpen(true);
        toast({
          title: t("settings.aboutSettings.downloadFailed") || "下载失败",
          description: reason,
          status: "error",
          duration: 4000,
          isClosable: true,
        });
        toast.closePersistent(UPDATE_ISLAND_ID);
        setIsDownloading(false);
        downloadStartedRef.current = false;
      }
    },
    [t, toast, handleInstall],
  );

  // 启动完成后的自动检查：开启静默 → 后台下载不弹窗；关闭 → 弹窗但不下载
  // 仅主窗口执行：托盘菜单/桌面歌词/悬浮框等独立窗口同样挂载本 Provider，
  // 各自下载会在更新缓存中产生重复包，并争抢同一份“点击重启”状态。
  useEffect(() => {
    // 商店版不自动检查更新（版本由微软商店更新）
    if (IS_STORE_BUILD) return;
    if (getCurrentWindow().label !== "main") return;
    if (!isStartupComplete) return;
    if (!autoUpdateLoaded) return;
    if (downloadStartedRef.current) return;

    (async () => {
      try {
        const release = await fetchLatestRelease();
        if (release) {
          const found = compareVersions(CURRENT_VERSION, release.tag_name);
          if (found) {
            setLatestRelease(release);
            setHasUpdate(true);
            if (autoUpdateEnabledRef.current) {
              await startDownload(release, false);
            } else {
              // 静默更新关闭：仅弹窗通知，不下载
              setIsModalOpen(true);
            }
          }
        }
      } catch (error) {
        console.error("[Update] 启动更新检查失败:", error);
      }
    })();
  }, [isStartupComplete, autoUpdateLoaded, startDownload]);

  // 托盘"检查更新"事件
  useEffect(() => {
    // 商店版无应用内更新：托盘「检查更新」不生效
    if (IS_STORE_BUILD) return;
    const unlisten = listen("check-update", async () => {
      // 仅主窗口跳转关于页；托盘菜单窗口也挂载了本 Provider，
      // 若不拦截会导致托盘菜单被导航到设置页（下次打开变成主窗口内容）。
      if (getCurrentWindow().label !== "main") return;

      navigate("/settings?section=about");

      setTimeout(async () => {
        // 等待静默更新设置加载完成，避免竞态误用默认值（true）
        while (!autoUpdateLoadedRef.current) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        // 静默更新已关闭：托盘检查不再下载、不再弹窗，仅提示已关闭
        if (!autoUpdateEnabledRef.current) {
          toast({
            title: t("settings.generalSettings.autoUpdate") || "自动静默更新",
            description: t("settings.aboutSettings.autoUpdateDisabledHint") || "已关闭，请开启后自动更新",
            status: "info",
            duration: 2000,
            isClosable: true,
          });
          return;
        }
        if (downloadStartedRef.current) {
          setIsModalOpen(true);
          return;
        }
        try {
          const release = await fetchLatestRelease();
          if (release) {
            const found = compareVersions(CURRENT_VERSION, release.tag_name);
            if (found) {
              setLatestRelease(release);
              setHasUpdate(true);
              if (autoUpdateEnabledRef.current) {
                await startDownload(release, false);
                setIsModalOpen(true);
              } else {
                setIsModalOpen(true);
              }
            } else {
              toast({
                title: t("settings.aboutSettings.noUpdate") || "已是最新版本",
                status: "success",
                duration: 2000,
                isClosable: true,
              });
            }
          }
        } catch (error) {
          console.error("Failed to check for updates:", error);
          toast({
            title: t("settings.aboutSettings.checkFailed") || "检查失败",
            status: "error",
            duration: 2000,
            isClosable: true,
          });
        }
      }, 500);
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [navigate, toast, t, startDownload]);

  // 手动检查（设置页按钮）：开启静默且有新版 → 自动下载并打开弹窗显示进度
  const handleCheckUpdate = useCallback(async () => {
    // 商店版不检查更新（版本由微软商店更新）
    if (IS_STORE_BUILD) return;
    if (isDownloading || isDownloadComplete) {
      setIsModalOpen(true);
      return;
    }
    setIsChecking(true);
    try {
      const release = await fetchLatestRelease();
      if (release) {
        const found = compareVersions(CURRENT_VERSION, release.tag_name);
        if (found) {
          if (autoUpdateEnabledRef.current) {
            await startDownload(release, true);
          } else {
            setLatestRelease(release);
            setHasUpdate(true);
            setIsModalOpen(true);
          }
        } else {
          toast({
            title: t("settings.aboutSettings.noUpdate") || "已是最新版本",
            status: "success",
            duration: 2000,
            isClosable: true,
          });
        }
      } else {
        toast({
          title: t("settings.aboutSettings.checkFailed") || "检查失败",
          status: "error",
          duration: 2000,
          isClosable: true,
        });
      }
    } catch (error) {
      console.error("Failed to check for updates:", error);
      toast({
        title: t("settings.aboutSettings.checkFailed") || "检查失败",
        status: "error",
        duration: 2000,
        isClosable: true,
      });
    } finally {
      setIsChecking(false);
    }
  }, [isDownloading, isDownloadComplete, startDownload, t, toast]);

  // 弹窗"下载"按钮：用户手动点击，无论静默开关是否开启都允许下载
  const manualDownload = useCallback(async () => {
    // 已在下载 / 已下完时不再静默吞掉点击：开弹窗说明现状，用户才知道发生了什么
    if (isDownloading || isDownloadComplete) {
      setIsModalOpen(true);
      toast({
        title: t("settings.aboutSettings.updateModal.downloading") || "下载中",
        description: isDownloadComplete
          ? t("settings.aboutSettings.updateModal.downloadComplete") || "下载完成，请选择操作"
          : t("settings.aboutSettings.updateModal.alreadyDownloading") || "正在后台下载，可在弹窗里查看进度",
        status: "info",
        duration: 2500,
        isClosable: true,
      });
      return;
    }
    let release = latestRelease;
    if (!release) {
      release = await fetchLatestRelease();
    }
    if (!release) {
      toast({
        title: t("settings.aboutSettings.checkFailed") || "检查失败",
        status: "error",
        duration: 2000,
        isClosable: true,
      });
      return;
    }
    const found = compareVersions(CURRENT_VERSION, release.tag_name);
    if (!found) {
      toast({
        title: t("settings.aboutSettings.noUpdate") || "已是最新版本",
        status: "success",
        duration: 2000,
        isClosable: true,
      });
      return;
    }
    await startDownload(release, false, true);
  }, [isDownloading, isDownloadComplete, latestRelease, startDownload, t, toast]);

  // 失败重试：清掉失败与完成标记后重新走一次手动下载
  const retryDownload = useCallback(async () => {
    downloadStartedRef.current = false;
    isDownloadCompleteRef.current = false;
    downloadedUpdateMetaRef.current = null;
    setDownloadError("");
    setIsDownloadComplete(false);
    setDownloadedFilePath("");
    setIsDownloading(false);
    setDownloadProgress(0);
    setDisplayProgress(0);
    setDownloadBytes(0);
    setDownloadTotal(0);
    targetProgressRef.current = 0;
    displayProgressRef.current = 0;
    const release = latestRelease ?? (await fetchLatestRelease());
    if (!release) {
      setDownloadError(t("settings.aboutSettings.checkFailed") || "检查失败，请稍后再试");
      return;
    }
    await startDownload(release, false, true);
  }, [latestRelease, startDownload, t]);

  const cancelDownload = useCallback(async () => {
    downloadCancelledRef.current = true;
    try {
      await invoke("cancel_download");
    } catch (error) {
      console.error("Failed to cancel download:", error);
      toast({
        title: t("settings.aboutSettings.updateModal.cancelDownloadFailed") || "取消下载失败",
        description: String(error),
        status: "error",
        duration: 3000,
        isClosable: true,
      });
      return;
    }
    downloadStartedRef.current = false;
    isDownloadCompleteRef.current = false;
    downloadedUpdateMetaRef.current = null;
    toast.closePersistent(UPDATE_ISLAND_ID);
    setDownloadError("");
    setIsDownloading(false);
    setIsDownloadComplete(false);
    setDownloadedFilePath("");
    setDownloadProgress(0);
    setDisplayProgress(0);
    setDownloadBytes(0);
    setDownloadTotal(0);
    targetProgressRef.current = 0;
    displayProgressRef.current = 0;
  }, [t, toast]);

  const handleSkip = useCallback(async () => {
    // 关闭灵动岛更新下载岛
    toast.closePersistent(UPDATE_ISLAND_ID);
    if (downloadedFilePath) {
      try {
        await invoke("delete_download_file", {
          filePath: downloadedFilePath,
        });
      } catch (error) {
        console.error("Failed to delete file:", error);
      }
    }
    downloadedUpdateMetaRef.current = null;
    downloadStartedRef.current = false;
    setIsModalOpen(false);
    setIsDownloadComplete(false);
    setDownloadedFilePath("");
    setIsDownloading(false);
    setLatestRelease(null);
    setHasUpdate(false);
  }, [downloadedFilePath, toast]);

  const openModal = useCallback(() => setIsModalOpen(true), []);
  const closeModal = useCallback(() => setIsModalOpen(false), []);
  const toggleModal = useCallback(() => setIsModalOpen((v) => !v), []);

  const value = useMemo<UpdateContextValue>(
    () => ({
      latestRelease,
      hasUpdate,
      isChecking,
      isDownloading,
      downloadProgress: displayProgress,
      downloadBytes,
      downloadTotal,
      downloadError,
      isDownloadComplete,
      downloadedFilePath,
      isModalOpen,
      autoUpdateEnabled,
      setAutoUpdateEnabled,
      openModal,
      closeModal,
      toggleModal,
      handleCheckUpdate,
      manualDownload,
      cancelDownload,
      retryDownload,
      handleInstall,
      handleSkip,
    }),
    [
      latestRelease,
      hasUpdate,
      isChecking,
      isDownloading,
      displayProgress,
      downloadBytes,
      downloadTotal,
      downloadError,
      isDownloadComplete,
      downloadedFilePath,
      isModalOpen,
      autoUpdateEnabled,
      setAutoUpdateEnabled,
      openModal,
      closeModal,
      toggleModal,
      handleCheckUpdate,
      manualDownload,
      cancelDownload,
      retryDownload,
      handleInstall,
      handleSkip,
    ],
  );

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}
