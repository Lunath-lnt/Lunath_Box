import { describe, expect, it } from "vitest";
import { resolveNavGlyphColor } from "./nav-glyph-color";

describe("导航图标主题色解析", () => {
  it("非激活线性图标使用当前主题强调色", () => {
    expect(resolveNavGlyphColor(true, false, "#12a594", "#ffffff")).toBe("#12a594");
  });

  it("主题色实心胶囊内改用高对比前景色", () => {
    expect(resolveNavGlyphColor(true, true, "#12a594", "#07110f")).toBe("#07110f");
  });

  it("无实心背景的激活项仍使用主题色", () => {
    expect(resolveNavGlyphColor(true, true, "#12a594")).toBe("#12a594");
  });

  it("品牌位图或缺少强调色时不覆盖自身颜色", () => {
    expect(resolveNavGlyphColor(false, true, "#12a594", "#ffffff")).toBeUndefined();
    expect(resolveNavGlyphColor(true, false, undefined, "#ffffff")).toBeUndefined();
  });
});
