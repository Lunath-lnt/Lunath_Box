import { describe, it, expect } from "vitest";
import {
  parseYrc,
  parseLrcEnhanced,
  getLineProgress,
  calculateScrollOffset,
  buildKaraokeLines,
} from "./karaoke-lyrics";
import type { KaraokeLine } from "@/types/music";

// ── YRC 逐字歌词解析 ──
describe("parseYrc", () => {
  it("绝对时间戳：解析词、字符偏移、行时长与 charCount", () => {
    const lines = parseYrc("[1000,2000](1000,500,0)He(1500,500,0)llo");
    expect(lines).toHaveLength(1);
    const l = lines[0];
    expect(l.time).toBe(1);
    expect(l.duration).toBe(2);
    expect(l.text).toBe("Hello");
    expect(l.hasKaraoke).toBe(true);
    expect(l.charCount).toBe(5);
    expect(l.words).toHaveLength(2);
    expect(l.words![0]).toEqual({ text: "He", t: 1, d: 0.5, c0: 0, c1: 2 });
    expect(l.words![1]).toEqual({ text: "llo", t: 1.5, d: 0.5, c0: 2, c1: 5 });
  });

  it("相对行头的偏移时间戳（未超过行头-500ms 时按偏移累加）", () => {
    const lines = parseYrc("[5000,2000](0,500,0)你(500,500,0)好");
    expect(lines[0].time).toBe(5);
    expect(lines[0].text).toBe("你好");
    expect(lines[0].charCount).toBe(2);
    expect(lines[0].words!.map((w) => w.t)).toEqual([5, 5.5]);
  });

  it("空歌词/纯空白/无时间戳行/负时间戳 → 空数组", () => {
    expect(parseYrc("")).toEqual([]);
    expect(parseYrc("   \n\t ")).toEqual([]);
    expect(parseYrc("plain text without timestamps")).toEqual([]);
    expect(parseYrc("[-100,500]neg")).toEqual([]);
    expect(parseYrc("[abc,def]bad")).toEqual([]);
  });

  it("无逐词数据时降级为纯文本行", () => {
    const lines = parseYrc("[1000,1000]Plain text here");
    expect(lines).toHaveLength(1);
    expect(lines[0].hasKaraoke).toBe(false);
    expect(lines[0].text).toBe("Plain text here");
    expect(lines[0].charCount).toBe(15);
    expect(lines[0].words).toBeUndefined();
  });

  it("乱序输入按起始时间升序排序", () => {
    const lines = parseYrc("[5000,1000](5000,500,0)B\n[1000,1000](1000,500,0)A");
    expect(lines.map((l) => l.text)).toEqual(["A", "B"]);
    expect(lines.map((l) => l.time)).toEqual([1, 5]);
  });

  it("重复行头时间戳：两条都保留，时长各按其行头", () => {
    const lines = parseYrc("[1000,2000](1000,500,0)X\n[1000,0](1000,500,0)Y");
    expect(lines).toHaveLength(2);
    expect(lines[0].time).toBe(1);
    expect(lines[1].time).toBe(1);
    // X 行头时长 2s 保留；Y 行头时长 0 → 无下一行 → 回落 4.8s
    expect(lines[0].duration).toBe(2);
    expect(lines[1].duration).toBeCloseTo(4.8, 6);
  });

  it("行时长推断：0 → 下一行间隔；末行 0 → 4.8；超长钳制到 12", () => {
    const lines = parseYrc(
      "[1000,0](1000,500,0)A\n[4000,0](4000,500,0)B\n[8000,30000](8000,500,0)C"
    );
    expect(lines.map((l) => l.duration)).toEqual([3, 4, 12]);
  });
});

// ── LRC 逐行歌词解析 ──
describe("parseLrcEnhanced", () => {
  it("基础解析：多时间戳展开、分钟换算、同刻翻译合并、空白行跳过", () => {
    const lines = parseLrcEnhanced(
      "[00:01.50]你好\n[00:10][00:20]副歌\n[00:30]\nno-timestamp\n[02:05.00]长歌",
      "[00:01.50]Hello"
    );
    expect(lines.map((l) => l.time)).toEqual([1.5, 10, 20, 125]);
    expect(lines[0].text).toBe("你好");
    expect(lines[0].translation).toBe("Hello");
    expect(lines[1].text).toBe("副歌");
    expect(lines[1].translation).toBeUndefined();
    expect(lines[3].time).toBe(125);
    expect(parseLrcEnhanced("")).toEqual([]);
  });
});

// ── 行进度计算 ──
describe("getLineProgress", () => {
  it("无逐词数据：行级平滑，未开始≈0、已结束=1", () => {
    const line = { time: 10, duration: 4, text: "abc", charCount: 3, hasKaraoke: false };
    const next = { time: 14, duration: 4, text: "de", charCount: 2, hasKaraoke: false };
    expect(getLineProgress(undefined, next, 12)).toBe(0);
    expect(getLineProgress(line, next, 5)).toBe(0);
    const mid = getLineProgress(line, next, 12);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(getLineProgress(line, next, 100)).toBe(1);
  });

  it("有逐词数据：词内插值精确、跨词推进、结束返回 1", () => {
    const line: KaraokeLine = {
      time: 0,
      duration: 4,
      text: "abcd",
      charCount: 4,
      hasKaraoke: true,
      words: [
        { text: "ab", t: 1, d: 1, c0: 0, c1: 2 },
        { text: "cd", t: 2, d: 1, c0: 2, c1: 4 },
      ],
    };
    const next = { time: 4, duration: 4, text: "x", charCount: 1, hasKaraoke: false };
    expect(getLineProgress(line, next, 0)).toBe(0); // 首词未开始
    expect(getLineProgress(line, next, 1.5)).toBeCloseTo(0.265, 3); // 首词内 53%
    expect(getLineProgress(line, next, 2.5)).toBeCloseTo(0.765, 3); // 第二词内 53%
    expect(getLineProgress(line, next, 10)).toBe(1); // 全部唱完
  });
});

// ── 超长歌词滚动 ──
describe("calculateScrollOffset", () => {
  it("门限与中点：前 8% 静止、78% 起贴边、中点恰为 -limit/2", () => {
    expect(calculateScrollOffset(0.5, 0)).toBe(0); // limit<=0
    expect(calculateScrollOffset(0.5, -10)).toBe(0);
    expect(calculateScrollOffset(0, 200)).toBe(0);
    expect(calculateScrollOffset(0.079, 200)).toBe(0); // < startGate
    expect(calculateScrollOffset(0.43, 200)).toBeCloseTo(-100, 6); // t=0.5 → eased=0.5
    expect(calculateScrollOffset(0.78, 200)).toBe(-200); // >= endGate
    expect(calculateScrollOffset(1, 200)).toBe(-200);
    expect(calculateScrollOffset(-5, 200)).toBe(0); // 进度钳制到 0
    expect(calculateScrollOffset(9, 200)).toBe(-200); // 进度钳制到 1
  });
});

// ── 统一入口 ──
describe("buildKaraokeLines", () => {
  it("空输入 → []；YRC 优先并合并翻译；YRC 无效则回退 LRC；都无则 []", () => {
    expect(buildKaraokeLines(null)).toEqual([]);
    expect(buildKaraokeLines(undefined)).toEqual([]);

    const withYrc = buildKaraokeLines({
      lyric: "[00:09]应被忽略",
      yrc: "[1000,2000](1000,500,0)Hi",
      translation: "[00:01.00]嗨",
    });
    expect(withYrc).toHaveLength(1);
    expect(withYrc[0].text).toBe("Hi");
    expect(withYrc[0].hasKaraoke).toBe(true);
    expect(withYrc[0].translation).toBe("嗨");

    const fallback = buildKaraokeLines({ lyric: "[00:02.00]line", yrc: "garbage" });
    expect(fallback).toHaveLength(1);
    expect(fallback[0].text).toBe("line");
    expect(fallback[0].hasKaraoke).toBe(false);

    expect(buildKaraokeLines({ lyric: "" })).toEqual([]);
  });
});