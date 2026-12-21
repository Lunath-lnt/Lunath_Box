import { describe, expect, it } from "vitest";
import { UI_Z } from "./ui-layers";

describe("全局浮层层级", () => {
  it("灵动岛必须高于弹窗、遮罩、阴影、模糊层与工具提示", () => {
    expect(UI_Z.dynamicIsland).toBeGreaterThan(100_000);
    expect(UI_Z.dynamicIsland).toBeLessThanOrEqual(2_147_483_647);
    expect(UI_Z.dynamicIsland).toBeGreaterThan(UI_Z.searchPopover);
    expect(UI_Z.dynamicIsland).toBeGreaterThan(UI_Z.titleBar);
  });
});
