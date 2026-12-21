import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("UI 回归契约", () => {
  it("深色设置卡片正文不再复用壁纸自适应黑字", () => {
    const files = [
      "../pages/settings/AppearanceSection.tsx",
      "../pages/settings/GeneralSection.tsx",
      "../pages/settings/HotkeysSection.tsx",
      "../pages/settings/NetworkSection.tsx",
      "../pages/settings/SponsorSection.tsx",
      "../pages/settings/ExtensionSection.tsx",
      "../pages/settings/AboutSection.tsx",
    ];
    for (const file of files) {
      const source = readSource(file);
      expect(source, file).not.toMatch(/const labelColor\s*=\s*adaptive(?:Title|Text)\.text/);
      expect(source, file).not.toMatch(/const subLabelColor\s*=\s*adaptiveTitle\.text/);
      expect(source, file).toContain('useColorModeValue("gray.800", "white")');
    }
  });

  it("竖排悬浮窗统一经过透明度兼容归一化", () => {
    const source = readSource("../pages/VerticalOverlayPage.tsx");
    expect(source).toContain("normalizeOverlayOpacity(raw.opacity");
    expect(source).not.toContain("? raw.opacity");
  });

  it("主路由懒加载有可见兜底，不再直接渲染空白", () => {
    const source = readSource("../App.tsx");
    expect(source).toContain("function RouteLoadingFallback()");
    expect(source).toContain("fallback={<RouteLoadingFallback />}");
    expect(source).not.toMatch(/fallback=\{null\}\s*<Routes/);
  });
});
