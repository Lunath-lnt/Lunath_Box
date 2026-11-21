import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

// update-checker 依赖 @/lib/site 的 fetchBox/boxUrl（网络）。整体 mock，不真联网。
vi.mock("@/lib/site", () => ({
  boxUrl: (path: string) => "https://lunath.top:8445" + path,
  fetchBox: vi.fn(),
}));

import { fetchBox } from "@/lib/site";
import { invoke } from "@tauri-apps/api/core";
import {
  compareVersions,
  fetchLatestRelease,
  fetchAllReleases,
  fetchReleaseByTag,
  type ReleaseInfo,
} from "./update-checker";

const fetchBoxMock = vi.mocked(fetchBox);
const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  vi.unstubAllGlobals();
  fetchBoxMock.mockReset();
  invokeMock.mockReset();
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

  it("JSON 解析错误保留为检查失败，不伪装成无数据", async () => {
    fetchBoxMock.mockResolvedValue({
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(fetchLatestRelease()).rejects.toThrow("bad json");
  });

  it.each([
    ["空响应", null],
    ["缺少名称", { tag_name: "v13.0.1", assets: [] }],
    ["负数资产大小", {
      tag_name: "v13.0.1", name: "13.0.1", body: "", published_at: "2026-11-18",
      assets: [{ name: "Lunath.exe", browser_download_url: "https://example.com/Lunath.exe", size: -1 }],
    }],
    ["非 HTTPS 资产", {
      tag_name: "v13.0.1", name: "13.0.1", body: "", published_at: "2026-11-18",
      assets: [{ name: "Lunath.exe", browser_download_url: "http://example.com/Lunath.exe", size: 1 }],
    }],
    ["跨目录文件名", {
      tag_name: "v13.0.1", name: "13.0.1", body: "", published_at: "2026-11-18",
      assets: [{ name: "../Lunath.exe", browser_download_url: "https://example.com/Lunath.exe", size: 1 }],
    }],
    ["无效 SHA-256", {
      tag_name: "v13.0.1", name: "13.0.1", body: "", published_at: "2026-11-18",
      assets: [{ name: "Lunath.exe", browser_download_url: "https://example.com/Lunath.exe", size: 1, sha256: "bad" }],
    }],
  ])("拒绝无效发行数据：%s", async (_label, data) => {
    fetchBoxMock.mockResolvedValue({ json: async () => data } as unknown as Response);
    await expect(fetchLatestRelease()).rejects.toThrow("更新接口返回了无效发行数据");
  });
});

describe("桌面端原生更新通道", () => {
  const release = {
    tag_name: "v13.0.2",
    name: "13.0.2",
    body: "修复更新",
    assets: [],
    published_at: "2026-11-19",
  };

  it("桌面端只调用固定原生接口，不再依赖 WebView fetch", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    invokeMock.mockResolvedValue(JSON.stringify(release));
    await expect(fetchLatestRelease()).resolves.toMatchObject({ tag_name: "v13.0.2" });
    expect(invokeMock).toHaveBeenCalledWith("fetch_update_api", { path: "/api/releases/latest" });
    expect(fetchBoxMock).not.toHaveBeenCalled();
  });

  it("原生请求失败时给出可读错误，不伪装成已是最新", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    invokeMock.mockRejectedValue(new Error("HTTP 403"));
    await expect(fetchLatestRelease()).rejects.toThrow("无法连接更新服务器，请检查网络后重试");
  });
});

describe("fetchAllReleases", () => {
  it("数组结果逐条补 html_url", async () => {
    fetchBoxMock.mockResolvedValue({
      json: async () => [
        { tag_name: "v1.0.0", name: "1.0.0", body: "", assets: [], published_at: "", html_url: "old" },
        { tag_name: "v1.0.1", name: "1.0.1", body: "", assets: [], published_at: "", html_url: "old" },
      ],
    } as unknown as Response);
    const list = await fetchAllReleases();
    expect(fetchBoxMock).toHaveBeenCalledWith("update", "/api/releases");
    expect(list).toHaveLength(2);
    expect(list[0].html_url).toBe("https://lunath.top:8445/releases/tag/v1.0.0");
    expect(list[1].html_url).toBe("https://lunath.top:8445/releases/tag/v1.0.1");
  });

  it("非数组结果保留为接口错误，网络失败才返回空数组", async () => {
    fetchBoxMock.mockResolvedValue({ json: async () => "nope" } as unknown as Response);
    await expect(fetchAllReleases()).rejects.toThrow("无效发行列表");
    fetchBoxMock.mockResolvedValue(null);
    expect(await fetchAllReleases()).toEqual([]);
  });
});

describe("fetchReleaseByTag", () => {
  it("tag 片段做 URI 编码并指向 release 页", async () => {
    fetchBoxMock.mockResolvedValue({
      json: async () => ({ tag_name: "v1.0.0+build 1", name: "1.0.0", body: "", assets: [], published_at: "" }) as unknown as ReleaseInfo,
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