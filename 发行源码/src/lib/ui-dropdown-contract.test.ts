import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) sourceFiles(path, out);
    else if (/\.(tsx|ts)$/.test(entry) && !/\.test\./.test(entry)) out.push(path);
  }
  return out;
}

describe("下拉菜单统一使用内置 UI", () => {
  it("客户端源码不再使用浏览器原生 select/option 或 Chakra 原生 Select", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(resolve(process.cwd(), "src"))) {
      const source = readFileSync(file, "utf8");
      if (/<select\b|<option\b|<NativeSelect\b|<Select\b/.test(source)) {
        offenders.push(file.replace(process.cwd(), "").replace(/\\/g, "/"));
      }
    }
    expect(offenders).toEqual([]);
  });
});
