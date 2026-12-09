import { describe, it, expect } from "vitest";
import { shouldStrip, classify } from "./link-shield";

describe("link-shield（演示站链接隐藏化，站规：悬停不露地址）", () => {
  describe("shouldStrip", () => {
    it("空锚与伪协议不处理", () => {
      expect(shouldStrip("")).toBe(false);
      expect(shouldStrip("#")).toBe(false);
      expect(shouldStrip("javascript:void(0)")).toBe(false);
      expect(shouldStrip("mailto:a@b.c")).toBe(false);
      expect(shouldStrip("tel:123")).toBe(false);
    });
    it("普通链接都要隐藏", () => {
      expect(shouldStrip("/demo/settings")).toBe(true);
      expect(shouldStrip("https://box.lunath.cn/feedback")).toBe(true);
      expect(shouldStrip("#web")).toBe(true);
    });
  });

  describe("classify", () => {
    const demo = { origin: "https://box.lunath.cn", pathname: "/demo/", hasTarget: false, base: "/demo" };

    it("路由链接走 SPA", () => {
      expect(classify("/demo/settings", demo)).toBe("spa");
      expect(classify("/demo", demo)).toBe("spa");
      expect(classify("settings", { ...demo, pathname: "/demo/home" })).toBe("spa");
    });
    it("同源非路由（/feedback 等）整页跳转", () => {
      expect(classify("/feedback", demo)).toBe("location");
      expect(classify("https://box.lunath.cn/docs.html", demo)).toBe("location");
    });
    it("站外域名与带 target 的链接新标签打开", () => {
      expect(classify("https://gitcode.com/Lunath/Lunath_Box", demo)).toBe("external");
      // 同域名但不同端口 = 不同 origin，仍算站外（1314 是服务器的备用公开端口）
      expect(classify("https://box.lunath.cn:1314/feedback", demo)).toBe("external");
      expect(classify("/demo/settings", { ...demo, hasTarget: true })).toBe("external");
    });
  });
});
