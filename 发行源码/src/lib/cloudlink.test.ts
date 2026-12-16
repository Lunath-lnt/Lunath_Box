import { describe, expect, it } from "vitest";
import { CloudlinkError, detectProvider, formatSize, parseShareText } from "./cloudlink";

describe("parseShareText 提取链接与提取码", () => {
  it("识别 URL 里的 ?pwd= 并去掉尾部中文标点", () => {
    const r = parseShareText("分享文件 https://wws.lanzoui.com/tp/iDUSepvqibg?pwd=8k2m ，拿去");
    expect(r.url).toBe("https://wws.lanzoui.com/tp/iDUSepvqibg?pwd=8k2m");
    expect(r.pwd).toBe("8k2m");
  });

  it("识别「提取码: xxxx」写法", () => {
    const r = parseShareText("https://wws.lanzoui.com/iDUSepvqibg 提取码：ab12");
    expect(r.url).toBe("https://wws.lanzoui.com/iDUSepvqibg");
    expect(r.pwd).toBe("ab12");
  });

  it("识别「密码 xxxx」写法（无冒号）", () => {
    const r = parseShareText("https://www.ilanzou.com/s/03hHnel 密码 9z8y");
    expect(r.url).toBe("https://www.ilanzou.com/s/03hHnel");
    expect(r.pwd).toBe("9z8y");
  });

  it("纯文本没有链接时 url 为空", () => {
    const r = parseShareText("这里没有链接，只有一句话");
    expect(r.url).toBe("");
    expect(r.pwd).toBe("");
  });

  it("空输入不抛异常", () => {
    expect(parseShareText("")).toEqual({ url: "", pwd: "" });
  });
});

describe("detectProvider 判定通道", () => {
  it("老站 lanzou* 域名 → lanzou", () => {
    expect(detectProvider("https://wws.lanzoui.com/tp/iDUSepvqibg")).toBe("lanzou");
    expect(detectProvider("https://wws.lanzoux.com/iDUSepvqibg")).toBe("lanzou");
  });

  it("备用域名 lanzn.com / lanzov.com → lanzou", () => {
    expect(detectProvider("https://www.lanzn.com/iDUSepvqibg")).toBe("lanzou");
    expect(detectProvider("https://www.lanzov.com/iDUSepvqibg")).toBe("lanzou");
  });

  it("优享 ilanzou.com/s/ → youxiang", () => {
    expect(detectProvider("https://www.ilanzou.com/s/03hHnel")).toBe("youxiang");
  });

  it("无关域名返回 null", () => {
    expect(detectProvider("https://example.com/s/abc")).toBe(null);
  });

  it("非 URL 字符串返回 null，不抛异常", () => {
    expect(detectProvider("not a url")).toBe(null);
    expect(detectProvider("")).toBe(null);
  });
});

describe("formatSize", () => {
  it("按量级换算", () => {
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(2048)).toBe("2.0 KB");
    expect(formatSize(190842880)).toBe("182.0 MB");
    expect(formatSize(3 * 1024 * 1024 * 1024)).toBe("3.00 GB");
  });

  it("非法输入返回占位符", () => {
    expect(formatSize(0)).toBe("—");
    expect(formatSize(-1)).toBe("—");
  });
});

describe("CloudlinkError", () => {
  it("保留错误码与原始 code", () => {
    const err = new CloudlinkError("QUOTA_EXCEEDED", "已达上限", "QUOTA_EXCEEDED", { used: 30, limit: 30 });
    expect(err.code).toBe("QUOTA_EXCEEDED");
    expect(err.rawCode).toBe("QUOTA_EXCEEDED");
    expect(err.quota).toEqual({ used: 30, limit: 30 });
    expect(err instanceof Error).toBe(true);
  });

  it("可携带完整 requestId，缺省时为 undefined", () => {
    const withId = new CloudlinkError("NETWORK", "失败", "NETWORK", undefined, "req-abc123456789");
    expect(withId.requestId).toBe("req-abc123456789");
    const withoutId = new CloudlinkError("UNKNOWN", "失败");
    expect(withoutId.requestId).toBeUndefined();
  });
});
