import { describe, it, expect, vi, beforeEach } from "vitest";

// update-checker 依赖 @/lib/site 的 fetchBox/boxUrl（网络）。整体 mock，不真联网。
vi.mock("@/lib/site", () => ({
  boxUrl: (path: string) => "https://lunath.top:8445" + path,
  fetchBox: vi.fn(),
}));

import { fetchBox } from "@/lib/site";
import {
  compareVersions,
  fetchLatestRelease,
  fetchAllReleases,
  fetchReleaseByTag,
  type ReleaseInfo,
} from "./update-checker";

const fetchBoxMock = vi.mocked(fetchBox);

beforeEach(() => {
  fetchBoxMock.mockReset();
});

describe("compareVersions（版本比较 / 更新判定）", () => {
  it("更高版本返回 true（各段）", () => {
    expect(compareVersions("1.0.0", "1.0.1")).toBe(true);
    expect(compareVersions("1.0.0", "1.1.0")).toBe(true);
    expect(compareVersions("1.0.0", "2.0.0")).toBe(true);
  });

  it("相等或当前更高返回 false", () => {
    expect(compareVersions("1.2.3", "1.2.3")).toBe(false);
    expect(compareVersions("1.0.1", "1.0.0")).toBe(false);
    expect(compareVersions("2.0.0", "1.9.9")).toBe(false);
  });

  it("剥离 v 前缀后再比较", () => {
    expect(compareVersions("v12.6.4", "v12.6.5")).toBe(true);
    expect(compareVersions("v12.6.4", "12.6.5")).toBe(true);
    expect(compareVersions("v12.6.4", "v12.6.4")).toBe(false);
  });

  it("段数不同按缺省 0 补齐", () => {
    expect(compareVersions("1.0", "1.0.1")).toBe(true);
    expect(compareVersions("1.0.1", "1.0")).toBe(false);
    expect(compareVersions("1.2", "1.2.0")).toBe(false);
  });

  it("按数值而非字典序比较（1.9 < 1.10）", () => {
    expect(compareVersions("1.9.0", "1.10.0")).toBe(true);
    expect(compareVersions("1.10.0", "1.9.0")).toBe(false);
  });

  it("前导零按数值处理", () => {
    expect(compareVersions("1.02.0", "1.10.0")).toBe(true);
  });

  it("回归：非数字后缀（预发布标记）按主段数字比较", () => {
    // 旧实现 Number("1-beta") === NaN 使全部比较恒为 false，带 -beta/-rc 的 tag 永远判不出更新
    expect(compareVersions("1.0.0", "1.0.1-beta")).toBe(true);
    expect(compareVersions("1.0.0", "2.0.0-rc1")).toBe(true);
    expect(compareVersions("1.0.0", "1.0.0-beta")).toBe(false);
    expect(compareVersions("1.6.4", "12.6.5")).toBe(true);
  });
});

describe("fetchLatestRelease", () => {
  it("拉取最新发布并把 html_url 指向官网 release 页", async () => {
    fetchBoxMock.mockResolvedValue({
      json: async () =>
        ({
          tag_name: "v12.6.5",
          name: "12.6.5",
          body: "notes",
          assets: [],
          published_at: "2026-10-01T00:00:00Z",
          html_url: "应被覆盖",
        }) as unknown as ReleaseInfo,
    } as unknown as Response);

    const r = await fetchLatestRelease();
    expect(fetchBoxMock).toHaveBeenCalledWith("update", "/api/releases/latest");
    expect(r!.tag_name).toBe("v12.6.5");
    expect(r!.html_url).toBe("https://lunath.top:8445/releases/tag/v12.6.5");
  });

  it("fetchBox 返回 null（全部基址失败）时返回 null", async () => {
    fetchBoxMock.mockResolvedValue(null);
    expect(await fetchLatestRelease()).toBeNull();
  });

  it("json() 抛错时被吞并返回 null", async () => {
    fetchBoxMock.mockResolvedValue({
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    expect(await fetchLatestRelease()).toBeNull();
  });
});

describe("fetchAllReleases", () => {
  it("数组结果逐条补 html_url", async () => {
    fetchBoxMock.mockResolvedValue({
      json: async () => [
        { tag_name: "v1.0.0", html_url: "old" },
        { tag_name: "v1.0.1", html_url: "old" },
      ],
    } as unknown as Response);
    const list = await fetchAllReleases();
    expect(fetchBoxMock).toHaveBeenCalledWith("update", "/api/releases");
    expect(list).toHaveLength(2);
    expect(list[0].html_url).toBe("https://lunath.top:8445/releases/tag/v1.0.0");
    expect(list[1].html_url).toBe("https://lunath.top:8445/releases/tag/v1.0.1");
  });

  it("非数组结果或 fetchBox 为 null 时返回空数组", async () => {
    fetchBoxMock.mockResolvedValue({ json: async () => "nope" } as unknown as Response);
    expect(await fetchAllReleases()).toEqual([]);
    fetchBoxMock.mockResolvedValue(null);
    expect(await fetchAllReleases()).toEqual([]);
  });
});

describe("fetchReleaseByTag", () => {
  it("tag 片段做 URI 编码并指向 release 页", async () => {
    fetchBoxMock.mockResolvedValue({
      json: async () => ({ tag_name: "v1.0.0+build 1" }) as unknown as ReleaseInfo,
    } as unknown as Response);
    const r = await fetchReleaseByTag("v1.0.0+build 1");
    expect(fetchBoxMock).toHaveBeenCalledWith(
      "update",
      "/api/releases/tags/v1.0.0%2Bbuild%201"
    );
    expect(r!.html_url).toBe(
      "https://lunath.top:8445/releases/tag/" + encodeURIComponent("v1.0.0+build 1")
    );
  });

  it("fetchBox 为 null 时返回 null", async () => {
    fetchBoxMock.mockResolvedValue(null);
    expect(await fetchReleaseByTag("v1.0.0")).toBeNull();
  });
});