import { describe, expect, it } from "vitest";
import {
  MUSIC_SEEK_STEP_SECONDS,
  isEditableShortcutTarget,
  isInteractiveShortcutTarget,
  resolveMusicShortcut,
} from "./music-shortcuts";

describe("音乐页键盘快捷键解析", () => {
  it("Space、方向键和 M 映射到预期动作", () => {
    expect(resolveMusicShortcut({ key: " " })).toEqual({ type: "toggle-play" });
    expect(resolveMusicShortcut({ key: "ArrowLeft" })).toEqual({
      type: "seek",
      deltaSeconds: -MUSIC_SEEK_STEP_SECONDS,
    });
    expect(resolveMusicShortcut({ key: "ArrowRight" })).toEqual({
      type: "seek",
      deltaSeconds: MUSIC_SEEK_STEP_SECONDS,
    });
    expect(resolveMusicShortcut({ key: "m" })).toEqual({ type: "toggle-mute" });
    expect(resolveMusicShortcut({ key: "M" })).toEqual({ type: "toggle-mute" });
  });

  it("Ctrl/Meta + 左右方向键切换上一首/下一首", () => {
    expect(resolveMusicShortcut({ key: "ArrowLeft", ctrlKey: true })).toEqual({ type: "prev" });
    expect(resolveMusicShortcut({ key: "ArrowRight", metaKey: true })).toEqual({ type: "next" });
  });

  it("输入框、弹窗、组合输入、媒体播放和已消费事件全部让位", () => {
    expect(resolveMusicShortcut({ key: " ", editableTarget: true })).toBeNull();
    expect(resolveMusicShortcut({ key: " ", overlayOpen: true })).toBeNull();
    expect(resolveMusicShortcut({ key: "m", isComposing: true })).toBeNull();
    expect(resolveMusicShortcut({ key: "m", mediaPlaying: true })).toBeNull();
    expect(resolveMusicShortcut({ key: "m", defaultPrevented: true })).toBeNull();
    expect(resolveMusicShortcut({ key: "m", hasSong: false })).toBeNull();
  });

  it("按钮焦点保留原生激活行为，但 Ctrl/Meta 切歌仍可用", () => {
    expect(resolveMusicShortcut({ key: " ", interactiveTarget: true })).toBeNull();
    expect(resolveMusicShortcut({ key: "ArrowLeft", interactiveTarget: true })).toBeNull();
    expect(
      resolveMusicShortcut({ key: "ArrowRight", ctrlKey: true, interactiveTarget: true }),
    ).toEqual({ type: "next" });
  });

  it("长按仅连续快进快退，不重复触发播放暂停或静音", () => {
    expect(resolveMusicShortcut({ key: " ", repeat: true })).toBeNull();
    expect(resolveMusicShortcut({ key: "m", repeat: true })).toBeNull();
    expect(resolveMusicShortcut({ key: "ArrowRight", repeat: true })).toEqual({
      type: "seek",
      deltaSeconds: MUSIC_SEEK_STEP_SECONDS,
    });
  });

  it("Alt、Shift 和非快捷键不触发", () => {
    expect(resolveMusicShortcut({ key: "ArrowLeft", altKey: true })).toBeNull();
    expect(resolveMusicShortcut({ key: "M", shiftKey: true })).toBeNull();
    expect(resolveMusicShortcut({ key: "x" })).toBeNull();
  });
});

describe("快捷键焦点目标判断", () => {
  it("识别输入、文本域、下拉框和 contenteditable", () => {
    expect(isEditableShortcutTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "textarea" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableShortcutTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget),
    ).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "DIV" } as unknown as EventTarget)).toBe(false);
  });

  it("识别原生按钮、链接和 ARIA 控件", () => {
    expect(isInteractiveShortcutTarget({ tagName: "BUTTON" } as unknown as EventTarget)).toBe(true);
    expect(isInteractiveShortcutTarget({ tagName: "A" } as unknown as EventTarget)).toBe(true);
    expect(
      isInteractiveShortcutTarget({
        tagName: "DIV",
        closest: (selector: string) => (selector.includes("slider") ? {} : null),
      } as unknown as EventTarget),
    ).toBe(true);
    expect(isInteractiveShortcutTarget({ tagName: "DIV" } as unknown as EventTarget)).toBe(false);
  });
});
