import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function collectTsx(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectTsx(full));
    else if (entry.isFile() && entry.name.endsWith(".tsx")) files.push(full);
  }
  return files;
}

/** 读取真正以 `<Modal ...>` 开头的标签，跳过 ModalOverlay / ModalContent 等同前缀组件。 */
function modalOpeningTags(source: string): string[] {
  const tags: string[] = [];
  let cursor = 0;
  while ((cursor = source.indexOf("<Modal", cursor)) >= 0) {
    const next = source[cursor + "<Modal".length] || "";
    if (/[A-Za-z]/.test(next)) {
      cursor += "<Modal".length;
      continue;
    }
    let index = cursor + "<Modal".length;
    let braces = 0;
    let quote: string | null = null;
    for (; index < source.length; index += 1) {
      const char = source[index];
      if (quote) {
        if (char === quote && source[index - 1] !== "\\") quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === "{") braces += 1;
      else if (char === "}") braces -= 1;
      else if (char === ">" && braces === 0) {
        index += 1;
        break;
      }
    }
    tags.push(source.slice(cursor, index));
    cursor = index;
  }
  return tags;
}

describe("弹窗统一居中布局契约", () => {
  it("所有 Chakra Modal 均显式启用垂直居中，短弹窗不再贴顶漂移", () => {
    const root = path.resolve(process.cwd(), "src");
    const offenders: string[] = [];
    for (const file of collectTsx(root)) {
      const source = fs.readFileSync(file, "utf8");
      for (const tag of modalOpeningTags(source)) {
        if (!/\bisCentered\b/.test(tag)) {
          offenders.push(`${path.relative(root, file)}: ${tag.replace(/\s+/g, " ").slice(0, 120)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
