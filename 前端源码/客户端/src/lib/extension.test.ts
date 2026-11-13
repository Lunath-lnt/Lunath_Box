import { describe, it, expect } from "vitest";
import { isNewerVersion, formatBytes } from "./extension";

describe("扩展版本比较", () => {
  it("云端版本比本地新时返回 true", () => {
    expect(isNewerVersion("1.0.0", "1.1.0")).toBe(true);
    expect(isNewerVersion("1.1.0", "1.2.0")).toBe(true);
    expect(isNewerVersion("1.9.9", "2.0.0")).toBe(true);
  });

  it("版本相同时不算更新", () => {
    expect(isNewerVersion("1.1.0", "1.1.0")).toBe(false);
    expect(isNewerVersion("1.1.0", "v1.1.0")).toBe(false);
  });

  it("云端版本更旧时返回 false", () => {
    expect(isNewerVersion("1.2.0", "1.1.0")).toBe(false);
    expect(isNewerVersion("2.0.0", "1.9.9")).toBe(false);
  });

  it("本地没装扩展（0.0.0）时任何云端版本都算新", () => {
    expect(isNewerVersion("0.0.0", "1.1.0")).toBe(true);
  });

  it("云端版本为空或全 0 时不提示更新", () => {
    expect(isNewerVersion("1.1.0", "")).toBe(false);
    expect(isNewerVersion("1.1.0", "0.0.0")).toBe(false);
    expect(isNewerVersion("1.1.0", "unknown")).toBe(false);
  });

  it("带预发布后缀的版本号也能正确比较", () => {
    expect(isNewerVersion("1.1.0-beta", "1.1.0")).toBe(false);
    expect(isNewerVersion("1.1.0", "1.1.1-beta")).toBe(true);
  });
});

describe("扩展包大小格式化", () => {
  it("空值返回空串", () => {
    expect(formatBytes(0)).toBe("");
    expect(formatBytes(-1)).toBe("");
  });

  it("按 B / KB / MB 分档", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(9822)).toBe("9.6 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
