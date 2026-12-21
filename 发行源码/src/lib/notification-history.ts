export interface NotificationRecordInput {
  id: string;
  title?: string;
  description?: string;
  status: string;
  progress?: number;
  persistent?: boolean;
  at?: number;
}

export interface NotificationRecord {
  id: string;
  at: number;
  title: string;
  description: string;
  status: string;
  progress?: number;
  persistent?: boolean;
}

export interface NotificationHistorySnapshot {
  items: readonly NotificationRecord[];
  unread: number;
}

export const MAX_NOTIFICATION_HISTORY = 50;

let items: NotificationRecord[] = [];
let unread = 0;
let snapshot: NotificationHistorySnapshot = { items: [], unread: 0 };
const listeners = new Set<() => void>();

function emit() {
  snapshot = { items: [...items], unread };
  for (const listener of listeners) listener();
}

/**
 * 记录一条灵动岛回执。持久任务（如更新进度）沿用同一 id 原位更新，
 * 不把每次进度刷新都刷成几十条历史。
 */
export function recordNotification(input: NotificationRecordInput): void {
  const title = String(input.title || "").trim();
  const description = String(input.description || "").trim();
  if (!title && !description) return;

  const existingIndex = items.findIndex((item) => item.id === input.id);
  if (existingIndex >= 0) {
    const previous = items[existingIndex];
    const updated: NotificationRecord = {
      id: input.id,
      at: previous.at,
      title: title || previous.title,
      description: description || previous.description,
      status: input.status || previous.status,
      progress: input.progress ?? previous.progress,
      persistent: input.persistent ?? previous.persistent,
    };
    items = items.map((item, index) => (index === existingIndex ? updated : item));
  } else {
    const record: NotificationRecord = {
      id: input.id,
      at: input.at ?? Date.now(),
      title,
      description,
      status: input.status || "info",
      progress: input.progress,
      persistent: input.persistent,
    };
    items = [record, ...items].slice(0, MAX_NOTIFICATION_HISTORY);
    unread += 1;
  }
  emit();
}

export function subscribeNotificationHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getNotificationHistorySnapshot(): NotificationHistorySnapshot {
  return snapshot;
}

export function markNotificationHistoryRead(): void {
  if (unread === 0) return;
  unread = 0;
  emit();
}

export function clearNotificationHistory(): void {
  if (items.length === 0 && unread === 0) return;
  items = [];
  unread = 0;
  emit();
}

/** 仅供单元测试隔离模块状态，不允许业务组件调用。 */
export function resetNotificationHistoryForTest(): void {
  items = [];
  unread = 0;
  snapshot = { items: [], unread: 0 };
  for (const listener of listeners) listener();
}
