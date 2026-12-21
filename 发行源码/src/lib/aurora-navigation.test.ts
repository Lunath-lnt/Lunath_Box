import { describe, expect, it } from "vitest";
import { findCurrentAuroraNavItem } from "./aurora-navigation";

const items = [
  { path: "/" },
  { path: "/optimize" },
  { path: "/optimize/rollback" },
  { path: "/monitor-center" },
];

describe("Aurora 指挥轨导航匹配", () => {
  it("精确路径命中自身", () => {
    expect(findCurrentAuroraNavItem(items, "/monitor-center")?.path).toBe("/monitor-center");
  });

  it("子页面优先命中最长前缀，避免面包屑错误显示首页", () => {
    expect(findCurrentAuroraNavItem(items, "/optimize/rollback/history")?.path).toBe(
      "/optimize/rollback",
    );
    expect(findCurrentAuroraNavItem(items, "/optimize/storage-clean")?.path).toBe("/optimize");
  });

  it("忽略末尾斜杠且不把相似前缀误判为子路径", () => {
    expect(findCurrentAuroraNavItem(items, "/monitor-center/")?.path).toBe("/monitor-center");
    expect(findCurrentAuroraNavItem(items, "/monitor-center-extra")).toBeUndefined();
    expect(findCurrentAuroraNavItem(items, "/")).toEqual({ path: "/" });
  });
});
