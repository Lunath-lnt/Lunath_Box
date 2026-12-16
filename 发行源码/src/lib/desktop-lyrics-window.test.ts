import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

// desktop-lyrics-window 全部走 Tauri API：窗口/存储/事件一律 mock，
// 不真开窗口、不真读写文件。重点覆盖窗口几何计算（光标命中判定）与命令契约。
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(),
  LogicalPosition: class LogicalPosition {
    constructor(public x: number, public y: number) {}
  },
}));
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: vi.fn() } }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ WebviewWindow: { getByLabel: vi.fn() } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalPosition } from "@tauri-apps/api/window";
import { Store } from "@tauri-apps/plugin-store";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { listen } from "@tauri-apps/api/event";
import {
  isCursorInWindow,
  isCursorInUnlockArea,
  clampToWorkArea,
  saveWindowPosition,
  startDragging,
  setIgnoreCursorEvents,
  restoreWindowPosition,
  setUnlockHookArmed,
  enableUnlockHook,
  disableUnlockHook,
  onUnlockBtnClicked,
  centerLyricsWindow,
} from "./desktop-lyrics-window";

const mockWin = {
  startDragging: vi.fn() as Mock,
  setIgnoreCursorEvents: vi.fn() as Mock,
  outerPosition: vi.fn() as Mock,
  outerSize: vi.fn() as Mock,
  setPosition: vi.fn() as Mock,
};

const storeMock = {
  set: vi.fn() as Mock,
  get: vi.fn() as Mock,
  save: vi.fn() as Mock,
};

const invokeMock = invoke as unknown as Mock;
const getCurrentWindowMock = getCurrentWindow as unknown as Mock;
const storeLoadMock = Store.load as unknown as Mock;
const getByLabelMock = WebviewWindow.getByLabel as unknown as Mock;
const listenMock = listen as unknown as Mock;

let cursor = { x: 150, y: 150 };

beforeEach(() => {
  vi.clearAllMocks();
  cursor = { x: 150, y: 150 };
  // getCurrentWindow() 在模块内被缓存，这里保持同一 mockWin 即可
  getCurrentWindowMock.mockReturnValue(mockWin);
  mockWin.startDragging.mockResolvedValue(undefined);
  mockWin.setIgnoreCursorEvents.mockResolvedValue(undefined);
  mockWin.outerPosition.mockResolvedValue({ x: 100, y: 100 });
  mockWin.outerSize.mockResolvedValue({ width: 300, height: 80 });
  mockWin.setPosition.mockResolvedValue(undefined);
  storeLoadMock.mockResolvedValue(storeMock);
  storeMock.set.mockResolvedValue(undefined);
  storeMock.get.mockResolvedValue({ x: 11, y: 22 });
  storeMock.save.mockResolvedValue(undefined);
  getByLabelMock.mockResolvedValue(mockWin);
  listenMock.mockResolvedValue(() => {});
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === "get_cursor_position") return cursor;
    if (cmd === "clamp_lyrics_window_position") return true;
    return undefined;
  });
});

// 窗口 pos(100,100) size(300,80) → 命中范围 x∈[100,400] y∈[100,180]
describe("isCursorInWindow（含边界）", () => {
  it("光标在窗口内及四边边界上判定为真", async () => {
    expect(await isCursorInWindow()).toBe(true); // (150,150)
    cursor = { x: 100, y: 100 };
    expect(await isCursorInWindow()).toBe(true);
    cursor = { x: 400, y: 180 };
    expect(await isCursorInWindow()).toBe(true);
  });

  it("越界 1px 为假；invoke 抛错时回落假", async () => {
    cursor = { x: 401, y: 180 };
    expect(await isCursorInWindow()).toBe(false);
    cursor = { x: 50, y: 150 };
    expect(await isCursorInWindow()).toBe(false);
    invokeMock.mockRejectedValueOnce(new Error("no cursor"));
    expect(await isCursorInWindow()).toBe(false);
  });
});

// 解锁按钮位于顶部中央：宽 min(120, winWidth)、高 50
describe("isCursorInUnlockArea（顶部中央区域）", () => {
  it("命中顶部中央 120x50 区域（含边界）", async () => {
    // unlockX = 100 + (300-120)/2 = 190 → x∈[190,310]，y∈[100,150]
    cursor = { x: 200, y: 120 };
    expect(await isCursorInUnlockArea()).toBe(true);
    cursor = { x: 190, y: 100 };
    expect(await isCursorInUnlockArea()).toBe(true);
    cursor = { x: 310, y: 150 };
    expect(await isCursorInUnlockArea()).toBe(true);
  });

  it("区域外（偏左/偏下）为假；invoke 抛错时回落假", async () => {
    cursor = { x: 150, y: 120 };
    expect(await isCursorInUnlockArea()).toBe(false);
    cursor = { x: 200, y: 151 };
    expect(await isCursorInUnlockArea()).toBe(false);
    invokeMock.mockRejectedValueOnce(new Error("no cursor"));
    expect(await isCursorInUnlockArea()).toBe(false);
  });

  it("窗口宽度小于 120 时按钮宽度收缩为窗口宽度并居中", async () => {
    mockWin.outerSize.mockResolvedValue({ width: 80, height: 80 });
    // unlockWidth = min(120,80) = 80 → unlockX = 100 → x∈[100,180]
    cursor = { x: 100, y: 120 };
    expect(await isCursorInUnlockArea()).toBe(true);
    cursor = { x: 181, y: 120 };
    expect(await isCursorInUnlockArea()).toBe(false);
  });
});

describe("clampToWorkArea", () => {
  it("透传后端布尔；异常时回落 false（不抛）", async () => {
    expect(await clampToWorkArea()).toBe(true);
    invokeMock.mockRejectedValueOnce(new Error("clamp failed"));
    expect(await clampToWorkArea()).toBe(false);
  });
});

describe("saveWindowPosition", () => {
  it("先钳制工作区，再读取物理位置并落盘", async () => {
    await saveWindowPosition();
    expect(invokeMock).toHaveBeenCalledWith("clamp_lyrics_window_position");
    expect(storeMock.set).toHaveBeenCalledWith("desktopLyricsPosition", { x: 100, y: 100 });
    expect(storeMock.save).toHaveBeenCalledTimes(1);
  });
});

describe("窗口 API 调用与异常吞噬", () => {
  it("startDragging / setIgnoreCursorEvents 调窗口 API，失败不外抛", async () => {
    await startDragging();
    expect(mockWin.startDragging).toHaveBeenCalledTimes(1);
    await setIgnoreCursorEvents(true);
    expect(mockWin.setIgnoreCursorEvents).toHaveBeenCalledWith(true);
    mockWin.startDragging.mockRejectedValueOnce(new Error("boom"));
    await expect(startDragging()).resolves.toBeUndefined();
  });
});

describe("restoreWindowPosition", () => {
  it("有存档则用 LogicalPosition 还原后再钳制；无存档仅钳制", async () => {
    storeMock.get.mockResolvedValueOnce({ x: 11, y: 22 });
    await restoreWindowPosition();
    expect(mockWin.setPosition).toHaveBeenCalledTimes(1);
    const arg = mockWin.setPosition.mock.calls[0][0];
    expect(arg).toBeInstanceOf(LogicalPosition);
    expect((arg as { x: number; y: number }).x).toBe(11);
    expect((arg as { x: number; y: number }).y).toBe(22);
    expect(invokeMock).toHaveBeenCalledWith("clamp_lyrics_window_position");

    vi.clearAllMocks();
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "clamp_lyrics_window_position" ? true : undefined
    );
    storeLoadMock.mockResolvedValue(storeMock);
    storeMock.get.mockResolvedValueOnce(null);
    await restoreWindowPosition();
    expect(mockWin.setPosition).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith("clamp_lyrics_window_position");
  });
});

describe("解锁钩子命令", () => {
  it("armed 状态与启用/停用命令名正确", async () => {
    await setUnlockHookArmed(true);
    expect(invokeMock).toHaveBeenCalledWith("set_lyrics_unlock_hook_armed", { armed: true });
    await enableUnlockHook();
    expect(invokeMock).toHaveBeenCalledWith("enable_lyrics_unlock_hook");
    await disableUnlockHook();
    expect(invokeMock).toHaveBeenCalledWith("disable_lyrics_unlock_hook");
  });
});

describe("onUnlockBtnClicked", () => {
  it("监听 lyrics:unlock-triggered 并在事件到达时回调", async () => {
    let captured: (() => void) | undefined;
    const unlisten = vi.fn();
    listenMock.mockImplementation(async (_event: string, cb: () => void) => {
      captured = cb;
      return unlisten;
    });
    const cb = vi.fn();
    const unsub = await onUnlockBtnClicked(cb);
    expect(listenMock.mock.calls[0][0]).toBe("lyrics:unlock-triggered");
    captured!();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(unsub).toBe(unlisten);
  });
});

describe("centerLyricsWindow", () => {
  it("按 label 取窗口、居中后保存新位置", async () => {
    mockWin.outerPosition.mockResolvedValueOnce({ x: 55, y: 66 });
    await centerLyricsWindow();
    expect(invokeMock).toHaveBeenCalledWith("center_lyrics_window");
    expect(getByLabelMock).toHaveBeenCalledWith("desktop-lyrics");
    expect(storeMock.set).toHaveBeenCalledWith("desktopLyricsPosition", { x: 55, y: 66 });
    expect(storeMock.save).toHaveBeenCalledTimes(1);
  });
});