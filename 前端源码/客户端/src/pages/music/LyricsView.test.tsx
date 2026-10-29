import { describe, it, expect } from "vitest";
import { parseLrc } from "./LyricsView";

describe("parseLrc", () => {
  it("空输入返回空数组", () => {
    expect(parseLrc("")).toEqual([]);
  });

  it("基础解析：时间转秒、文本保留", () => {
    const out = parseLrc("[00:01.50]你好\n[00:03.20]世界");
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ time: 1.5, text: "你好" });
    expect(out[1]).toMatchObject({ time: 3.2, text: "世界" });
  });

  it("按时间排序（乱序输入）", () => {
    const out = parseLrc("[00:10]后\n[00:02]前");
    expect(out[0].text).toBe("前");
    expect(out[1].text).toBe("后");
  });

  it("一行多个时间戳展开为多条", () => {
    const out = parseLrc("[00:01][00:05]副歌");
    expect(out).toHaveLength(2);
    expect(out[0].time).toBe(1);
    expect(out[1].time).toBe(5);
    expect(out.every((l) => l.text === "副歌")).toBe(true);
  });

  it("跳过无时间戳与纯时间戳行", () => {
    const out = parseLrc("[ti:歌名]\n[00:01]正文\n[00:09]");
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe("正文");
  });

  it("合并同刻翻译", () => {
    const out = parseLrc("[00:01.00]こんにちは", "[00:01.00]你好");
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe("こんにちは");
    expect(out[0].translation).toBe("你好");
  });

  it("翻译时间不匹配时不合并（不误挂）", () => {
    const out = parseLrc("[00:01.00]こんにちは", "[00:02.00]你好");
    expect(out[0].translation).toBeUndefined();
  });

  it("超过一分钟的分钟数正常换算", () => {
    const out = parseLrc("[02:05.00]长歌");
    expect(out[0].time).toBe(125);
  });
});
