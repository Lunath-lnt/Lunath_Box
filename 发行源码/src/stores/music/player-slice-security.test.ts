import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "src/stores/music/player.slice.ts"), "utf8");

describe("音乐登录事件日志隐私边界", () => {
  it("不把包含用户标识的登录事件 payload 写入控制台", () => {
    expect(source).not.toMatch(/login success["'`],?\s*event\.payload/);
    expect(source).not.toMatch(/login failed:["'`],?\s*event\.payload/);
  });
});
