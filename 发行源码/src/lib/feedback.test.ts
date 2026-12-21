import { describe, expect, it, vi } from "vitest";
import { APP_VERSION } from "@/lib/app-version";
import {
  buildFeedbackPayload,
  createEmptyFeedbackDraft,
  submitFeedback,
  validateFeedbackDraft,
  type FeedbackDraft,
} from "./feedback";

function validDraft(overrides: Partial<FeedbackDraft> = {}): FeedbackDraft {
  return {
    type: "问题",
    title: "启动后界面空白",
    content: "打开程序后主页面一直显示加载动画，重启也没有恢复。",
    contact: "",
    ...overrides,
  };
}

function response(status: number, body?: unknown, ok = status >= 200 && status < 300): Response {
  return {
    ok,
    status,
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  } as unknown as Response;
}

describe("内置反馈校验", () => {
  it("标题和详细描述必填，联系方式可留空", () => {
    const errors = validateFeedbackDraft(createEmptyFeedbackDraft());
    expect(errors).toMatchObject({
      title: "titleRequired",
      content: "contentRequired",
    });
    expect(errors.contact).toBeUndefined();

    const short = validateFeedbackDraft(validDraft({ content: "太短" }));
    expect(short.content).toBe("contentTooShort");
  });

  it("超长字段与空类型按服务端限制校验", () => {
    const errors = validateFeedbackDraft(
      validDraft({
        type: "类".repeat(21),
        title: "标".repeat(81),
        content: "详".repeat(2001),
        contact: "联".repeat(121),
      }),
    );
    expect(errors).toEqual({
      type: "typeTooLong",
      title: "titleTooLong",
      content: "contentTooLong",
      contact: "contactTooLong",
    });

    const payload = buildFeedbackPayload(validDraft({ type: "   ", contact: "  " }));
    expect(payload.type).toBe("其他");
    expect(payload.contact).toBe("");
  });

  it("必填校验失败时不发起网络请求", async () => {
    const requester = vi.fn();
    const result = await submitFeedback(createEmptyFeedbackDraft(), { requester });
    expect(result).toMatchObject({
      ok: false,
      code: "validation",
      errors: { title: "titleRequired", content: "contentRequired" },
    });
    expect(requester).not.toHaveBeenCalled();
  });
});

describe("内置反馈提交", () => {
  it("提交成功：POST 到公开 /api/feedback，自动附带当前版本", async () => {
    const requester = vi.fn(async () => response(200, { ok: true, id: 108 }));
    const result = await submitFeedback(validDraft({ contact: " 123456 " }), { requester });

    expect(result).toEqual({ ok: true, id: 108 });
    expect(requester).toHaveBeenCalledTimes(1);
    const [path, init, timeoutMs] = requester.mock.calls[0] as unknown as [
      string,
      RequestInit,
      number,
    ];
    expect(path).toBe("/api/feedback");
    expect(timeoutMs).toBe(12_000);
    expect(init).toMatchObject({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    });
    expect(JSON.parse(String(init.body))).toEqual({
      type: "问题",
      title: "启动后界面空白",
      content: "打开程序后主页面一直显示加载动画，重启也没有恢复。",
      contact: "123456",
      version: APP_VERSION,
    });
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  });

  it("提交失败：限流、容量满、服务异常、网络超时都返回短状态码且不记录输入", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      submitFeedback(validDraft(), { requester: vi.fn(async () => response(429)) }),
    ).resolves.toEqual({ ok: false, code: "rate_limited" });
    await expect(
      submitFeedback(validDraft(), { requester: vi.fn(async () => response(507)) }),
    ).resolves.toEqual({ ok: false, code: "storage_full" });
    await expect(
      submitFeedback(validDraft(), { requester: vi.fn(async () => response(500)) }),
    ).resolves.toEqual({ ok: false, code: "server" });
    await expect(
      submitFeedback(validDraft(), {
        requester: vi.fn(async () => {
          throw Object.assign(new Error("timeout"), { name: "AbortError" });
        }),
      }),
    ).resolves.toEqual({ ok: false, code: "timeout" });
    await expect(
      submitFeedback(validDraft(), {
        requester: vi.fn(async () => {
          throw new Error("network down");
        }),
      }),
    ).resolves.toEqual({ ok: false, code: "network" });
    await expect(
      submitFeedback(validDraft(), {
        requester: vi.fn(async () => response(200, new Error("bad json"))),
      }),
    ).resolves.toEqual({ ok: false, code: "server" });

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });
});
