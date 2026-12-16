import { describe, expect, it, vi } from "vitest";
import { AsyncTimeoutError, withTimeout } from "./async-timeout";

describe("withTimeout（启动期有限等待）", () => {
  it("Promise 正常完成时原样返回", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 50, "test")).resolves.toBe("ok");
  });

  it("Promise 拒绝时保留原错误", async () => {
    const error = new Error("failed");
    await expect(withTimeout(Promise.reject(error), 50, "test")).rejects.toBe(error);
  });

  it("Promise 永不完成时按上限拒绝，绝不永久等待", async () => {
    vi.useFakeTimers();
    try {
      const pending = withTimeout(new Promise<never>(() => {}), 500, "startup-task");
      const assertion = expect(pending).rejects.toEqual(
        new AsyncTimeoutError("startup-task", 500),
      );
      await vi.advanceTimersByTimeAsync(500);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
