import { describe, expect, it } from "vitest";
import {
  OVERLAY_ITEM_CATEGORIES,
  createDefaultOverlayDisplayItems,
  normalizeOverlayDisplayItems,
  normalizeOverlayOpacity,
} from "./overlay-items";

describe("悬浮框显示项分类", () => {
  it("默认项包含主板温度且每项都有合法分类", () => {
    const items = createDefaultOverlayDisplayItems();
    const allowed = new Set(OVERLAY_ITEM_CATEGORIES);

    expect(items.some((item) => item.id === "motherboard_temp")).toBe(true);
    expect(items.every((item) => allowed.has(item.category))).toBe(true);
    expect(items.filter((item) => item.category === "cpu")).toHaveLength(6);
    expect(items.filter((item) => item.category === "gpu")).toHaveLength(10);
  });

  it("为旧设置补齐分类与新增项，同时保留顺序和启用状态", () => {
    const normalized = normalizeOverlayDisplayItems([
      { id: "game_ping", label: "旧标签", enabled: false },
      { id: "cpu_usage", label: "CPU占用", enabled: false },
      { id: "removed_item", label: "废弃项", enabled: true },
    ]);

    expect(normalized.changed).toBe(true);
    expect(normalized.items.slice(0, 2)).toMatchObject([
      { id: "game_ping", category: "networkGame", enabled: false },
      { id: "cpu_usage", category: "cpu", enabled: false },
    ]);
    expect(normalized.items.some((item) => item.id === "removed_item")).toBe(false);
    expect(normalized.items.some((item) => item.id === "motherboard_temp")).toBe(true);
  });

  it("完整的新设置不产生迁移标记", () => {
    const defaults = createDefaultOverlayDisplayItems();
    const normalized = normalizeOverlayDisplayItems(defaults);

    expect(normalized.changed).toBe(false);
    expect(normalized.items).toEqual(defaults);
  });
});

describe("悬浮框透明度兼容", () => {
  it("当前 0..255 刻度保持原值并钳制越界", () => {
    expect(normalizeOverlayOpacity(200)).toBe(200);
    expect(normalizeOverlayOpacity(255)).toBe(255);
    expect(normalizeOverlayOpacity(-5)).toBe(0);
    expect(normalizeOverlayOpacity(999)).toBe(255);
  });

  it("历史 0..1 小数换算成 0..255，避免背景 alpha 趋近于零", () => {
    expect(normalizeOverlayOpacity(0.85)).toBe(217);
    expect(normalizeOverlayOpacity(1)).toBe(255);
    expect(normalizeOverlayOpacity(0)).toBe(0);
  });

  it("非法值回落默认透明度", () => {
    expect(normalizeOverlayOpacity(undefined)).toBe(200);
    expect(normalizeOverlayOpacity(Number.NaN)).toBe(200);
    expect(normalizeOverlayOpacity("0.85")).toBe(200);
  });
});
