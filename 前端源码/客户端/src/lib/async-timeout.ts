export class AsyncTimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`${label} 等待超过 ${timeoutMs}ms`);
    this.name = "AsyncTimeoutError";
  }
}

/** 给启动期 Promise 加确定上限；定时器会在 settle 后清理，避免悬挂计时器。 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AsyncTimeoutError(label, timeoutMs)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
