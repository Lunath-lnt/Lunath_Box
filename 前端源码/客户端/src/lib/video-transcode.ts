import { convertFileSrc, invoke } from "@tauri-apps/api/core";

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
  if (!sourcePath) throw new Error("没有可转码的视频");

  const mime = pickMimeType();
  if (!mime) throw new Error("当前 WebView 不支持视频编码（MediaRecorder 不可用）");

  const ext = extFromMime(mime);
  const safeName = (baseName || "wallpaper").replace(/\.[^.]+$/, "");
  report(0, "正在选择导出位置…");
  const outPath = await invoke<string>("wallpaper_export_begin", {
    defaultName: safeName + "_" + opts.width + "x" + opts.height + "." + ext,
  });

  const video = document.createElement("video");
  video.src = convertFileSrc(sourcePath);
  video.muted = !opts.keepAudio;
  video.playsInline = true;
  // 不挂到 DOM 上也能解码绘制，避免影响页面布局
  await new Promise<void>((resolve, reject) => {
    const onMeta = () => resolve();
    video.addEventListener("loadedmetadata", onMeta, { once: true });
    video.addEventListener("error", () => reject(new Error("视频无法解码")), { once: true });
  });

  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const canvas = document.createElement("canvas");
  canvas.width = opts.width;
  canvas.height = opts.height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("无法创建画布上下文");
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

  report(0, "开始转码…");
  recorder.start(1000);
  await video.play();
  rafId = requestAnimationFrame(draw);

  const progressTimer = window.setInterval(() => {
    const pct = duration > 0 ? Math.min(99, (video.currentTime / duration) * 100) : 0;
    report(pct, "转码中 " + pct.toFixed(0) + "%");
  }, 500);

  await new Promise<void>((resolve) => {
    video.addEventListener("ended", () => resolve(), { once: true });
  });
  window.clearInterval(progressTimer);
  cancelAnimationFrame(rafId);
  report(99, "正在写入文件…");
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
  report(100, "已导出：" + saved);
  return saved;
}
