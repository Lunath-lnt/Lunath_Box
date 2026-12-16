import { describe, expect, it } from "vitest";
import {
  getStandaloneWindowKind,
  standaloneNeedsThemeColor,
  standaloneNeedsThemeMode,
} from "./standalone-routes";

describe("standalone window routes", () => {
  it("识别独立窗口并归一尾斜杠与 demo basename", () => {
    expect(getStandaloneWindowKind("/tray-menu")).toBe("tray-menu");
    expect(getStandaloneWindowKind("/desktop-lyrics/")).toBe("desktop-lyrics");
    expect(getStandaloneWindowKind("/demo/vertical-overlay")).toBe("vertical-overlay");
    expect(getStandaloneWindowKind("/")).toBeNull();
    expect(getStandaloneWindowKind("/music-window")).toBeNull();
  });

  it("只给真正消费主题色的独立窗口挂 ThemeColorProvider", () => {
    expect(standaloneNeedsThemeColor("desktop-lyrics")).toBe(true);
    expect(standaloneNeedsThemeColor("dl-popup")).toBe(true);
    expect(standaloneNeedsThemeColor("tray-menu")).toBe(false);
    expect(standaloneNeedsThemeMode("tray-menu")).toBe(true);
    expect(standaloneNeedsThemeMode("desktop-lyrics")).toBe(false);
  });
});
