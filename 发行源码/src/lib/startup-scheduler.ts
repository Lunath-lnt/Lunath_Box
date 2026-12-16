export type StartupWork = () => Promise<void>;

/**
 * 用固定数量的 worker 顺序取队列任务。
 * JS 单线程里 `nextIndex++` 是同步的，因此任一时刻最多有 `concurrency` 个任务在途。
 */
export async function runStartupQueue(
  tasks: StartupWork[],
  concurrency: number,
): Promise<void> {
  const limit = Math.max(1, Math.floor(concurrency));
  let nextIndex = 0;

  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= tasks.length) return;
      await tasks[index]();
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()));
}
