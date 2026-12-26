import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const LOCALES = ["zh", "en", "zh-TW", "ja", "de", "fr"] as const;
type Locale = (typeof LOCALES)[number];

function flatten(value: unknown, prefix = "", out = new Set<string>()): Set<string> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === "object" && !Array.isArray(child)) flatten(child, path, out);
    else out.add(path);
  }
  return out;
}

function loadBundle(dir: string, locale: Locale): Record<string, unknown> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `src/locales/${dir}/${locale}.json`), "utf8"),
  ) as Record<string, unknown>;
}

/** 本轮在非中文语言包里补齐的键（与 fill-locales 脚本一致），用于抽查非中文译文不含中文占位。 */
const FILLED_KEYS: Record<Locale, string[]> = {
  zh: [],
  en: [
    "optimization.startupManager.deleteSuccess",
    "optimization.startupManager.deleteError",
    "optimization.startupManager.delete",
    "optimization.aceOptimize.deltaBoost.button",
    "optimization.aceOptimize.deltaBoost.optimizing",
    "optimization.aceOptimize.aceLimit.button",
    "optimization.aceOptimize.aceLimit.limiting",
    "home.gameWinKey.title",
    "home.gameWinKey.subtitle",
  ],
  "zh-TW": [],
  ja: [
    "optimization.peripheralOptimize.pageDesc",
    "optimization.peripheralOptimize.keyboardDesc",
    "optimization.peripheralOptimize.mouseValue38",
    "optimization.peripheralOptimize.revertSuccess",
    "optimization.aceOptimize.deltaBoost.button",
    "optimization.aceOptimize.aceLimit.button",
  ],
  de: [
    "tools.status.cancelDownload",
    "tools.status.cancelDownloadFailed",
    "optimization.aceOptimize.deltaBoost.button",
    "optimization.aceOptimize.deltaBoost.optimizing",
    "optimization.aceOptimize.aceLimit.button",
    "optimization.aceOptimize.aceLimit.limiting",
  ],
  fr: [
    "tools.status.cancelDownload",
    "tools.status.cancelDownloadFailed",
    "optimization.aceOptimize.deltaBoost.button",
    "optimization.aceOptimize.deltaBoost.optimizing",
    "optimization.aceOptimize.aceLimit.button",
    "optimization.aceOptimize.aceLimit.limiting",
  ],
};

const CJK_IDEOGRAPH = /[一-鿿㐀-䶿]/;

function expectParity(dir: string) {
  const bundles = Object.fromEntries(
    LOCALES.map((l) => [l, loadBundle(dir, l)]),
  ) as Record<Locale, Record<string, unknown>>;
  const keySets = Object.fromEntries(
    LOCALES.map((l) => [l, flatten(bundles[l])]),
  ) as Record<Locale, Set<string>>;

  it("六套语言包扁平化键集合完全一致（双向差集为空）", () => {
    const union = new Set<string>();
    for (const l of LOCALES) for (const k of keySets[l]) union.add(k);
    for (const l of LOCALES) {
      const missing = [...union].filter((k) => !keySets[l].has(k));
      const extra = [...keySets[l]].filter((k) => !union.has(k));
      expect(missing, `${l} 缺失键: ${missing.join(", ")}`).toEqual([]);
      expect(extra, `${l} 多余键: ${extra.join(", ")}`).toEqual([]);
    }
  });

  it("键值类型与 zh 基准保持一致（字符串/数字/布尔/数组不串类型）", () => {
    const zh = bundles.zh;
    const zhFlat = flatten(zh);
    for (const l of LOCALES) {
      if (l === "zh") continue;
      for (const key of zhFlat) {
        const zhVal = key.split(".").reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], zh);
        const otherVal = key
          .split(".")
          .reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], bundles[l]);
        expect(typeof otherVal, `${l}.${key} 类型与 zh 不一致`).toBe(typeof zhVal);
      }
    }
  });
}

describe("主语言包键集合一致性", () => expectParity("."));
describe("v2 命名空间键集合一致性", () => expectParity("v2"));

describe("本轮补齐译文的语言纯度抽查", () => {
  it("en / de / fr 补齐的键不含中文（CJK 表意文字）", () => {
    for (const locale of ["en", "de", "fr"] as const) {
      const bundle = loadBundle(".", locale);
      for (const key of FILLED_KEYS[locale]) {
        const value = key.split(".").reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], bundle);
        expect(typeof value, `${locale}.${key} 缺失`).toBe("string");
        expect(CJK_IDEOGRAPH.test(String(value)), `${locale}.${key} 混入中文: ${String(value)}`).toBe(false);
      }
    }
  });

  it("ja 补齐的长句键为真正日文（含假名），不使用中文占位", () => {
    const bundle = loadBundle(".", "ja");
    const KANA = /[぀-ゟ゠-ヿ]/;
    // 短状态短语（如「最適化中…」）按现有日文包习惯可仅用汉字，不强制假名；抽查含句子的键。
    for (const key of FILLED_KEYS.ja) {
      const value = key.split(".").reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], bundle);
      expect(typeof value, `ja.${key} 缺失`).toBe("string");
      expect(KANA.test(String(value)), `ja.${key} 未包含假名: ${String(value)}`).toBe(true);
    }
  });
});
