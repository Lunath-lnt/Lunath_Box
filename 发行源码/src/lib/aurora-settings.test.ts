import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  DEFAULT_AURORA_SECTIONS,
  normalizeDensity,
  parseAuroraSections,
  readAuroraDensity,
  readAuroraSections,
  writeAuroraDensity,
  writeAuroraSections,
} from "@/lib/aurora-settings";

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => map.set(k, String(v)),
    removeItem: (k: string) => map.delete(k),
    clear: () => map.clear(),
  };
}

beforeEach(() => {
  (globalThis as { localStorage: unknown }).localStorage = makeStorage();
});

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("Aurora 布局密度归一化", () => {
  it("仅 compact 被识别为紧凑，其余值回退舒适", () => {
    expect(normalizeDensity("compact")).toBe("compact");
    expect(normalizeDensity("comfortable")).toBe("comfortable");
    expect(normalizeDensity("other")).toBe("comfortable");
    expect(normalizeDensity(null)).toBe("comfortable");
  });
});

describe("Aurora 分区解析", () => {
  it("空输入返回全显默认值", () => {
    expect(parseAuroraSections(null)).toEqual(DEFAULT_AURORA_SECTIONS);
    expect(parseAuroraSections(undefined)).toEqual(DEFAULT_AURORA_SECTIONS);
  });

  it("缺字段与类型异常时回退默认，布尔值原样保留", () => {
    expect(parseAuroraSections({ hero: false, metrics: "yes", health: 0 })).toEqual({
      hero: false,
      metrics: true,
      health: true,
      quickActions: true,
    });
  });

  it("部分更新只覆盖给定分区，其余保持", () => {
    const next = writeAuroraSections({ hero: false, quickActions: false });
    expect(next).toEqual({ hero: false, metrics: true, health: true, quickActions: false });
    expect(readAuroraSections()).toEqual(next);
  });
});

describe("Aurora 设置持久化", () => {
  it("空存储时读回默认密度与全显分区", () => {
    expect(readAuroraDensity()).toBe("comfortable");
    expect(readAuroraSections()).toEqual(DEFAULT_AURORA_SECTIONS);
  });

  it("写入密度后可读回，非法值归一化为舒适", () => {
    expect(writeAuroraDensity("compact")).toBe("compact");
    expect(readAuroraDensity()).toBe("compact");
    writeAuroraDensity("bogus");
    expect(readAuroraDensity()).toBe("comfortable");
  });
});
