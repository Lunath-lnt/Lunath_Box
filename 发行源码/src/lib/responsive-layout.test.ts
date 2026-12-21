import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");

describe("窄窗口与长文案兜底样式", () => {
  it("在桌面最小窗口附近启用紧凑布局", () => {
    expect(css).toContain("@media (max-width: 1120px)");
    expect(css).toContain("html:has(.lunath-console-nav) #app-main-scroll");
    expect(css).toContain("padding-left: calc(13rem + 1rem) !important");
  });

  it("更窄视口压缩玻璃、控制台和素纸导航占宽", () => {
    expect(css).toContain("@media (max-width: 900px)");
    expect(css).toContain(".lunath-glass-nav {\n    width: 4.5rem !important;");
    expect(css).toContain(".lunath-console-nav {\n    width: 10.5rem !important;");
    expect(css).toContain(".lunath-paper-nav {\n    width: 8.5rem !important;");
  });

  it("底部坞可横向滚动且卡片、标题、按钮不会撑破容器", () => {
    expect(css).toContain(".lunath-dock {\n    max-width: calc(100vw - 1rem);");
    expect(css).toContain("overflow-x: auto;");
    expect(css).toContain("overflow-wrap: anywhere;");
    expect(css).toContain("white-space: normal;");
    expect(css).toContain("min-width: 0;");
  });

  it("v14 表单错误态、浮层边界与滚动惯性统一收口", () => {
    expect(css).toContain('.chakra-input[aria-invalid="true"]');
    expect(css).toContain("max-width: min(22rem, calc(100vw - 1.5rem));");
    expect(css).toContain("overscroll-behavior: contain;");
    expect(css).toContain("scrollbar-gutter: stable;");
  });
});
