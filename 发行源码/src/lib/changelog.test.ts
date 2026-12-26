import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ state: { fetchBox: vi.fn() } }));

vi.mock("@/lib/site", () => ({
  fetchBox: (...args: unknown[]) => h.state.fetchBox(...args),
}));

import {
  normalizeGroups,
  fallbackBody,
  groupsFromPlainText,
  resolveGroups,
  normalizeChangelogVersion,
  formatChangelogVersion,
  compareChangelogVersions,
  findChangelogForVersion,
  mergeChangelogEntries,
  preferredChangelogVersion,
  filterChangelogEntries,
  type ChangelogEntry,
} from "./changelog";

/** 构造一个最小合法的 ChangelogEntry（version/date 是必填字段） */
function entry(o: Partial<ChangelogEntry>): ChangelogEntry {
  return { version: "0.0.0", date: "2024-01-01", ...o };
}

/** fetchChangelog 有模块级缓存/pending，逐用例换新实例 */
async function fresh() {
  vi.resetModules();
  return await import("./changelog");
}

const A = { version: "1.0.0", date: "2024-01-01" };

beforeEach(() => {
  h.state.fetchBox.mockReset();
});

afterEach(() => {
  vi.resetModules();
});

describe("fetchChangelog", () => {
  it("成功拉取时内置当前版本始终置顶，5 分钟内命中缓存，force 才重新请求", async () => {
    h.state.fetchBox.mockResolvedValue({ json: async () => [A] });
    const mod = await fresh();

    const first = await mod.fetchChangelog();
    expect(first[0].version).toBe("14.4.0");
    expect(first[0].groups?.length).toBeGreaterThanOrEqual(3);
    expect(first.at(-1)?.version).toBe("1.0.0");
    expect(await mod.fetchChangelog()).toEqual(first);
    expect(h.state.fetchBox).toHaveBeenCalledTimes(1);
    expect(h.state.fetchBox).toHaveBeenCalledWith("changelog", "/config/changelog.json", {
      cache: "no-store",
    });

    await mod.fetchChangelog(true);
    expect(h.state.fetchBox).toHaveBeenCalledTimes(2);
  });

  it("fetchBox 返回 null 或非数组时仍返回内置当前版本日志", async () => {
    h.state.fetchBox.mockResolvedValue(null);
    let mod = await fresh();
    expect((await mod.fetchChangelog())[0].version).toBe("14.4.0");

    h.state.fetchBox.mockResolvedValue({ json: async () => ({ nope: 1 }) });
    mod = await fresh();
    expect((await mod.fetchChangelog())[0].version).toBe("14.4.0");
  });

  it("服务器给空数组时不回写缓存，返回旧缓存", async () => {
    h.state.fetchBox.mockResolvedValue({ json: async () => [A] });
    const mod = await fresh();
    const first = await mod.fetchChangelog();
    expect(first.at(-1)?.version).toBe("1.0.0");

    h.state.fetchBox.mockResolvedValue({ json: async () => [] });
    expect(await mod.fetchChangelog(true)).toEqual(first);
  });

  it("请求抛错 / json 解析抛错时回退缓存或内置日志", async () => {
    h.state.fetchBox.mockRejectedValue(new Error("net"));
    let mod = await fresh();
    expect((await mod.fetchChangelog())[0].version).toBe("14.4.0");

    h.state.fetchBox.mockResolvedValue({ json: async () => [A] });
    mod = await fresh();
    const cached = await mod.fetchChangelog();
    h.state.fetchBox.mockRejectedValue(new Error("net"));
    expect(await mod.fetchChangelog(true)).toEqual(cached);

    h.state.fetchBox.mockResolvedValue({
      json: async () => {
        throw new Error("bad json");
      },
    });
    mod = await fresh();
    expect((await mod.fetchChangelog())[0].version).toBe("14.4.0");
  });
});

describe("fetchChangelogForVersion", () => {
  it("忽略重复 v 前缀与大小写；找不到回退内置当前版本", async () => {
    const list = [
      { version: "2.0.0", date: "b" },
      { version: "1.5.0", date: "a" },
    ];
    h.state.fetchBox.mockResolvedValue({ json: async () => list });
    let mod = await fresh();

    expect(await mod.fetchChangelogForVersion("v2.0.0")).toMatchObject(list[0]);
    expect(await mod.fetchChangelogForVersion("V1.5.0")).toMatchObject(list[1]);
    expect((await mod.fetchChangelogForVersion("9.9.9"))?.version).toBe("14.4.0");
    expect((await mod.fetchChangelogForVersion(""))?.version).toBe("14.4.0");
    expect((await mod.fetchChangelogForVersion("vv14.4.0"))?.version).toBe("14.4.0");
    expect((await mod.fetchChangelogForVersion("vv14.3.2"))?.version).toBe("14.3.2");
  });

  it("严格查找未命中时返回 null，不把当前版本日志冒充新版本说明", async () => {
    h.state.fetchBox.mockResolvedValue({ json: async () => [A] });
    const mod = await fresh();
    expect(await mod.findChangelogForVersion("15.2.0")).toBeNull();
    expect((await mod.findChangelogForVersion("v1.0.0"))?.version).toBe("1.0.0");
  });
});

describe("全量日志版本选择", () => {
  it("忽略 v 前缀并优先匹配当前版本，否则回退第一条", () => {
    const list = [
      { version: "2.0.0", date: "2026-02-01" },
      { version: "1.5.0", date: "2026-01-01" },
    ];

    expect(normalizeChangelogVersion(" V1.5.0 ")).toBe("1.5.0");
    expect(normalizeChangelogVersion("vv13.3.0")).toBe("13.3.0");
    expect(formatChangelogVersion("vv13.3.0")).toBe("v13.3.0");
    expect(formatChangelogVersion("v14.0.0")).toBe("v14.0.0");
    expect(preferredChangelogVersion(list, "v1.5.0")).toBe("1.5.0");
    expect(preferredChangelogVersion(list, "9.9.9")).toBe("2.0.0");
    expect(preferredChangelogVersion([], "2.0.0")).toBe("");
  });

  it("远端版本重复 v 与内置版本并存时被归一化并去重", () => {
    const merged = mergeChangelogEntries([
      entry({ version: "vv14.0.0", date: "old" }),
      entry({ version: "v13.3.0", date: "2026-12-16" }),
    ]);
    expect(merged.map((item) => item.version)).toEqual(["14.4.0", "14.3.2", "14.0.0", "13.3.0"]);
    expect(merged.filter((item) => item.version === "14.0.0")).toHaveLength(1);
  });

  it("远端已有更高版本时只把真正最高版本标为最新，并按语义版本排序", () => {
    const merged = mergeChangelogEntries([
      entry({ version: "v9.9.9", latest: true }),
      entry({ version: "14.1.0-beta.2", latest: true }),
    ]);
    expect(merged.map((item) => item.version)).toEqual(["14.4.0", "14.3.2", "14.1.0-beta.2", "14.0.0", "9.9.9"]);
    expect(merged.filter((item) => item.latest).map((item) => item.version)).toEqual([
      "14.4.0",
    ]);
    expect(compareChangelogVersions("14.0.0", "14.0.0-beta.1")).toBeGreaterThan(0);
    expect(compareChangelogVersions("v13.10.0", "v13.9.9")).toBeGreaterThan(0);
  });
});

describe("全量日志过滤", () => {
  const list: ChangelogEntry[] = [
    {
      version: "13.3.0",
      date: "2026-12-16",
      groups: [
        { label: "修复", items: ["修复自动刷新问题", "修复清理路径越界"] },
        { label: "优化", items: ["优化窄窗口布局"] },
      ],
    },
    {
      version: "13.2.1",
      date: "2026-12-09",
      groups: [{ label: "新增", items: ["扩展商店入口"] }],
    },
  ];

  it("关键词匹配版本、日期和分组条目，并支持多词 AND", () => {
    expect(filterChangelogEntries(list, "清理 路径", "13.3.0")).toEqual([list[0]]);
    expect(filterChangelogEntries(list, "13.2.1", "13.3.0")).toEqual([list[1]]);
    expect(filterChangelogEntries(list, "商店 入口", "13.3.0")).toEqual([list[1]]);
    expect(filterChangelogEntries(list, "不存在", "13.3.0")).toEqual([]);
  });

  it("仅看当前版本时忽略 v 前缀并只保留对应条目", () => {
    expect(filterChangelogEntries(list, "", "v13.3.0", true)).toEqual([list[0]]);
    expect(filterChangelogEntries(list, "", "14.0.0", true)).toEqual([]);
  });
});

describe("normalizeGroups / fallbackBody", () => {
  it("过滤空组与空条目、裁剪 label；正文兜底取 body 再 description", () => {
    expect(normalizeGroups(null)).toEqual([]);
    expect(normalizeGroups({} as never)).toEqual([]);
    expect(
      normalizeGroups(
        entry({
          groups: [
            { label: " 修复 ", items: ["a", "", "b"] },
            { label: "空组", items: [] },
          ],
        })
      )
    ).toEqual([{ label: "修复", items: ["a", "b"] }]);

    expect(fallbackBody(entry({ body: " x " }))).toBe("x");
    expect(fallbackBody(entry({ description: " d " }))).toBe("d");
    expect(fallbackBody(entry({ body: "b", description: "d" }))).toBe("b");
    expect(fallbackBody(entry({ body: "   " }))).toBe("");
    expect(fallbackBody(null)).toBe("");
  });
});

describe("groupsFromPlainText", () => {
  it("有 ## 小标题时只认更新分组，非更新章节与裸链接/短条目被丢弃并去重", () => {
    const text = [
      "## 修复",
      "- 修复了 A 问题",
      "- 修复了 A 问题",
      "- 短",
      "- https://example.com",
      "## 安装",
      "- 下载安装包",
    ].join("\n");
    expect(groupsFromPlainText(text)).toEqual([{ label: "修复", items: ["修复了 A 问题"] }]);
  });

  it("无小标题时按“前缀：xxx”归类，或退化成编号列表的“更新”组", () => {
    expect(groupsFromPlainText("新增：支持主题\n修复：闪退问题")).toEqual([
      { label: "新增", items: ["支持主题"] },
      { label: "修复", items: ["闪退问题"] },
    ]);
    expect(groupsFromPlainText("1. 修复闪退\n2. 优化启动")).toEqual([
      { label: "更新", items: ["修复闪退", "优化启动"] },
    ]);
  });

  it("空输入返回空；单组条目数封顶 8", () => {
    expect(groupsFromPlainText("")).toEqual([]);
    expect(groupsFromPlainText("   \n  ")).toEqual([]);
    const many =
      "## 修复\n" + Array.from({ length: 10 }, (_, i) => `- 修复项 ${i}`).join("\n");
    expect(groupsFromPlainText(many)[0].items).toHaveLength(8);
  });
});

describe("resolveGroups", () => {
  it("结构化分组优先；否则把正文（entry.body 或 extraBody）拆成同样的分组", () => {
    expect(resolveGroups(entry({ groups: [{ label: "修复", items: ["x"] }] }))).toEqual([
      { label: "修复", items: ["x"] },
    ]);
    expect(resolveGroups(null, "## 修复\n- 修好了闪退的问题")).toEqual([
      { label: "修复", items: ["修好了闪退的问题"] },
    ]);
    expect(resolveGroups(entry({ body: "## 优化\n- 启动速度更快了" }))).toEqual([
      { label: "优化", items: ["启动速度更快了"] },
    ]);
    expect(resolveGroups(null)).toEqual([]);
  });
});
