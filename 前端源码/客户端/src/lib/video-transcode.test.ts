import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// video-transcode 依赖 WebView 侧 MediaRecorder/canvas/video/requestAnimationFrame 与
// Tauri IPC，全部用 vi.stubGlobal 假件替换（与 img-retry.test 同款做法），测真实逻辑：
// - 异步流程靠 fake video 手动 fire loadedmetadata/error/ended 精确驱动；
// - fake Blob 的 arrayBuffer 可延迟，用来验证分片串行不乱序；
// - 断言走可还原的真值：base64 分片逐块还原、绘制坐标、进度数值、命令序列。

const h = vi.hoisted(() => ({
  state: {
    invoke: vi.fn(),
    convertFileSrc: vi.fn((p: string) => "asset://localhost/" + p),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => h.state.invoke(...args),
  convertFileSrc: (p: string) => h.state.convertFileSrc(p),
}));

import { transcodeVideoToFile, sanitizeFileName, type TranscodeOptions } from "./video-transcode";

type Handler = () => void;

interface FakeBlob {
  size: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

function makeBlob(bytes: Uint8Array, delayMs = 0): FakeBlob {
  return {
    size: bytes.byteLength,
    arrayBuffer: async () => {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      return bytes.slice().buffer as ArrayBuffer;
    },
  };
}

function makeVideo(over: Record<string, unknown> = {}) {
  const handlers: Record<string, Handler[]> = {};
  const calls: string[] = [];
  const v = {
    src: "",
    muted: false,
    playsInline: false,
    duration: 10,
    currentTime: 0,
    readyState: 4,
    videoWidth: 1920,
    videoHeight: 1080,
    addEventListener: (type: string, fn: Handler) => {
      handlers[type] = handlers[type] ?? [];
      handlers[type].push(fn);
    },
    play: () => {
      calls.push("play");
      return Promise.resolve();
    },
    removeAttribute: (k: string) => {
      calls.push("removeAttr:" + k);
    },
    load: () => {
      calls.push("load");
    },
    // 默认 captureStream 记录调用并给空音轨；个别用例覆盖它
    captureStream: () => {
      calls.push("captureStream");
      return { getAudioTracks: () => [] as unknown[] };
    },
    fire: (type: string) => {
      for (const fn of handlers[type] ?? []) fn();
    },
    calls,
    handlers,
    ...over,
  };
  return v;
}

function makeCanvas(withCtx: boolean) {
  const drawCalls: [string, unknown[]][] = [];
  const addedTracks: unknown[] = [];
  const trackStops: number[] = [];
  const ctx = {
    fillStyle: "",
    fillRect: (...a: number[]) => {
      drawCalls.push(["fillRect", a]);
    },
    drawImage: (...a: unknown[]) => {
      drawCalls.push(["drawImage", a]);
    },
  };
  const canvas = {
    width: 0,
    height: 0,
    capturedFps: 0,
    getContext: (kind: string) => (withCtx && kind === "2d" ? ctx : null),
    captureStream: (fps: number) => {
      canvas.capturedFps = fps;
      return {
        addTrack: (t: unknown) => {
          addedTracks.push(t);
        },
        getTracks: () => [{ stop: () => trackStops.push(1) }],
      };
    },
    drawCalls,
    addedTracks,
    trackStops,
  };
  return canvas;
}

function installMediaRecorder(supported: string[]) {
  const instances: unknown[] = [];
  class FakeMediaRecorder {
    static isTypeSupported = (t: string) => supported.includes(t);
    ondataavailable: ((e: { data: FakeBlob | null }) => void) | null = null;
    stream: unknown;
    options: Record<string, unknown>;
    startTimeslice = -1;
    stopped = false;
    stopHandlers: Handler[] = [];
    constructor(stream: unknown, options: Record<string, unknown>) {
      this.stream = stream;
      this.options = options;
      instances.push(this);
    }
    addEventListener(type: string, fn: Handler) {
      if (type === "stop") this.stopHandlers.push(fn);
    }
    start(timeslice?: number) {
      this.startTimeslice = timeslice ?? -1;
    }
    stop() {
      this.stopped = true;
      for (const fn of this.stopHandlers) fn();
    }
    emit(data: FakeBlob | null) {
      this.ondataavailable?.({ data });
    }
  }
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  return instances as FakeMediaRecorder[];
}

function installDom(video: unknown, canvas: unknown) {
  const intervals: { id: number; fn: () => void; ms: number }[] = [];
  const clearedIds: number[] = [];
  const rafs: { id: number; fn: (now: number) => void }[] = [];
  const cancelledIds: number[] = [];
  vi.stubGlobal("document", {
    createElement: (tag: string) => (tag === "video" ? video : canvas),
  });
  vi.stubGlobal("window", {
    setInterval: (fn: () => void, ms: number) => {
      const id = intervals.length + 1;
      intervals.push({ id, fn, ms });
      return id;
    },
    clearInterval: (id: number) => {
      clearedIds.push(id);
    },
  });
  vi.stubGlobal("requestAnimationFrame", (fn: (now: number) => void) => {
    const id = rafs.length + 1;
    rafs.push({ id, fn });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    cancelledIds.push(id);
  });
  return { intervals, clearedIds, rafs, cancelledIds };
}

const ALL_MIME = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm",
];

function setup(
  config: { supported?: string[]; withCtx?: boolean; video?: Record<string, unknown> } = {}
) {
  const video = makeVideo(config.video);
  const canvas = makeCanvas(config.withCtx ?? true);
  const dom = installDom(video, canvas);
  const recs = installMediaRecorder(config.supported ?? ALL_MIME);
  h.state.invoke.mockReset();
  h.state.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "wallpaper_export_begin" || cmd === "wallpaper_export_finish") return "C:\\out\\exported.mp4";
    return undefined;
  });
  return { video, canvas, dom, recs };
}
type Env = ReturnType<typeof setup>;

const opts = (over: Partial<TranscodeOptions> = {}): TranscodeOptions => ({
  width: 1280,
  height: 720,
  fps: 30,
  bitrateMbps: 8,
  keepAudio: false,
  ...over,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

const cmds = () => h.state.invoke.mock.calls.map((c) => c[0] as string);
const chunkCalls = () =>
  h.state.invoke.mock.calls.filter((c) => c[0] === "wallpaper_export_chunk") as unknown as [
    string,
    { data: string },
  ][];
const beginName = () => {
  const call = h.state.invoke.mock.calls.find((c) => c[0] === "wallpaper_export_begin");
  return (call?.[1] as { defaultName: string }).defaultName;
};

/** 跑完整流程：等元数据 → 发一小块数据 → 触发 ended */
async function runToCompletion(env: Env, sourcePath: string, baseName: string, o: TranscodeOptions) {
  const p = transcodeVideoToFile(sourcePath, baseName, o);
  await flush();
  env.video.fire("loadedmetadata");
  await flush();
  env.recs[0].emit(makeBlob(new Uint8Array([1, 2, 3, 4])));
  env.video.fire("ended");
  return await p;
}

const decode = (s: string) => Array.from(Buffer.from(s, "base64"));

beforeEach(() => {
  h.state.invoke.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("transcodeVideoToFile：前置校验", () => {
  it("空 sourcePath 直接抛错，不碰任何后端命令", async () => {
    setup();
    await expect(transcodeVideoToFile("", "a", opts())).rejects.toThrow("没有可转码的视频");
    expect(h.state.invoke).not.toHaveBeenCalled();
  });

  it("MediaRecorder 不存在（WebView 不支持）时抛错且不开始导出", async () => {
    setup();
    vi.stubGlobal("MediaRecorder", undefined);
    await expect(transcodeVideoToFile("C:\\v\\a.mp4", "a", opts())).rejects.toThrow("不支持视频编码");
    expect(h.state.invoke).not.toHaveBeenCalled();
  });

  it("候选 MIME 全部不支持时抛同样的错", async () => {
    setup({ supported: [] });
    await expect(transcodeVideoToFile("C:\\v\\a.mp4", "a", opts())).rejects.toThrow("不支持视频编码");
    expect(h.state.invoke).not.toHaveBeenCalled();
  });

  it("画布上下文创建失败时抛错，且不调用导出收尾", async () => {
    const env = setup({ withCtx: false });
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts());
    await flush();
    env.video.fire("loadedmetadata");
    await expect(p).rejects.toThrow("无法创建画布上下文");
    expect(cmds()).toContain("wallpaper_export_begin");
    expect(cmds()).not.toContain("wallpaper_export_finish");
  });

  it("视频解码失败事件 → 抛「视频无法解码」", async () => {
    const env = setup();
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts());
    await flush();
    env.video.fire("error");
    await expect(p).rejects.toThrow("视频无法解码");
    expect(cmds()).not.toContain("wallpaper_export_finish");
  });
});

describe("MIME 选型（优先 mp4(h264)，退回 webm(vp9)）", () => {
  it("全部支持时选第一个候选 mp4(h264)", async () => {
    const env = setup();
    await runToCompletion(env, "C:\\v\\a.mp4", "a", opts());
    expect(env.recs[0].options.mimeType).toBe("video/mp4;codecs=avc1.42E01E,mp4a.40.2");
    expect(beginName().endsWith(".mp4")).toBe(true);
  });

  it("只支持 video/mp4（无 codecs 变体）时选它", async () => {
    const env = setup({ supported: ["video/mp4"] });
    await runToCompletion(env, "C:\\v\\a.mp4", "a", opts());
    expect(env.recs[0].options.mimeType).toBe("video/mp4");
    expect(beginName().endsWith(".mp4")).toBe(true);
  });

  it("只有 webm 变体可用时退回 webm，扩展名同步改为 .webm", async () => {
    const env = setup({ supported: ["video/webm;codecs=vp9,opus"] });
    await runToCompletion(env, "C:\\v\\a.mp4", "a", opts());
    expect(env.recs[0].options.mimeType).toBe("video/webm;codecs=vp9,opus");
    expect(beginName().endsWith(".webm")).toBe(true);

    const env2 = setup({ supported: ["video/webm"] });
    await runToCompletion(env2, "C:\\v\\a.mp4", "a", opts());
    expect(env2.recs[0].options.mimeType).toBe("video/webm");
    expect(beginName().endsWith(".webm")).toBe(true);
  });
});

describe("导出命名", () => {
  it("去一层扩展名 + 宽x高 + 扩展名；空 baseName 用 wallpaper", async () => {
    const names: string[] = [];
    for (const baseName of ["myvideo.mp4", "clip.tar.gz", "noext", ""]) {
      const env = setup();
      await runToCompletion(env, "C:\\v\\a.mp4", baseName, opts());
      names.push(beginName());
    }
    expect(names).toEqual([
      "myvideo_1280x720.mp4",
      "clip.tar_1280x720.mp4", // 只剥最后一层扩展名
      "noext_1280x720.mp4",
      "wallpaper_1280x720.mp4",
    ]);
  });
});

describe("transcodeVideoToFile：主流程", () => {
  it("命令序列、进度消息、收尾清理与返回值", async () => {
    const env = setup();
    const reports: [number, string][] = [];
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "myvideo.mp4", opts({
      onProgress: (n, m) => reports.push([n, m]),
    }));
    await flush();
    // 文件地址经 convertFileSrc 转成 WebView 可加载的 src
    expect(h.state.convertFileSrc).toHaveBeenCalledWith("C:\\v\\a.mp4");
    expect(env.video.src).toBe("asset://localhost/C:\\v\\a.mp4");

    env.video.fire("loadedmetadata");
    await flush();
    expect(env.recs[0].startTimeslice).toBe(1000); // 每秒吐一个分片
    expect(env.dom.intervals[0].ms).toBe(500); // 进度心跳 500ms
    expect(reports).toContainEqual([0, "正在选择导出位置…"]);
    expect(reports).toContainEqual([0, "开始转码…"]);

    env.recs[0].emit(makeBlob(new Uint8Array([1, 2, 3, 4])));
    env.video.fire("ended");
    const saved = await p;

    expect(saved).toBe("C:\\out\\exported.mp4");
    expect(cmds()).toEqual(["wallpaper_export_begin", "wallpaper_export_chunk", "wallpaper_export_finish"]);
    expect(decode(chunkCalls()[0][1].data)).toEqual([1, 2, 3, 4]);
    // 收尾：进度定时器与 rAF 取消、流轨道停止、video 卸载
    expect(env.dom.clearedIds).toEqual([env.dom.intervals[0].id]);
    expect(env.dom.cancelledIds).toContain(env.dom.rafs[0].id);
    expect(env.canvas.trackStops).toHaveLength(1);
    expect(env.video.calls).toEqual(["play", "removeAttr:src", "load"]);
    expect(reports[reports.length - 2]).toEqual([99, "正在写入文件…"]);
    expect(reports[reports.length - 1]).toEqual([100, "已导出：C:\\out\\exported.mp4"]);
    expect(env.video.muted).toBe(true); // keepAudio=false → 静音
  });

  it("录制器参数：mime + 码率 Mbps→bps 换算（含四舍五入）", async () => {
    const env = setup();
    await runToCompletion(env, "C:\\v\\a.mp4", "a", opts({ bitrateMbps: 2.5, fps: 24 }));
    expect(env.recs[0].options).toEqual({
      mimeType: "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      videoBitsPerSecond: 2_500_000,
    });
    expect(env.canvas.capturedFps).toBe(24); // 画布流按目标帧率捕获

    const env2 = setup();
    await runToCompletion(env2, "C:\\v\\a.mp4", "a", opts({ bitrateMbps: 0.1 }));
    expect(env2.recs[0].options.videoBitsPerSecond).toBe(100_000);
  });

  it("不传 onProgress 也能完整跑完（默认空上报）", async () => {
    const env = setup();
    const saved = await runToCompletion(env, "C:\\v\\a.mp4", "a", opts());
    expect(saved).toBe("C:\\out\\exported.mp4");
    expect(cmds()).toContain("wallpaper_export_finish");
  });
});

describe("分片写入", () => {
  it("超过 1.5MB 切多块：1.5M/1.5M/0.1M，且逐块 base64 可还原拼回原字节", async () => {
    const env = setup();
    const bytes = new Uint8Array(3_100_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;

    const p = transcodeVideoToFile("C:\\v\\big.mp4", "big", opts());
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    env.recs[0].emit(makeBlob(bytes));
    env.video.fire("ended");
    await p;

    const written = chunkCalls();
    expect(written.map((c) => Buffer.from(c[1].data, "base64").byteLength)).toEqual([
      1_500_000,
      1_500_000,
      100_000,
    ]);
    const joined = Buffer.concat(written.map((c) => Buffer.from(c[1].data, "base64")));
    expect(Buffer.compare(joined, Buffer.from(bytes))).toBe(0);
  });

  it("写入串行：慢块不被后发快块插队（IPC 乱序会写花文件）", async () => {
    const env = setup();
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts());
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    env.recs[0].emit(makeBlob(new Uint8Array([1]), 30)); // arrayBuffer 慢 30ms
    env.recs[0].emit(makeBlob(new Uint8Array([2]))); // 后发但立即就绪
    env.video.fire("ended");
    await p;

    expect(chunkCalls().map((c) => decode(c[1].data))).toEqual([[1], [2]]);
  });

  it("空数据分片忽略，不发 chunk 命令", async () => {
    const env = setup();
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts());
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    env.recs[0].emit(null); // 无 data
    env.recs[0].emit(makeBlob(new Uint8Array(0))); // 0 字节
    env.video.fire("ended");
    await p;

    expect(chunkCalls()).toHaveLength(0);
    expect(cmds()).toEqual(["wallpaper_export_begin", "wallpaper_export_finish"]);
  });

  it("分片写入失败 → 整体抛出该错误，且不再调用导出收尾", async () => {
    const env = setup();
    h.state.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "wallpaper_export_begin") return "C:\\out\\x.mp4";
      if (cmd === "wallpaper_export_chunk") throw new Error("disk full");
      return undefined;
    });
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts());
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    env.recs[0].emit(makeBlob(new Uint8Array([9])));
    env.video.fire("ended");

    await expect(p).rejects.toThrow("disk full");
    expect(cmds()).not.toContain("wallpaper_export_finish");
    expect(env.recs[0].stopped).toBe(true); // 录制器照常停止，不挂死
  });
});

describe("音轨处理", () => {
  it("keepAudio=true：解除静音且把视频音轨并入导出流", async () => {
    const tr1 = { id: 1 };
    const tr2 = { id: 2 };
    const env = setup({
      video: { captureStream: () => ({ getAudioTracks: () => [tr1, tr2] }) },
    });
    await runToCompletion(env, "C:\\v\\a.mp4", "a", opts({ keepAudio: true }));
    expect(env.video.muted).toBe(false);
    expect(env.canvas.addedTracks).toEqual([tr1, tr2]);
  });

  it("captureStream 抛异常时降级静音导出，不阻断流程", async () => {
    const env = setup({
      video: {
        captureStream: () => {
          throw new Error("no capture");
        },
      },
    });
    const saved = await runToCompletion(env, "C:\\v\\a.mp4", "a", opts({ keepAudio: true }));
    expect(saved).toBe("C:\\out\\exported.mp4");
    expect(env.canvas.addedTracks).toHaveLength(0);
  });

  it("keepAudio=false：不碰 captureStream 且静音", async () => {
    const env = setup();
    await runToCompletion(env, "C:\\v\\a.mp4", "a", opts({ keepAudio: false }));
    expect(env.video.muted).toBe(true);
    expect(env.video.calls).not.toContain("captureStream");
    expect(env.canvas.addedTracks).toHaveLength(0);
  });
});

describe("绘制与进度", () => {
  it("cover 绘制：等比铺满并居中裁切（坐标含小数）", async () => {
    const env = setup();
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts({ width: 1000, height: 1000 }));
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    // 源 1920x1080 → 目标 1000x1000：scale=1000/1080≈0.9259，宽 1777.78 水平居中裁切
    env.dom.rafs[env.dom.rafs.length - 1].fn(40);
    const draws = env.canvas.drawCalls.filter((c) => c[0] === "drawImage");
    expect(draws).toHaveLength(1);
    const args = draws[0][1] as unknown[];
    expect(args[0]).toBe(env.video);
    expect(args[1] as number).toBeCloseTo(-388.889, 2);
    expect(args[2] as number).toBeCloseTo(0, 5);
    expect(args[3] as number).toBeCloseTo(1777.778, 2);
    expect(args[4] as number).toBeCloseTo(1000, 5);
    env.video.fire("ended");
    await p;
  });

  it("帧节流按 1000/fps 间隔绘制；readyState<2 不绘制", async () => {
    const env = setup();
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts({ fps: 30 })); // 间隔 33.3ms
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    const step = (now: number) => env.dom.rafs[env.dom.rafs.length - 1].fn(now);
    const drawn = () => env.canvas.drawCalls.filter((c) => c[0] === "drawImage").length;

    step(0); // 0-0 < 33.3 → 不画
    step(20); // 20-0 < 33.3 → 不画
    step(40); // 40-0 ≥ 33.3 → 画
    step(50); // 50-40 < 33.3 → 不画
    step(75); // 75-40 ≥ 33.3 → 画
    expect(drawn()).toBe(2);

    env.video.readyState = 1; // 帧没准备好
    step(120); // 间隔够但 readyState<2 → 不画
    expect(drawn()).toBe(2);
    env.video.fire("ended");
    await p;
  });

  it("fps=0 时限频兜底为 1000ms 间隔（Math.max(1, fps)）", async () => {
    const env = setup();
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts({ fps: 0 }));
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    const step = (now: number) => env.dom.rafs[env.dom.rafs.length - 1].fn(now);
    const drawn = () => env.canvas.drawCalls.filter((c) => c[0] === "drawImage").length;
    step(0);
    step(999); // 999-0 < 1000 → 不画
    expect(drawn()).toBe(0);
    step(1000);
    expect(drawn()).toBe(1);
    env.video.fire("ended");
    await p;
  });

  it("源尺寸为 0 时按目标尺寸兜底（videoWidth || opts.width）", async () => {
    const env = setup({ video: { videoWidth: 0, videoHeight: 0 } });
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts({ width: 800, height: 600 }));
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    env.dom.rafs[env.dom.rafs.length - 1].fn(40);
    const args = env.canvas.drawCalls.find((c) => c[0] === "drawImage")?.[1] as unknown[];
    expect(args[1] as number).toBeCloseTo(0, 5);
    expect(args[3] as number).toBeCloseTo(800, 5);
    expect(args[4] as number).toBeCloseTo(600, 5);
    env.video.fire("ended");
    await p;
  });

  it("进度按 currentTime/duration 换算，消息带百分比", async () => {
    const env = setup();
    const reports: [number, string][] = [];
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts({
      onProgress: (n, m) => reports.push([n, m]),
    }));
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    env.video.currentTime = 5;
    env.dom.intervals[0].fn();
    expect(reports).toContainEqual([50, "转码中 50%"]);
    env.video.fire("ended");
    await p;
  });

  it("进度封顶 99（播放位置超过总时长也不上 100）", async () => {
    const env = setup();
    const reports: [number, string][] = [];
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts({
      onProgress: (n, m) => reports.push([n, m]),
    }));
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    env.video.currentTime = 20; // 超过总时长
    env.dom.intervals[0].fn();
    expect(reports).toContainEqual([99, "转码中 99%"]); // 封顶，不出现 100 直至写完
    env.video.fire("ended");
    await p;
  });

  it("duration 在元数据时刻就非有限值时进度恒为 0", async () => {
    // duration 是 loadedmetadata 之后一次性读取的（Number.isFinite 兜底成 0），
    // 所以非法时长必须从元数据时刻起就是 NaN
    const env = setup({ video: { duration: NaN } });
    const reports: [number, string][] = [];
    const p = transcodeVideoToFile("C:\\v\\a.mp4", "a", opts({
      onProgress: (n, m) => reports.push([n, m]),
    }));
    await flush();
    env.video.fire("loadedmetadata");
    await flush();
    env.video.currentTime = 3;
    env.dom.intervals[0].fn();
    expect(reports).toContainEqual([0, "转码中 0%"]);
    env.video.fire("ended");
    await p;
  });
});

describe("文件名清洗 sanitizeFileName（导出命名安全）", () => {
  it("兼容既有口径：去一层扩展名、保留普通名字", () => {
    expect(sanitizeFileName("myvideo.mp4")).toBe("myvideo");
    expect(sanitizeFileName("clip.tar.gz")).toBe("clip.tar"); // 只剥最后一层扩展名
    expect(sanitizeFileName("noext")).toBe("noext");
  });

  it("非法字符（< > : \" / \\ | ? *）连串替换为 _，路径分隔符不再带出目录", () => {
    expect(sanitizeFileName("a:b*c?.mp4")).toBe("a_b_c");
    expect(sanitizeFileName("C:\\evil\\name?.mp4")).toBe("C_evil_name");
    expect(sanitizeFileName("x|y\"z<w>v.mp4")).toBe("x_y_z_w_v");
    expect(sanitizeFileName("dir/name.mp4")).toBe("dir_name");
  });

  it("控制字符（0x00-0x1F）同样清洗", () => {
    expect(sanitizeFileName("a\u0000b\u001fc.mp4")).toBe("a_b_c");
  });

  it("空名/纯符号/纯点名回落到 wallpaper（可自定义 fallback）", () => {
    for (const bad of ["", "   ", ".mp4", "???", "..."]) {
      expect(sanitizeFileName(bad)).toBe("wallpaper");
    }
    expect(sanitizeFileName("", "video")).toBe("video");
  });

  it("Windows 保留设备名加前缀 _（含 con.tar.gz 这类带点形态），相似名不误伤", () => {
    expect(sanitizeFileName("CON.mp4")).toBe("_CON");
    expect(sanitizeFileName("nul")).toBe("_nul");
    expect(sanitizeFileName("com1.tar.gz")).toBe("_com1.tar");
    expect(sanitizeFileName("lpt9.txt")).toBe("_lpt9");
    expect(sanitizeFileName("auxiliary.mp4")).toBe("auxiliary"); // 非保留名
    expect(sanitizeFileName("COM10.mp4")).toBe("COM10"); // COM10 不在保留清单
  });

  it("裁掉首尾空白与结尾的点/空格/下划线（Windows 静默裁剪结尾点和空格）", () => {
    expect(sanitizeFileName("  my clip  .mp4")).toBe("my clip");
    expect(sanitizeFileName("name...mp4")).toBe("name");
    expect(sanitizeFileName("name. . ")).toBe("name");
    expect(sanitizeFileName("my_clip_")).toBe("my_clip");
  });

  it("超长按码点截断到 100，不切开代理对", () => {
    expect(sanitizeFileName("x".repeat(300))).toBe("x".repeat(100));
    const emoji = "😀".repeat(150);
    expect(sanitizeFileName(emoji)).toBe("😀".repeat(100));
  });

  it("端到端：wallpaper_export_begin 的 defaultName 同样安全", async () => {
    const cases: [string, string][] = [
      ["my:video?.mp4", "my_video_1280x720.mp4"],
      ["C:\\evil\\name.mp4", "C_evil_name_1280x720.mp4"],
      ["CON.mp4", "_CON_1280x720.mp4"],
      ["...", "wallpaper_1280x720.mp4"],
    ];
    for (const [baseName, expected] of cases) {
      const env = setup();
      await runToCompletion(env, "C:\\v\\a.mp4", baseName, opts());
      expect(beginName()).toBe(expected);
      expect(beginName()).not.toMatch(/[<>:"/\\|?*]/);
    }
  });
});
