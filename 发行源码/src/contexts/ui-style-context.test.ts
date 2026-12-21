import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = new Map<string, string>();
const dataset: Record<string, string> = {};

beforeEach(() => {
  vi.resetModules();
  storage.clear();
  for (const key of Object.keys(dataset)) delete dataset[key];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  vi.stubGlobal("document", { documentElement: { dataset } });
  vi.doMock("@/lib/store", () => ({
    store: { get: vi.fn(), set: vi.fn(), save: vi.fn() },
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("@/lib/store");
});

describe("Aurora 默认界面风格", () => {
  it("全新用户默认进入极光指挥舱，并在首帧前写入根属性", async () => {
    const mod = await import("./ui-style-context");
    expect(mod.DEFAULT_UI_STYLE).toBe("aurora");
    expect(mod.UI_STYLES[0]?.id).toBe("aurora");
    expect(dataset.uiStyle).toBe("aurora");
    expect(storage.get("lunathbox_ui_style_migrated_glass")).toBe("1");
  });

  it("老用户明确选过的其它风格不会被默认值覆盖", async () => {
    storage.set("lunathbox_ui_style", "prism");
    const mod = await import("./ui-style-context");
    expect(mod.DEFAULT_UI_STYLE).toBe("aurora");
    expect(dataset.uiStyle).toBe("prism");
  });

  it("迁移已经执行过后，用户选择经典侧栏会被尊重", async () => {
    storage.set("lunathbox_ui_style_migrated_glass", "1");
    storage.set("lunathbox_ui_style", "classic");
    await import("./ui-style-context");
    expect(dataset.uiStyle).toBe("classic");
  });
});
