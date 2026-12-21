import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const locales = ["zh", "zh-TW", "en", "ja", "de", "fr"] as const;

function readCloudDrive(locale: string): Record<string, string> {
  const raw = readFileSync(resolve(process.cwd(), `src/locales/${locale}.json`), "utf8");
  const parsed = JSON.parse(raw) as { cloudDrive?: Record<string, string> };
  return parsed.cloudDrive || {};
}

describe("云盘直链六语言包", () => {
  const zhKeys = Object.keys(readCloudDrive("zh")).sort();

  it("六套语言包拥有完全一致的 cloudDrive 键", () => {
    for (const locale of locales) {
      expect(Object.keys(readCloudDrive(locale)).sort(), locale).toEqual(zhKeys);
    }
  });

  it("回收站与永久删除关键文案齐全且非空", () => {
    const required = [
      "subtitle",
      "recycleBin",
      "trashHint",
      "trashEmptyTitle",
      "noExpiryRecorded",
      "remainingDays",
      "purgeNow",
      "purgeConfirmTitle",
      "purgeUnsupported",
      "purgeOnlyTrashed",
      "searchLinks",
      "filterProvider",
      "filterAll",
      "sortLabel",
      "sortNewest",
      "sortOldest",
      "sortName",
      "sortSize",
      "sortAccess",
      "selectAll",
      "selectedCount",
      "batchMoveToTrash",
      "batchPurgeNow",
      "batchTrashPartial",
      "batchPurgePartial",
      "purgeManyTitle",
      "purgeManyDesc",
      "serverOnline",
      "serverChecking",
      "serverUnavailable",
      "serverAggregate",
      "serverLatency",
      "serverRetention",
      "serverPermanentReady",
      "serverPermanentUnavailable",
      "serverUnavailableHint",
      "serverStatusHint",
      "serverRefresh",
      "serverPermanentUnavailableHint",
      "pasteUnsupported",
    ];
    for (const locale of locales) {
      const bundle = readCloudDrive(locale);
      for (const key of required) {
        expect(bundle[key]?.trim(), `${locale}.${key}`).toBeTruthy();
      }
    }
  });

  it("带插值的文案在六套语言包中都保留占位符", () => {
    const placeholders: Record<string, string[]> = {
      remainingDays: ["{{count}}"],
      remainingHours: ["{{count}}"],
      remainingMinutes: ["{{count}}"],
      purgeConfirmDesc: ["{{name}}"],
      emptyActiveWithTrash: ["{{count}}"],
      selectedCount: ["{{count}}"],
      batchTrashDone: ["{{count}}"],
      batchTrashPartial: ["{{ok}}", "{{fail}}", "{{reason}}"],
      batchPurgeDone: ["{{count}}"],
      batchPurgePartial: ["{{ok}}", "{{fail}}", "{{reason}}"],
      purgeManyTitle: ["{{count}}"],
      purgeManyDesc: ["{{count}}"],
      serverAggregate: ["{{active}}", "{{trashed}}"],
      serverLatency: ["{{ms}}"],
      serverRetention: ["{{days}}"],
    };
    for (const locale of locales) {
      const bundle = readCloudDrive(locale);
      for (const [key, tokens] of Object.entries(placeholders)) {
        for (const token of tokens) expect(bundle[key], `${locale}.${key}`).toContain(token);
      }
    }
  });
});
