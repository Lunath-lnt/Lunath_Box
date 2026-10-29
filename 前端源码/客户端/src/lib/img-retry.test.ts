import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// img-retry 只导出 installImageRetry：它在 document 上挂捕获阶段 error 监听，
// 内部逻辑通过触发该监听来覆盖（不真加载图片）。window.setTimeout 与 document
// 全部用桩替换，退避延迟可精确断言。

const scheduled: Array<{ fn: () => void; ms: number }> = [];
let errorHandler: ((e: Event) => void) | undefined;
// 自持调用记录（vitest 会在每个用例前清空 mock.calls，故不用 mock 计数）
const listenerCalls: Array<{ type: string; phase?: unknown }> = [];

const addEventListener = (type: string, handler: (e: Event) => void, phase?: unknown) => {
  listenerCalls.push({ type, phase });
  errorHandler = handler;
};

vi.stubGlobal("document", { addEventListener });
vi.stubGlobal("window", {
  setTimeout: (fn: () => void, ms: number) => {
    scheduled.push({ fn, ms });
    return 1;
  },
});

import { installImageRetry } from "./img-retry";

interface FakeImg extends HTMLImageElement {
  _map: Map<string, string>;
  _calls: string[];
}

function makeImg(attrs: Record<string, string>, tagName = "IMG"): FakeImg {
  const map = new Map<string, string>(Object.entries(attrs));
  const calls: string[] = [];
  return {
    tagName,
    getAttribute: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setAttribute: (k: string, v: string) => {
      calls.push(`set:${k}=${v}`);
      map.set(k, String(v));
    },
    removeAttribute: (k: string) => {
      calls.push(`rm:${k}`);
      map.delete(k);
    },
    _map: map,
    _calls: calls,
  } as unknown as FakeImg;
}

const fire = (target: unknown) => errorHandler!({ target } as unknown as Event);

beforeAll(() => {
  installImageRetry();
});

beforeEach(() => {
  scheduled.length = 0;
});

describe("installImageRetry", () => {
  it("仅在首次调用时挂载一次捕获阶段监听", () => {
    installImageRetry();
    installImageRetry();
    expect(listenerCalls).toHaveLength(1);
    expect(listenerCalls[0].type).toBe("error");
    expect(listenerCalls[0].phase).toBe(true); // 捕获阶段（img error 不冒泡）
  });

  it("非 IMG 目标或空 target 不处理", () => {
    const div = makeImg({ src: "a.png" }, "DIV");
    fire(div);
    expect(div.getAttribute("imgRetrySrc")).toBeNull();
    expect(scheduled).toHaveLength(0);

    fire(null);
    expect(scheduled).toHaveLength(0);
  });

  it("无 src 且无原始地址时不处理", () => {
    const img = makeImg({});
    fire(img);
    expect(img.getAttribute("imgRetrySrc")).toBeNull();
    expect(scheduled).toHaveLength(0);
  });

  it("首次失败：记录原始地址、计数自增、按 350ms 退避重试并可重设 src", () => {
    const img = makeImg({ src: "pic.png" });
    fire(img);
    expect(img.getAttribute("imgRetrySrc")).toBe("pic.png");
    expect(img.getAttribute("imgRetry")).toBe("1");
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].ms).toBe(350);

    scheduled[0].fn(); // 到点后删除并重设 src 以触发重新加载
    expect(img._calls).toContain("rm:src");
    expect(img.getAttribute("src")).toBe("pic.png");
  });

  it("退避间隔指数增长，达到上限（3 次）后不再重试", () => {
    const mk = (retry?: string) => {
      const attrs: Record<string, string> = { src: "x.png", imgRetrySrc: "x.png" };
      if (retry !== undefined) attrs.imgRetry = retry;
      return makeImg(attrs);
    };
    fire(mk()); // attempt 0
    fire(mk("1")); // attempt 1
    fire(mk("2")); // attempt 2
    const capped = mk("3"); // attempt 3 → 停手
    fire(capped);
    expect(scheduled.map((s) => s.ms)).toEqual([350, 700, 1400]);
    expect(capped.getAttribute("imgRetry")).toBe("3"); // 未再自增
  });

  it("兜底图接管（src 与原始地址不同）后不再插手", () => {
    const img = makeImg({ src: "fallback.png", imgRetrySrc: "orig.png" });
    fire(img);
    expect(img.getAttribute("imgRetry")).toBeNull();
    expect(scheduled).toHaveLength(0);
  });

  it("定时器到点前 src 已被替换 → 回调不再重置", () => {
    const img = makeImg({ src: "orig.png" });
    fire(img);
    expect(scheduled).toHaveLength(1);
    img.setAttribute("src", "fallback.png");
    scheduled[0].fn();
    expect(img.getAttribute("src")).toBe("fallback.png");
  });
});