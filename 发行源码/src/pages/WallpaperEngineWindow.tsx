import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import i18n from "@/lib/i18n";
import { useTranslation } from "react-i18next";
import {
  DEFAULT_WALLPAPER_SETTINGS,
  decidePolicyAction,
  effectiveFpsCap,
  prepareWallpaperVideo,
  getWallpaperSettings,
  getWallpaperSystemState,
  wallpaperWindowReady,
  type WallpaperSettings,
} from "@/lib/wallpaper";

/**
 * 动态壁纸引擎窗口（独立 WebView2，不占主窗口内存）。
 *
 * 这个页面只做一件事：把用户选的视频铺满屏幕并在桌面底层常驻播放。
 * - fpsCap = 0 时走 <video> 元素直出（GPU 合成、零额外拷贝，最省）；
 * - fpsCap > 0（或低功耗档）时改为 canvas 抽帧，用真实绘制频率限制输出帧率；
 * - 每 3 秒问一次系统状态（电池/锁屏/全屏应用/有声音），按用户策略 保持/暂停/停止。
 */
export default function WallpaperEngineWindow() {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef(0);
  const lastDrawRef = useRef(0);
  const stoppedByPolicyRef = useRef(false);
  const [settings, setSettings] = useState<WallpaperSettings>(DEFAULT_WALLPAPER_SETTINGS);
  const [hint, setHint] = useState(t("wallpaperEngine.window.preparing"));

  // 读设置 + 跟随主窗口的改动实时生效
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    (async () => {
      const s = await getWallpaperSettings();
      setSettings(s);
      unlisten = await listen<WallpaperSettings>("wallpaper-settings-changed", (e) => {
        setSettings(e.payload);
      });
    })().catch(() => setHint(i18n.t("wallpaperEngine.window.settingsFailed")));
    return () => {
      unlisten?.();
    };
  }, []);

  // 视频源变化：重新加载
  const [playbackPath, setPlaybackPath] = useState("");
  const [preparationAttempt, setPreparationAttempt] = useState(0);

  useEffect(() => {
    let disposed = false;
    const video = videoRef.current;
    if (!video) return;
    if (!settings.videoPath) {
      setPlaybackPath("");
      setHint(i18n.t("wallpaperEngine.window.noVideo"));
      return;
    }
    stoppedByPolicyRef.current = false;
    // 导入/改帧率时已经生成好成品文件，直接播放；不要再走准备流程（否则会重复转码）
    if (settings.prepared) {
      setPlaybackPath(settings.videoPath);
      video.src = convertFileSrc(settings.videoPath);
      video.load();
      setHint("");
      return;
    }
    setHint(i18n.t("wallpaperEngine.window.checkingCodec"));
    void prepareWallpaperVideo(settings.videoPath, preparationAttempt > 0)
      .then((prepared) => {
        if (disposed) return;
        setPlaybackPath(prepared.videoPath);
        video.src = convertFileSrc(prepared.videoPath);
        video.load();
        setHint("");
      })
      .catch((error) => {
        if (!disposed) setHint(i18n.t("wallpaperEngine.window.prepFailedPrefix") + String(error));
      });
    return () => {
      disposed = true;
    };
  }, [settings.videoPath, settings.prepared, preparationAttempt]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playbackPath) return;
    let recovered = false;
    const onCanPlay = () => {
      void wallpaperWindowReady().catch(() => {});
      void video.play().catch(() => setHint(i18n.t("wallpaperEngine.window.autoplayBlocked")));
    };
    const onError = () => {
      if (recovered || preparationAttempt > 0) {
        setHint(i18n.t("wallpaperEngine.window.webview2Unsupported"));
        return;
      }
      recovered = true;
      setHint(i18n.t("wallpaperEngine.window.converting"));
      setPreparationAttempt(1);
    };
    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("error", onError);
    return () => {
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("error", onError);
    };
  }, [playbackPath, preparationAttempt]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = settings.muted;
    video.volume = Math.max(0, Math.min(1, settings.volume));
    video.style.objectFit = settings.fitMode;
  }, [settings.muted, settings.volume, settings.fitMode]);

  // canvas 抽帧：只在需要限帧时启用（否则 video 直出更省）
  // 成品文件已经按目标帧率转好，直接 <video> 直出；只有旧配置/未成品时才实时抽帧。
  const fpsCap = settings.prepared ? 0 : effectiveFpsCap(settings);
  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    cancelAnimationFrame(rafRef.current);
    if (fpsCap <= 0) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    const interval = 1000 / fpsCap;
    const draw = (now: number) => {
      if (now - lastDrawRef.current >= interval) {
        lastDrawRef.current = now;
        if (video.readyState >= 2 && video.videoWidth > 0) {
          if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
          }
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        }
      }
      rafRef.current = requestAnimationFrame(draw);
    };
    rafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafRef.current);
  }, [fpsCap, playbackPath]);

  // 性能策略轮询：熄屏/全屏/电池/声音 四条件按优先级取一个动作
  useEffect(() => {
    let disposed = false;
    const tick = async () => {
      const video = videoRef.current;
      if (!video || disposed) return;
      try {
        const state = await getWallpaperSystemState();
        const action = decidePolicyAction(state, settings);
        if (action === "keep") {
          if (stoppedByPolicyRef.current && settings.videoPath) {
            stoppedByPolicyRef.current = false;
            video.src = convertFileSrc(playbackPath || settings.videoPath);
            video.load();
          }
          if (video.paused) await video.play().catch(() => {});
          return;
        }
        if (!video.paused) video.pause();
        if (action === "stop" && !stoppedByPolicyRef.current) {
          // 停止 = 真正释放解码器，比暂停更省内存/显存
          stoppedByPolicyRef.current = true;
          video.removeAttribute("src");
          video.load();
          setHint(i18n.t("wallpaperEngine.window.stoppedByPolicy"));
        }
      } catch {
        // 单次查询失败不影响播放，下一轮再试
      }
    };
    const timer = window.setInterval(tick, 3000);
    void tick();
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [settings]);

  const useCanvas = fpsCap > 0;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        margin: 0,
        background: "#000",
        overflow: "hidden",
        cursor: "default",
      }}
    >
      <video
        ref={videoRef}
        autoPlay
        loop
        muted={settings.muted}
        playsInline
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: settings.fitMode,
          // 限帧模式下由 canvas 显示，video 只负责解码
          opacity: useCanvas ? 0 : 1,
          pointerEvents: "none",
        }}
      />
      {useCanvas && (
        <canvas
          ref={canvasRef}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
        />
      )}
      {hint && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: "50%",
            transform: "translate(-50%, -50%)",
            color: "rgba(255,255,255,0.72)",
            font: "14px/1.6 system-ui, sans-serif",
            textAlign: "center",
            maxWidth: 520,
          }}
        >
          {hint}
        </div>
      )}
    </div>
  );
}
