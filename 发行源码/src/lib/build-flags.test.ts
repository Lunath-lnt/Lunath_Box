import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * IS_STORE_BUILD 在模块加载时读取 import.meta.env.VITE_STORE_BUILD，
 * 因此每个用例都要：改环境变量 → resetModules → 重新 import。
 */
async function loadFlag(value: string | undefined) {
  vi.resetModules();
  if (value === undefined) {
    vi.stubEnv("VITE_STORE_BUILD", "");
    // 复原成“未定义”而不是空串
    delete (import.meta.env as Record<string, unknown>).VITE_STORE_BUILD;
  } else {
    vi.stubEnv("VITE_STORE_BUILD", value);
  }
  const mod = await import("./build-flags");
  return mod.IS_STORE_BUILD;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("IS_STORE_BUILD", () => {
  it("环境变量未定义时为 false（官网安装版）", async () => {
    expect(await loadFlag(undefined)).toBe(false);
  });

  it("严格等于字符串 'true' 时才为 true", async () => {
    expect(await loadFlag("true")).toBe(true);
  });

  it("'false' 与空串都为 false", async () => {
    expect(await loadFlag("false")).toBe(false);
    expect(await loadFlag("")).toBe(false);
  });

  it("大小写不匹配（'TRUE'）仍为 false", async () => {
    expect(await loadFlag("TRUE")).toBe(false);
  });

  it("'1' 之类的真值字符串不算商店版", async () => {
    expect(await loadFlag("1")).toBe(false);
  });
});