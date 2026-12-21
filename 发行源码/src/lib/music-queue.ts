export interface QueueLocateInput {
  autoFollow: boolean;
  currentIndex: number;
  locateNonce: number;
  manualTarget: number | null;
}

export interface QueueLocateProps {
  scrollToIndex?: number;
  locateRequest?: string;
}

export interface ReorderedPlayQueue<T> {
  queue: T[];
  currentIndex: number;
}

/**
 * 生成 VirtualList 的定位参数。
 *
 * 自动跟随关闭且没有手动定位目标时返回空对象：即使 currentIndex 变化，
 * VirtualList 的定位签名也不会变化，因此不会抢回用户手动滚动的位置。
 */
export function resolveQueueLocateProps(input: QueueLocateInput): QueueLocateProps {
  if (input.autoFollow && input.currentIndex >= 0) {
    return {
      scrollToIndex: input.currentIndex,
      locateRequest: `auto:${input.locateNonce}:${input.currentIndex}`,
    };
  }

  if (!input.autoFollow && input.manualTarget != null && input.manualTarget >= 0) {
    return {
      scrollToIndex: input.manualTarget,
      locateRequest: `manual:${input.locateNonce}:${input.manualTarget}`,
    };
  }

  return {};
}

/** 拖拽重排队列，并让 currentIndex 继续指向同一首正在播放的歌。 */
export function reorderPlayQueue<T>(
  queue: T[],
  currentIndex: number,
  from: number,
  to: number,
): ReorderedPlayQueue<T> | null {
  const length = queue.length;
  if (from === to || from < 0 || from >= length || to < 0 || to >= length) {
    return null;
  }

  const next = [...queue];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);

  let nextCurrent = currentIndex;
  if (from === currentIndex) {
    nextCurrent = to;
  } else if (from < currentIndex && to >= currentIndex) {
    nextCurrent -= 1;
  } else if (from > currentIndex && to <= currentIndex) {
    nextCurrent += 1;
  }

  return { queue: next, currentIndex: nextCurrent };
}
