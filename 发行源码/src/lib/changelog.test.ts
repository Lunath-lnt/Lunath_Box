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
  it("成功拉取返回数组，5 分钟内命中缓存，force 才重新请求", async () => {
    h.state.fetchBox.mockResolvedValue({ json: async () => [A] });
    const mod = await fresh();

    expect(await mod.fetchChangelog()).toEqual([A]);
    expect(await mod.fetchChangelog()).toEqual([A]);
    expect(h.state.fetchBox).toHaveBeenCalledTimes(1);
    expect(h.state.fetchBox).toHaveBeenCalledWith("changelog", "/config/changelog.json", {
      cache: "no-store",
    });

    await mod.fetchChangelog(true);
    expect(h.state.fetchBox).toHaveBeenCalledTimes(2);
  });

  it("fetchBox 返回 null 或非数组都得到空数组", async () => {
    h.state.fetchBox.mockResolvedValue(null);
    let mod = await fresh();
    expect(await mod.fetchChangelog()).toEqual([]);

    h.state.fetchBox.mockResolvedValue({ json: async () => ({ nope: 1 }) });
    mod = await fresh();
    expect(await mod.fetchChangelog()).toEqual([]);
  });

  it("服务器给空数组时不回写缓存，返回旧缓存", async () => {
    h.state.fetchBox.mockResolvedValue({ json: async () => [A] });
    const mod = await fresh();
    expect(await mod.fetchChangelog()).toEqual([A]);

    h.state.fetchBox.mockResolvedValue({ json: async () => [] });
    expect(await mod.fetchChangelog(true)).toEqual([A]);
  });

  it("请求抛错 / json 解析抛错时回退缓存或空数组", async () => {
    h.state.fetchBox.mockRejectedValue(new Error("net"));
    let mod = await fresh();
    expect(await mod.fetchChangelog()).toEqual([]);

    h.state.fetchBox.mockResolvedValue({ json: async () => [A] });
    mod = await fresh();
    await mod.fetchChangelog();
    h.state.fetchBox.mockRejectedValue(new Error("net"));
    expect(await mod.fetchChangelog(true)).toEqual([A]);

    h.state.fetchBox.mockResolvedValue({
      json: async () => {
        throw new Error("bad json");
      },
    });
    mod = await fresh();
    expect(await mod.fetchChangelog()).toEqual([]);
  });
});

describe("fetchChangelogForVersion", () => {
  it("忽略 v 前缀与大小写；找不到回退最新一条；空列表返回 null", async () => {
    const list = [
      { version: "2.0.0", date: "b" },
      { version: "1.5.0", date: "a" },
    ];
    h.state.fetchBox.mockResolvedValue({ json: async () => list });
    let mod = await fresh();

    expect(await mod.fetchChangelogForVersion("v2.0.0")).toEqual(list[0]);
    expect(await mod.fetchChangelogForVersion("V1.5.0")).toEqual(list[1]);
    expect(await mod.fetchChangelogForVersion("9.9.9")).toEqual(list[0]);
    expect(await mod.fetchChangelogForVersion("")).toEqual(list[0]);

    h.state.fetchBox.mockResolvedValue({ json: async () => [] });
    mod = await fresh();
    expect(await mod.fetchChangelogForVersion("1.0.0")).toBeNull();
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