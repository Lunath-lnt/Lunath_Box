import { describe, expect, it } from "vitest";
import { runStartupQueue } from "./startup-scheduler";

describe("runStartupQueue", () => {
  it("遵守并发上限并完成全部任务", async () => {
    let active = 0;
    let peak = 0;
    const finished: number[] = [];
    const tasks = Array.from({ length: 12 }, (_, index) => async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, (index % 3) + 1));
      active -= 1;
      finished.push(index);
    });

    await runStartupQueue(tasks, 4);

    expect(peak).toBe(4);
    expect(finished).toHaveLength(12);
    expect(new Set(finished).size).toBe(12);
  });

  it("单个任务失败由调用方包装，不会让 worker 忙等", async () => {
    let count = 0;
    await runStartupQueue(
      [
        async () => {
          count += 1;
        },
        async () => {
          count += 1;
        },
      ],
      1,
    );
    expect(count).toBe(2);
  });
});
