import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ESC_HOLD_MS, ESC_RECORD_HINT } from "./hotkey-recorder";
import { ACCEL_THREAD_OPTIONS } from "@/lib/accel-threads";

const here = import.meta.dirname ?? __dirname;
const files = ["hotkey-recorder.tsx", "hold-key-recorder.tsx", "mouse-hotkey-recorder.tsx"];
const consumers = ["hold-key-recorder.tsx", "mouse-hotkey-recorder.tsx"];

describe("ESC 录制语义契约（长按绑定/短按取消）", () => {
  it("阈值 500ms，提示文案含「长按」", () => {
    expect(ESC_HOLD_MS).toBe(500);
    expect(ESC_RECORD_HINT).toContain("长按");
  });
  it("两个消费组件从 hotkey-recorder 引入常量（单一事实来源）", () => {
    for (const f of consumers) {
      const src = readFileSync(join(here, f), "utf8");
      expect(src).toContain("ESC_HOLD_MS");
      expect(src).toContain("./hotkey-recorder");
    }
  });
  it("短按不清已有绑定：三组件均为 if 形式而非三元清空", () => {
    for (const f of files) {
      const src = readFileSync(join(here, f), "utf8");
      expect(src).not.toContain('onChange(heldMs >= ESC_HOLD_MS ? "Escape" : "")');
      expect(src).toContain('if (heldMs >= ESC_HOLD_MS) onChange("Escape")');
    }
  });
});

describe("线程下拉选项契约（CustomSelect 数据源）", () => {
  it("0 表示自动且档位齐全递增", () => {
    expect(ACCEL_THREAD_OPTIONS[0]).toBe(0);
    const rest = ACCEL_THREAD_OPTIONS.slice(1);
    expect(rest.length).toBeGreaterThan(5);
    for (let i = 1; i < rest.length; i++) expect(rest[i]).toBeGreaterThan(rest[i - 1]);
  });
});