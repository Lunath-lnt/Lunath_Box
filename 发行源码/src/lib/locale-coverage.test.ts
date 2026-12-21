import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const LOCALES = ["zh", "en", "zh-TW", "ja", "de", "fr"] as const;
const SRC_ROOT = resolve(process.cwd(), "src");

function flattenKeys(value: unknown, prefix = "", out = new Set<string>()): Set<string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === "object" && !Array.isArray(child)) flattenKeys(child, path, out);
    else out.add(path);
  }
  return out;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\./.test(entry)) out.push(path);
  }
  return out;
}

function usedLiteralKeys(): string[] {
  const keys = new Set<string>();
  for (const file of sourceFiles(SRC_ROOT)) {
    if (file.endsWith("SystemOptimizerV2Page.tsx")) continue; // 独立 v2 命名空间，由 v2 语言包覆盖。
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/(?<![A-Za-z0-9_])t\(\s*["']([^"']+)["']/g)) {
      // 动态前缀（如 t(`contextMenu.kind.${kind}`)）由对应子键集合覆盖，不按字面量统计。
      if (!match[1].endsWith(".")) keys.add(match[1]);
    }
  }
  return [...keys].sort();
}

describe("多语言键覆盖率", () => {
  const used = usedLiteralKeys();

  it("六套语言包对运行时代码字面量键的覆盖率均达到 95%", () => {
    for (const locale of LOCALES) {
      const bundle = JSON.parse(
        readFileSync(resolve(process.cwd(), `src/locales/${locale}.json`), "utf8"),
      ) as unknown;
      const present = flattenKeys(bundle);
      const covered = used.filter((key) => present.has(key));
      const ratio = covered.length / Math.max(1, used.length);
      expect(ratio, `${locale}: ${covered.length}/${used.length}`).toBeGreaterThanOrEqual(0.95);
    }
  });

  it("本轮新增的服务端状态、刷新频率与 Aurora 文案在六套语言包中齐全", () => {
    const required = [
      "common.seconds",
      "auroraHome.refreshNow",
      "auroraHome.refreshInterval",
      "auroraHome.autoRefreshDynamic",
      "auroraHome.moreContent",
      "settings.appearanceSettings.auroraCockpit",
      "settings.appearanceSettings.auroraRefreshLabel",
      "settings.appearanceSettings.auroraGlassFixed",
      "cloudDrive.serverOnline",
      "cloudDrive.serverAggregate",
      "cloudDrive.serverPermanentReady",
      "cloudDrive.serverPermanentUnavailableHint",
      "cloudDrive.pasteUnsupported",
    ];
    for (const locale of LOCALES) {
      const bundle = JSON.parse(
        readFileSync(resolve(process.cwd(), `src/locales/${locale}.json`), "utf8"),
      ) as unknown;
      const keys = flattenKeys(bundle);
      for (const key of required) expect(keys.has(key), `${locale}.${key}`).toBe(true);
    }
  });
});
