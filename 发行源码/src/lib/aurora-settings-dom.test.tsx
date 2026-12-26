import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";

function getPath(obj: Record<string, unknown>, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((acc, seg) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[seg] : undefined), obj);
}

const LOCALES = ["zh", "zh-TW", "en", "ja", "de", "fr"] as const;

beforeEach(() => {
  const storeMap = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storeMap.get(k) ?? null,
    setItem: (k: string, v: string) => void storeMap.set(k, String(v)),
    removeItem: (k: string) => void storeMap.delete(k),
  });
  vi.stubGlobal("document", { documentElement: { dataset: {} as Record<string, string> } });
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("9 套界面风格多语言键完整性与一致性", () => {
  it("全部 9 套 UI_STYLES 均带 nameKey/descKey，且 6 语言均存在非空翻译（非中文语言不含中文）", async () => {
    const { UI_STYLES } = await import("@/contexts/ui-style-context");
    expect(UI_STYLES).toHaveLength(9);
    for (const meta of UI_STYLES) {
      expect(meta.nameKey).toBeTruthy();
      expect(meta.descKey).toBeTruthy();
      for (const loc of LOCALES) {
        const json = JSON.parse(readFileSync(path.join(process.cwd(), "src", "locales", `${loc}.json`), "utf8"));
        const name = getPath(json, meta.nameKey!);
        const desc = getPath(json, meta.descKey!);
        expect(typeof name).toBe("string");
        expect(typeof desc).toBe("string");
        expect(String(name).length).toBeGreaterThan(0);
        if (loc === "en" || loc === "de" || loc === "fr") {
          expect(String(name)).not.toMatch(/[一-龥]/);
          expect(String(desc)).not.toMatch(/[一-龥]/);
        } else if (loc === "ja") {
          const zhJson = JSON.parse(readFileSync(path.join(process.cwd(), "src", "locales", "zh.json"), "utf8"));
          expect(String(name)).not.toBe(String(getPath(zhJson, meta.nameKey!)));
          expect(String(desc)).not.toBe(String(getPath(zhJson, meta.descKey!)));
        }
      }
    }
    // 7 套原先硬编码中文的风格中文名仍沿用原中文值
    const zh = JSON.parse(readFileSync(path.join(process.cwd(), "src", "locales", "zh.json"), "utf8"));
    expect(getPath(zh, "uiStyle.classic.name")).toBe("经典侧栏");
    expect(getPath(zh, "uiStyle.prism.name")).toBe("棱镜晶体");
  });

  it("AppearanceSection 统一通过 t(meta.nameKey) / t(meta.descKey) 渲染卡片名与描述", () => {
    const src = readFileSync(path.join(process.cwd(), "src", "pages", "settings", "AppearanceSection.tsx"), "utf8");
    expect(src).toContain("t(meta.nameKey)");
    expect(src).toContain("t(meta.descKey)");
  });
});

describe("Aurora 密度与分区显隐 DOM 渲染响应（非只存 localStorage）", () => {
  const storeMap = new Map<string, string>();
  beforeEach(() => {
    storeMap.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storeMap.set(k, String(v)),
      removeItem: (k: string) => void storeMap.delete(k),
    });
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("渲染标记随 writeAuroraSections / writeAuroraDensity 改变（与 aurora-home 共用 useAuroraPreferences）", async () => {
    const mod = await import("./aurora-settings");
    function Harness() {
      const { density, sections } = mod.useAuroraPreferences();
      return (
        <div data-aurora-density={density}>
          {sections.hero && <section data-testid="hero">Hero</section>}
          {sections.metrics && <section data-testid="metrics">Metrics</section>}
          {sections.health && <section data-testid="health">Health</section>}
        </div>
      );
    }
    const html1 = renderToStaticMarkup(<Harness />);
    expect(html1).toContain('data-aurora-density="comfortable"');
    expect(html1).toContain('data-testid="health"');

    mod.writeAuroraDensity("compact");
    mod.writeAuroraSections({ ...mod.readAuroraSections(), health: false, hero: false });
    const html2 = renderToStaticMarkup(<Harness />);
    expect(html2).toContain('data-aurora-density="compact"');
    expect(html2).not.toContain('data-testid="health"');
    expect(html2).not.toContain('data-testid="hero"');
    expect(html2).toContain('data-testid="metrics"');
    expect(window.dispatchEvent).toHaveBeenCalled();

    // 确认真实首页 aurora-home.tsx 确实调用了该 hook 并在根容器写 data-aurora-density
    const homeSrc = readFileSync(path.join(process.cwd(), "src", "components", "home", "aurora-home.tsx"), "utf8");
    expect(homeSrc).toContain("useAuroraPreferences()");
    expect(homeSrc).toContain("data-aurora-density={density}");
    expect(homeSrc).toContain("sections.hero &&");
    expect(homeSrc).toContain("sections.health &&");
  });
});
