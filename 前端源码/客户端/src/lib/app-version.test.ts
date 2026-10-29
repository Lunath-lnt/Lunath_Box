import { describe, it, expect } from "vitest";
import pkg from "../../package.json";
import { APP_VERSION, APP_VERSION_TAG } from "./app-version";

describe("app-version", () => {
  it("APP_VERSION 直接取自 package.json 的 version", () => {
    expect(APP_VERSION).toBe(pkg.version);
    expect(APP_VERSION).toBe("12.6.5");
  });

  it("APP_VERSION_TAG 是 v + APP_VERSION，且前缀只有一个 v", () => {
    expect(APP_VERSION_TAG).toBe(`v${APP_VERSION}`);
    expect(APP_VERSION_TAG).toBe("v12.6.5");
    expect(APP_VERSION.startsWith("v")).toBe(false);
    expect(APP_VERSION_TAG.startsWith("vv")).toBe(false);
  });

  it("版本号形如 x.y.z", () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});