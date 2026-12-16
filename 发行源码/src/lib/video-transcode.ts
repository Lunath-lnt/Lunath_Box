import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import i18n from "@/lib/i18n";

/** 分片大小：单次 IPC 传 1.5MB 原始数据（base64 后约 2MB），既快又不会把 JSON IPC 撑爆 */
const CHUNK_BYTES = 1_500_000;

export interface TranscodeOptions {
  /** 目标分辨率 */
  width: number;
  height: number;
  /** 导出帧率 */
  fps: number;
  /** 视频码率（Mbps） */
  bitrateMbps: number;
  /** 是否保留原音轨 */
  keepAudio: boolean;
  onProgress?: (percent: number, message: string) => void;
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + STEP)));
  }
  return btoa(binary);
}

/** 选一个 WebView2 支持的封装：优先 mp4(h264)，退回 webm(vp9) */
function pickMimeType(): string {
  const candidates = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm",
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c)) return c;
  }
  return "";
}

function extFromMime(mime: string): string {
  return mime.startsWith("video/mp4") ? "mp4" : "webm";
}

/** Windows 保留设备名：CON/PRN/AUX/NUL/COM1-9/LPT1-9，含「名字+扩展名」形态（如 con.tar.gz） */
const RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/**
 * 把任意来源的文件名主干清洗成可安全落盘的默认名（导出对话框用）。
 * 规则（逐条对应 Windows 文件名约束）：
 * 1. 去掉一层原扩展名——导出扩展名由编码格式决定（mp4/webm），旧名字的扩展名不带过去；
 * 2. 非法字符（< > : " / \ | ? * 与控制字符）连串替换为单个 `_`——路径分隔符一并消灭，
 *    否则默认名会带出目录（目录穿越）或让保存对话框直接失败；
 * 3. 裁掉首尾空白与结尾的点/空格/下划线（Windows 会静默裁剪结尾的点和空格）；
 * 4. 按码点截断到 100 字符（不切开代理对），截完再收一次结尾；
 * 5. 保留设备名加前缀 `_`（CON.mp4 也不合法，判定在第一个点之前）；
 * 6. 全被清洗掉的空名回落到 fallback。
 */
export function sanitizeFileName(baseName: string, fallback = "wallpaper"): string {
  let name = String(baseName ?? "").replace(/\.[^.]+$/, "");
  name = name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_");
  name = name.replace(/^\s+/, "").replace(/[.\s_]+$/, "");
  name = Array.from(name).slice(0, 100).join("").replace(/[.\s_]+$/, "");
  if (RESERVED_NAME_RE.test(name)) name = "_" + name;
  return name || fallback;
}

/**
 * 把视频按目标分辨率/帧率重新编码并保存成另一个文件（像剪辑软件的「导出为」）。
 *
 * 为什么不用 ffmpeg：工程里没有 ffmpeg sidecar，也不该为了这个功能往安装包里塞上百 MB
 * 的二进制。WebView2（Chromium）自带 canvas + MediaRecorder 编码，够用且零额外依赖。
 * 代价是转码按真实时长进行（30 秒视频约 30 秒），所以界面必须给进度。
 */
export async function transcodeVideoToFile(
  sourcePath: string,
  baseName: string,
  opts: TranscodeOptions
): Promise<string> {
  const report = opts.onProgress ?? (() => {});
  if (!sourcePath) throw new Error(i18n.t("wallpaperEngine.transcode.noSource"));

  const mime = pickMimeType();
  if (!mime) throw new Error(i18n.t("wallpaperEngine.transcode.codecUnsupported"));

  const ext = extFromMime(mime);
  const safeName = sanitizeFileName(baseName);
  report(0, i18n.t("wallpaperEngine.transcode.chooseTarget"));
  const outPath = await invoke<string>("wallpaper_export_begin", {
    defaultName: safeName + "_" + opts.width + "x" + opts.height + "." + ext,
  });

  try {
  const video = document.createElement("video");
  video.src = convertFileSrc(sourcePath);
  video.muted = !opts.keepAudio;
  video.playsInline = true;
  // 不挂到 DOM 上也能解码绘制，避免影响页面布局
  await new Promise<void>((resolve, reject) => {
    const onMeta = () => resolve();
    video.addEventListener("loadedmetadata", onMeta, { once: true });
    video.addEventListener("error", () => reject(new Error(i18n.t("wallpaperEngine.transcode.decodeFailed"))), { once: true });
  });

  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const canvas = document.createElement("canvas");
  canvas.width = opts.width;
  canvas.height = opts.height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error(i18n.t("wallpaperEngine.transcode.canvasFailed"));
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const stream = canvas.captureStream(opts.fps);
  if (opts.keepAudio) {
    try {
      const media = video as HTMLVideoElement & { captureStream?: () => MediaStream };
      const captured = media.captureStream?.();
      captured?.getAudioTracks().forEach((tr) => stream.addTrack(tr));
    } catch {
      // 拿不到音轨就静音导出，不阻断整个流程
    }
  }

  const recorder = new MediaRecorder(stream, {
    mimeType: mime,
    videoBitsPerSecond: Math.round(opts.bitrateMbps * 1_000_000),
  });

  // 分片写入必须串行：IPC 是异步的，乱序追加会把文件写花
  let writeChain: Promise<void> = Promise.resolve();
  let writeError: Error | null = null;
  let pendingWrites = 0;
  recorder.ondataavailable = (e: BlobEvent) => {
    if (!e.data || e.data.size === 0) return;
    pendingWrites += 1;
    writeChain = writeChain
      .then(async () => {
        const buf = await e.data.arrayBuffer();
        for (let off = 0; off < buf.byteLength; off += CHUNK_BYTES) {
          const slice = buf.slice(off, off + CHUNK_BYTES);
          await invoke("wallpaper_export_chunk", { data: toBase64(slice) });
        }
      })
      .catch((err: unknown) => {
        writeError = err instanceof Error ? err : new Error(String(err));
      })
      .finally(() => {
        pendingWrites -= 1;
      });
  };

  const stopped = new Promise<void>((resolve) => {
    recorder.addEventListener("stop", () => resolve(), { once: true });
  });

  const frameInterval = 1000 / Math.max(1, opts.fps);
  let lastDraw = 0;
  let rafId = 0;
  const draw = (now: number) => {
    if (now - lastDraw >= frameInterval) {
      lastDraw = now;
      if (video.readyState >= 2) {
        // cover 语义：等比铺满并居中裁切
        const vw = video.videoWidth || opts.width;
        const vh = video.videoHeight || opts.height;
        const scale = Math.max(opts.width / vw, opts.height / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        ctx.drawImage(video, (opts.width - dw) / 2, (opts.height - dh) / 2, dw, dh);
      }
    }
    rafId = requestAnimationFrame(draw);
  };

  report(0, i18n.t("wallpaperEngine.transcode.starting"));
  recorder.start(1000);
  await video.play();
  rafId = requestAnimationFrame(draw);

  const progressTimer = window.setInterval(() => {
    const pct = duration > 0 ? Math.min(99, (video.currentTime / duration) * 100) : 0;
    report(pct, i18n.t("wallpaperEngine.transcode.progress", { pct: pct.toFixed(0) }));
  }, 500);

  await new Promise<void>((resolve) => {
    video.addEventListener("ended", () => resolve(), { once: true });
  });
  window.clearInterval(progressTimer);
  cancelAnimationFrame(rafId);
  report(99, i18n.t("wallpaperEngine.transcode.writeFile"));
  recorder.stop();
  await stopped;
  while (pendingWrites > 0) {
    await writeChain;
  }
  await writeChain;
  stream.getTracks().forEach((t) => t.stop());
  video.removeAttribute("src");
  video.load();

  if (writeError) throw writeError;
  const saved = await invoke<string>("wallpaper_export_finish");
  report(100, i18n.t("wallpaperEngine.transcode.exported", { path: saved }));
  return saved;
  } catch (error) {
    await invoke("wallpaper_export_abort").catch(() => {});
    throw error;
  }
}
