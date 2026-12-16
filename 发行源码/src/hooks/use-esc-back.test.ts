import { describe, expect, it } from "vitest";
import { PAGE_PARENT } from "./use-esc-back";

describe("Esc 返回映射", () => {
  it("内置工具页都有入口返回目标", () => {
    for (const path of [
      "/ocr",
      "/keyboard-test",
      "/eye-rest",
      "/vac-repair",
      "/app-manager",
      "/time-sync",
      "/ai-image",
      "/dns-probe",
      "/checkup",
      "/custom-optimize",
      "/builtin-tools/cloud-drive",
    ]) {
      expect(PAGE_PARENT[path], path).toBe("/builtin-tools");
    }
  });

  it("优化子页返回优化入口，驱动下载页保持两级返回", () => {
    expect(PAGE_PARENT["/optimize/game-env"]).toBe("/optimize");
    expect(PAGE_PARENT["/optimize/system-optimizer-v2"]).toBe("/optimize");
    expect(PAGE_PARENT["/nvidia-driver-download"]).toBe("/nvidia-driver");
  });
});
