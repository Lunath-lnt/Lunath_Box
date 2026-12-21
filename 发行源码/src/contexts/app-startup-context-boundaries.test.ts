import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string): string[] {
  const result: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...sourceFiles(full));
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      result.push(full);
    }
  }
  return result;
}

describe("启动上下文订阅边界", () => {
  const root = path.resolve(process.cwd(), "src");

  it("业务组件不再订阅聚合启动上下文，避免后台 23 项初始化逐条重渲染整棵主界面", () => {
    const aggregateUsers: string[] = [];
    for (const file of sourceFiles(root)) {
      if (file.endsWith(path.join("contexts", "app-startup-context.tsx"))) continue;
      if (/\buseAppStartup\s*\(/.test(fs.readFileSync(file, "utf8"))) {
        aggregateUsers.push(path.relative(root, file));
      }
    }
    expect(aggregateUsers).toEqual([]);
  });

  it("启动提供器使用三组细分值并分别 memo 化", () => {
    const source = fs.readFileSync(
      path.join(root, "contexts", "app-startup-context.tsx"),
      "utf8",
    );
    expect(source).toContain("AppStartupCoreContext.Provider");
    expect(source).toContain("AppStartupOverlayContext.Provider");
    expect(source).toContain("AppStartupHotkeysContext.Provider");
    expect(source).toContain("useMemo<AppStartupCoreValue>");
    expect(source).toContain("useMemo<AppStartupOverlayValue>");
    expect(source).toContain("useMemo<AppStartupHotkeysValue>");
  });
});
