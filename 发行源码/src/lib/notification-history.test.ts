import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_NOTIFICATION_HISTORY,
  clearNotificationHistory,
  getNotificationHistorySnapshot,
  markNotificationHistoryRead,
  recordNotification,
  resetNotificationHistoryForTest,
} from "./notification-history";

describe("灵动岛操作回执历史", () => {
  beforeEach(() => resetNotificationHistoryForTest());

  it("新回执按时间倒序记录并累加未读数", () => {
    recordNotification({ id: "a", title: "删除失败", description: "接口返回 403", status: "error", at: 100 });
    recordNotification({ id: "b", title: "已复制", status: "success", at: 200 });
    const snapshot = getNotificationHistorySnapshot();
    expect(snapshot.items.map((item) => item.id)).toEqual(["b", "a"]);
    expect(snapshot.items[1].description).toBe("接口返回 403");
    expect(snapshot.unread).toBe(2);
  });

  it("持久任务同 id 原位更新，不产生进度刷屏记录", () => {
    recordNotification({ id: "update", title: "下载中", status: "loading", progress: 10, persistent: true, at: 1 });
    recordNotification({ id: "update", title: "下载中", status: "loading", progress: 80, persistent: true, at: 2 });
    const snapshot = getNotificationHistorySnapshot();
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0]).toMatchObject({ id: "update", progress: 80, at: 1 });
    expect(snapshot.unread).toBe(1);
  });

  it("最多保留 50 条，空文案不记录", () => {
    recordNotification({ id: "empty", status: "info" });
    expect(getNotificationHistorySnapshot().items).toHaveLength(0);
    for (let index = 0; index < MAX_NOTIFICATION_HISTORY + 8; index += 1) {
      recordNotification({ id: `n-${index}`, title: `记录 ${index}`, status: "info", at: index });
    }
    const snapshot = getNotificationHistorySnapshot();
    expect(snapshot.items).toHaveLength(MAX_NOTIFICATION_HISTORY);
    expect(snapshot.items[0].id).toBe(`n-${MAX_NOTIFICATION_HISTORY + 7}`);
    expect(snapshot.items.at(-1)?.id).toBe("n-8");
  });

  it("打开中心后清空未读，清空历史不触及其他状态", () => {
    recordNotification({ id: "a", title: "a", status: "info" });
    markNotificationHistoryRead();
    expect(getNotificationHistorySnapshot()).toMatchObject({ unread: 0 });
    expect(getNotificationHistorySnapshot().items).toHaveLength(1);
    clearNotificationHistory();
    expect(getNotificationHistorySnapshot()).toEqual({ items: [], unread: 0 });
  });
});
