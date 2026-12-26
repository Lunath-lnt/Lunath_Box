import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OPTIMIZER_V2_ITEMS } from "@/config/system-optimizer-v2";

const V2_LANGS = ["zh", "en", "zh-TW", "ja", "de", "fr"] as const;

function loadV2(lang: string) {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `src/locales/v2/${lang}.json`), "utf8"),
  ) as Record<string, unknown>;
}

describe("system-optimizer-v2 配置安全与文案一致性", () => {
  it("不再包含锁定 TCP 自动调优的注册表项", () => {
    const ids = OPTIMIZER_V2_ITEMS.map((i) => i.id);
    const regNames = OPTIMIZER_V2_ITEMS.flatMap((i) => [
      i.regName,
      ...(i.options ?? []).map((o) => o.regName),
    ]);
    expect(ids).not.toContain("lockTcpAutoTuning");
    expect(regNames).not.toContain("lockTcpAutoTuning");
  });

  it("每个 riskNoteKey 都在六套 v2 语言包中存在对应译文", () => {
    const usedKeys = [
      ...new Set(
        OPTIMIZER_V2_ITEMS.map((i) => i.riskNoteKey).filter(Boolean) as string[],
      ),
    ];
    expect(usedKeys.length).toBeGreaterThan(0);
    for (const lang of V2_LANGS) {
      const bundle = loadV2(lang);
      const riskNotes = (bundle.riskNotes ?? {}) as Record<string, unknown>;
      for (const key of usedKeys) {
        const leaf = key.split(".").reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], bundle);
        expect(typeof leaf, `${lang}.${key} 缺失风险说明译文`).toBe("string");
        expect(riskNotes[key.split(".").pop() as string]).toBeDefined();
      }
    }
  });

  it("风险说明键不再以中文内联字符串写在配置表里", () => {
    // 配置表只允许 riskNoteKey 引用，不允许 riskNote 字面量字段残留。
    const source = readFileSync(
      resolve(process.cwd(), "src/config/system-optimizer-v2.ts"),
      "utf8",
    );
    expect(/riskNote:\s*"/.test(source)).toBe(false);
  });
});
