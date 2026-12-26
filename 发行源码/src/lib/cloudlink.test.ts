import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CloudlinkError,
  TRASH_RETENTION_MS,
  analyzeShareText,
  buildDirectLinkUrl,
  deleteLink,
  detectProvider,
  filterAndSortCloudLinks,
  formatSize,
  getServerStatus,
  isTrashExpired,
  listLinks,
  normalizeCloudLinkItem,
  parseShareText,
  partitionCloudLinks,
  purgeLink,
  runSequentialLinkBatch,
  trashCountdown,
  type CloudLinkItem,
} from "./cloudlink";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseShareText 提取链接与提取码", () => {
  it("识别 URL 里的 ?pwd= 并去掉尾部中文标点", () => {
    const r = parseShareText("分享文件 https://wws.lanzoui.com/tp/iDUSepvqibg?pwd=8k2m ，拿去");
    expect(r.url).toBe("https://wws.lanzoui.com/tp/iDUSepvqibg?pwd=8k2m");
    expect(r.pwd).toBe("8k2m");
  });

  it("识别「提取码: xxxx」写法", () => {
    const r = parseShareText("https://wws.lanzoui.com/iDUSepvqibg 提取码：ab12");
    expect(r.url).toBe("https://wws.lanzoui.com/iDUSepvqibg");
    expect(r.pwd).toBe("ab12");
  });

  it("识别「密码 xxxx」写法（无冒号）", () => {
    const r = parseShareText("https://www.ilanzou.com/s/03hHnel 密码 9z8y");
    expect(r.url).toBe("https://www.ilanzou.com/s/03hHnel");
    expect(r.pwd).toBe("9z8y");
  });

  it("纯文本没有链接时 url 为空", () => {
    const r = parseShareText("这里没有链接，只有一句话");
    expect(r.url).toBe("");
    expect(r.pwd).toBe("");
  });

  it("空输入不抛异常", () => {
    expect(parseShareText("")).toEqual({ url: "", pwd: "" });
  });

  it("清理零宽字符、中文括号和访问码写法", () => {
    const r = parseShareText("\u200b分享：https://wws.lanzoui.com/tp/abc123\u3000访问码：A9b8）。");
    expect(r).toEqual({ url: "https://wws.lanzoui.com/tp/abc123", pwd: "A9b8" });
  });

  it("URL 查询参数中的 pwd 支持大小写并优先于正文里的干扰词", () => {
    const r = parseShareText("密码：xxxx https://example.com/share?PWD=Ab12#section");
    expect(r).toEqual({ url: "https://example.com/share?PWD=Ab12#section", pwd: "Ab12" });
  });
});

describe("detectProvider 判定通道", () => {
  it("老站 lanzou* 域名 → lanzou", () => {
    expect(detectProvider("https://wws.lanzoui.com/tp/iDUSepvqibg")).toBe("lanzou");
    expect(detectProvider("https://wws.lanzoux.com/iDUSepvqibg")).toBe("lanzou");
  });

  it("备用域名 lanzn.com / lanzov.com → lanzou", () => {
    expect(detectProvider("https://www.lanzn.com/iDUSepvqibg")).toBe("lanzou");
    expect(detectProvider("https://www.lanzov.com/iDUSepvqibg")).toBe("lanzou");
  });

  it("优享 ilanzou.com/s/ → youxiang", () => {
    expect(detectProvider("https://www.ilanzou.com/s/03hHnel")).toBe("youxiang");
  });

  it("lanzouw 备用域名也识别为 lanzou", () => {
    expect(detectProvider("https://www.lanzouw.com/iAbc123")).toBe("lanzou");
  });

  it("无关域名返回 null", () => {
    expect(detectProvider("https://example.com/s/abc")).toBe(null);
  });

  it("非 URL 字符串返回 null，不抛异常", () => {
    expect(detectProvider("not a url")).toBe(null);
    expect(detectProvider("")).toBe(null);
  });
});

describe("formatSize", () => {
  it("按量级换算", () => {
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(2048)).toBe("2.0 KB");
    expect(formatSize(190842880)).toBe("182.0 MB");
    expect(formatSize(3 * 1024 * 1024 * 1024)).toBe("3.00 GB");
  });

  it("非法输入返回占位符", () => {
    expect(formatSize(0)).toBe("—");
    expect(formatSize(-1)).toBe("—");
  });
});

describe("CloudlinkError", () => {
  it("保留错误码与原始 code", () => {
    const err = new CloudlinkError("QUOTA_EXCEEDED", "已达上限", "QUOTA_EXCEEDED", { used: 30, limit: 30 });
    expect(err.code).toBe("QUOTA_EXCEEDED");
    expect(err.rawCode).toBe("QUOTA_EXCEEDED");
    expect(err.quota).toEqual({ used: 30, limit: 30 });
    expect(err instanceof Error).toBe(true);
  });

  it("可携带完整 requestId，缺省时为 undefined", () => {
    const withId = new CloudlinkError("NETWORK", "失败", "NETWORK", undefined, "req-abc123456789");
    expect(withId.requestId).toBe("req-abc123456789");
    const withoutId = new CloudlinkError("UNKNOWN", "失败");
    expect(withoutId.requestId).toBeUndefined();
  });
});

describe("回收站归一化与分区", () => {
  const now = 2_000_000_000_000;

  function raw(overrides: Partial<CloudLinkItem> & { expiresAt?: number | null } = {}): CloudLinkItem {
    return {
      id: "id-1",
      provider: "lanzou",
      fileName: "file.zip",
      fileSize: 1024,
      shareUrl: "https://wws.lanzoui.com/tp/demo",
      createdAt: now - 10_000,
      accessCount: 1,
      status: "active",
      ...overrides,
    };
  }

  it("旧版 deleted 且无时间字段时兼容为回收站记录，不伪造清理期限", () => {
    const item = normalizeCloudLinkItem(raw({ status: "deleted" as never, deletedType: "违规封禁" }), now);
    expect(item.status).toBe("trashed");
    expect(item.deletedAt).toBeNull();
    expect(item.purgeAt).toBeNull();
    expect(item.deletedBy).toBe("legacy");
    expect(item.deletedType).toBe("违规封禁");
  });

  it("秒级时间戳会转成毫秒，并按 30 天推导清理时间", () => {
    const deletedAt = Math.floor(now / 1000) - 60;
    const item = normalizeCloudLinkItem(
      raw({ status: "trashed", deletedAt, deletedBy: "user", deletedType: "用户删除" }),
      now,
    );
    expect(item.deletedAt).toBe(deletedAt * 1000);
    expect(item.purgeAt).toBe(deletedAt * 1000 + TRASH_RETENTION_MS);
  });

  it("兼容旧服务端 expiresAt 字段并清洗控制字符", () => {
    const item = normalizeCloudLinkItem(
      raw({
        status: "trashed",
        expiresAt: now + 5_000,
        deletedAt: now - 1_000,
        banReason: "  违规\n内容  ",
        deletedBy: "admin",
      }),
      now,
    );
    expect(item.purgeAt).toBe(now + 5_000);
    expect(item.banReason).toBe("违规 内容");
  });

  it("活跃列表按创建时间倒序，回收站优先按清理时间排序", () => {
    const result = partitionCloudLinks([
      raw({ id: "a-old", createdAt: now - 20_000 }),
      raw({ id: "t-late", status: "trashed", deletedAt: now, purgeAt: now + 30_000 }),
      raw({ id: "a-new", createdAt: now - 1_000 }),
      raw({ id: "t-legacy", status: "trashed" }),
      raw({ id: "t-soon", status: "trashed", deletedAt: now, purgeAt: now + 5_000 }),
    ]);
    expect(result.active.map((x) => x.id)).toEqual(["a-new", "a-old"]);
    expect(result.trash.map((x) => x.id)).toEqual(["t-soon", "t-late", "t-legacy"]);
  });

  it("倒计时按天/小时/分钟降级，到期后固定为 0 分钟", () => {
    expect(trashCountdown({ purgeAt: now + 2 * 24 * 60 * 60 * 1000 + 1 }, now)).toEqual({ unit: "days", count: 3 });
    expect(trashCountdown({ purgeAt: now + 2 * 60 * 60 * 1000 + 1 }, now)).toEqual({ unit: "hours", count: 3 });
    expect(trashCountdown({ purgeAt: now + 10_000 }, now)).toEqual({ unit: "minutes", count: 1 });
    expect(trashCountdown({ purgeAt: now - 1 }, now)).toEqual({ unit: "minutes", count: 0 });
    expect(trashCountdown({ purgeAt: null }, now)).toBeNull();
    expect(isTrashExpired({ purgeAt: now }, now)).toBe(true);
    expect(isTrashExpired({ purgeAt: null }, now)).toBe(false);
  });

  it("analyzeShareText 去掉 hash 并同时给出通道", () => {
    expect(analyzeShareText("https://www.ilanzou.com/s/03hHnel?pwd=ab12#top")).toEqual({
      url: "https://www.ilanzou.com/s/03hHnel?pwd=ab12",
      pwd: "ab12",
      provider: "youxiang",
    });
  });

  it("多链接聊天文本只选第一条受支持的网盘链接，不把无关链接整段带入", () => {
    const parsed = analyzeShareText([
      "先看这个 https://example.com/news/1",
      "蓝奏分享：https://wws.lanzoui.com/tp/target?pwd=ab12 提取码：ab12",
      "另一个 https://www.ilanzou.com/s/second",
    ].join("\n"));
    expect(parsed).toEqual({
      url: "https://wws.lanzoui.com/tp/target?pwd=ab12",
      pwd: "ab12",
      provider: "lanzou",
    });
  });
});

describe("直链请求契约", () => {
  function jsonResponse(data: unknown, ok = true) {
    return {
      ok,
      json: async () => ({ ok, data }),
    } as Response;
  }

  it("listLinks 会归一化旧版 deleted 记录与 quota", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          items: [{ id: "x", status: "deleted", deletedType: "违规封禁" }],
          quota: { used: 0, limit: 30 },
          serverTime: 1_800_000_000_000,
        }),
      ),
    );
    const result = await listLinks();
    expect(result.items[0].status).toBe("trashed");
    expect(result.items[0].deletedBy).toBe("legacy");
    expect(result.retentionDays).toBe(30);
  });

  it("复制用的直链地址跟随当前基址并编码保留字符", () => {
    expect(buildDirectLinkUrl("abc/?# 中文")).toMatch(/\/d\/abc%2F%3F%23%20%E4%B8%AD%E6%96%87$/);
  });

  it("deleteLink 返回回收站条目并保留服务端原因", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          deleted: true,
          movedToTrash: true,
          item: {
            id: "x",
            status: "trashed",
            deletedAt: 1_800_000_000_000,
            purgeAt: 1_802_592_000_000,
            deletedBy: "user",
            deletedType: "用户删除",
          },
        }),
      ),
    );
    const result = await deleteLink("x");
    expect(result.movedToTrash).toBe(true);
    expect(result.item?.status).toBe("trashed");
    expect(result.item?.purgeAt).toBe(1_802_592_000_000);
  });

  it("deleteLink 兼容旧服务端空 data/空响应，显式 deleted=false 才报错", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(undefined)),
    );
    await expect(deleteLink("legacy")).resolves.toEqual({ deleted: true });

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ deleted: false })));
    await expect(deleteLink("legacy")).rejects.toMatchObject({ code: "UNKNOWN" });
  });

  it("purgeLink 必须收到 permanent=true，旧服务端假成功会被拒绝", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ deleted: true, permanent: true, id: "x" })));
    await expect(purgeLink("x")).resolves.toMatchObject({ deleted: true, permanent: true });

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ deleted: true })));
    await expect(purgeLink("x")).rejects.toMatchObject({ code: "PURGE_UNSUPPORTED" });
  });

  it("getServerStatus 读取版本、能力、聚合计数并附带请求延迟", async () => {
    const payload = {
      service: "lunath-cloudlink",
      version: "14.3.2",
      serverTime: 1_800_000_000_000,
      uptimeSec: 120,
      retentionDays: 30,
      storage: {
        ready: true,
        stats: {
          total: 3,
          active: 2,
          trashed: 1,
          expiredDue: 0,
          earliestPurgeAt: 1_802_592_000_000,
          retentionDays: 30,
          serverTime: 1_800_000_000_000,
        },
      },
      capabilities: {
        serverStatus: true,
        recycleBin: true,
        permanentDelete: true,
        autoCleanup: true,
        adminManagement: true,
        userQuota: true,
      },
    };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(payload)));
    const status = await getServerStatus();
    expect(status.version).toBe("14.3.2");
    expect(status.capabilities.permanentDelete).toBe(true);
    expect(status.storage.stats?.trashed).toBe(1);
    expect(status.latencyMs).toBeGreaterThanOrEqual(0);
  });
});

describe("直链库检索、排序与批量执行", () => {
  const base: CloudLinkItem = {
    id: "a",
    provider: "lanzou",
    fileName: "Alpha.zip",
    fileSize: 100,
    shareUrl: "https://wws.lanzoui.com/tp/a",
    createdAt: 100,
    accessCount: 3,
    status: "active",
  };
  const items: CloudLinkItem[] = [
    base,
    { ...base, id: "b", provider: "youxiang", fileName: "beta 10.zip", fileSize: 300, createdAt: 300, accessCount: 1 },
    { ...base, id: "c", fileName: "课程资料.zip", fileSize: 200, createdAt: 200, accessCount: 9 },
  ];

  it("按关键词、通道过滤，并支持时间、名称、大小和访问量排序", () => {
    expect(filterAndSortCloudLinks(items, { query: "课程" }).map((x) => x.id)).toEqual(["c"]);
    expect(filterAndSortCloudLinks(items, { provider: "youxiang" }).map((x) => x.id)).toEqual(["b"]);
    expect(filterAndSortCloudLinks(items, { sort: "oldest" }).map((x) => x.id)).toEqual(["a", "c", "b"]);
    expect(filterAndSortCloudLinks(items, { sort: "size" }).map((x) => x.id)).toEqual(["b", "c", "a"]);
    expect(filterAndSortCloudLinks(items, { sort: "access" }).map((x) => x.id)).toEqual(["c", "a", "b"]);
    expect(filterAndSortCloudLinks(items, { sort: "name" }).map((x) => x.id)).toEqual(["c", "a", "b"]);
  });

  it("批量操作串行执行，单个失败不阻断其它记录", async () => {
    const seen: string[] = [];
    const result = await runSequentialLinkBatch(["one", "two", "three"], async (id) => {
      await Promise.resolve();
      seen.push(id);
      if (id === "two") throw new Error("服务端拒绝");
    });
    expect(seen).toEqual(["one", "two", "three"]);
    expect(result).toEqual({
      succeeded: ["one", "three"],
      failed: [{ id: "two", message: "服务端拒绝" }],
    });
  });
});
