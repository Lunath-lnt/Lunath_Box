import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  readHideMusicIslandWhilePlaying,
  writeHideMusicIslandWhilePlaying,
} from "@/lib/island-settings";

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

describe("音乐灵动岛隐藏开关持久化", () => {
  it("空存储默认关闭", () => {
    expect(readHideMusicIslandWhilePlaying()).toBe(false);
  });

  it("写入 true 后可读回，false 覆盖为关闭", () => {
    writeHideMusicIslandWhilePlaying(true);
    expect(readHideMusicIslandWhilePlaying()).toBe(true);
    writeHideMusicIslandWhilePlaying(false);
    expect(readHideMusicIslandWhilePlaying()).toBe(false);
  });

  it("非 true 字符串按关闭处理", () => {
    (globalThis as { localStorage: { setItem: (k: string, v: string) => void } }).localStorage.setItem("lunathbox_hide_music_island_while_playing", "yes");
    expect(readHideMusicIslandWhilePlaying()).toBe(false);
  });
});
