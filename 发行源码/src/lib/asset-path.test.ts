import { describe, it, expect, vi, afterEach } from "vitest";

// asset-path 在模块顶层把 import.meta.env.BASE_URL 固化成常量，因此换 base 必须
// stubEnv 后 vi.resetModules() 重新 import，才能拿到不同的模块实例（与 demo-mock.test 同法）。
// 覆盖：空路径、绝对/相对路径、各协议直通（大小写）、根 base 与子目录 base、无尾斜杠 base、空 base 回退。

async function importWithBase(base: string) {
  vi.resetModules();
  vi.stubEnv("BASE_URL", base);
  return await import("./asset-path");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("asset（BASE_URL = '/'，桌面端 Tauri 形态）", () => {
  it("根绝对路径去前导斜杠后拼回根，不产生双斜杠", async () => {
    const { asset, BASE_URL } = await importWithBase("/");
    expect(BASE_URL).toBe("/");
    expect(asset("/wallpapers/a.mp4")).toBe("/wallpapers/a.mp4");
    expect(asset("/logo.png")).toBe("/logo.png");
  });

  it("相对路径直接拼到 base 后", async () => {
    const { asset } = await importWithBase("/");
    expect(asset("wallpapers/a.mp4")).toBe("/wallpapers/a.mp4");
  });

  it("空字符串原样返回（不拼出裸 base）", async () => {
    const { asset } = await importWithBase("/");
    expect(asset("")).toBe("");
  });

  it("http/https/data/blob/file 五种协议直通不改写（大小写不敏感）", async () => {
    const { asset } = await importWithBase("/");
    for (const p of [
      "https://cdn.example.com/a.png",
      "http://cdn.example.com/a.png",
      "data:image/png;base64,AAAA",
      "blob:null/1234",
      "file:///C:/a.png",
      "HTTPS://CDN.EXAMPLE.COM/a.png",
      "Data:image/png;base64,AAAA",
    ]) {
      expect(asset(p)).toBe(p);
    }
  });

  it("貌似协议但不是协议的路径照常拼接（不误判直通）", async () => {
    const { asset } = await importWithBase("/");
    expect(asset("http-icons/x.png")).toBe("/http-icons/x.png");
    expect(asset("/data.json")).toBe("/data.json");
    expect(asset("database.png")).toBe("/database.png");
  });
});

describe("asset（BASE_URL = '/demo/'，演示站形态）", () => {
  it("绝对与相对路径都落在 /demo/ 前缀下", async () => {
    const { asset, BASE_URL } = await importWithBase("/demo/");
    expect(BASE_URL).toBe("/demo/");
    expect(asset("/platform/qq.svg")).toBe("/demo/platform/qq.svg");
    expect(asset("platform/qq.svg")).toBe("/demo/platform/qq.svg");
  });

  it("直通协议在演示站下同样不加前缀", async () => {
    const { asset } = await importWithBase("/demo/");
    expect(asset("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
  });

  it("空字符串在子目录 base 下也原样返回", async () => {
    const { asset } = await importWithBase("/demo/");
    expect(asset("")).toBe("");
  });
});

describe("asset（base 形态边界）", () => {
  it("base 不带尾斜杠时补一个斜杠，不产生双斜杠也不粘连", async () => {
    const { asset, BASE_URL } = await importWithBase("/demo");
    expect(BASE_URL).toBe("/demo");
    expect(asset("/a.png")).toBe("/demo/a.png");
    expect(asset("a.png")).toBe("/demo/a.png");
  });

  it("BASE_URL 为空串时回退 '/'（import.meta.env.BASE_URL || '/' 分支）", async () => {
    const { asset, BASE_URL } = await importWithBase("");
    expect(BASE_URL).toBe("/");
    expect(asset("/a.png")).toBe("/a.png");
    expect(asset("a.png")).toBe("/a.png");
  });

  it("多段子目录 base 正常拼接", async () => {
    const { asset } = await importWithBase("/x/y/");
    expect(asset("/a.png")).toBe("/x/y/a.png");
  });

  it("协议相对地址（//host/path）任何 base 下都原样直通，不再拼出双斜杠", async () => {
    // 修复前：只剥一个前导斜杠，子目录 base 下拼出 "/demo//cdn…"（双斜杠 → 404）。
    // 修复后：协议相对地址是完整 URL 引用，直接透传，任何 base 都不改写。
    const root = await importWithBase("/");
    expect(root.asset("//cdn.example.com/a.png")).toBe("//cdn.example.com/a.png");

    const demo = await importWithBase("/demo/");
    expect(demo.asset("//cdn.example.com/a.png")).toBe("//cdn.example.com/a.png");
  });

  it("base 自带重复/尾斜杠（/demo//）不把双斜杠带进结果", async () => {
    const { asset } = await importWithBase("/demo//");
    expect(asset("/a.png")).toBe("/demo/a.png");
    expect(asset("a.png")).toBe("/demo/a.png");
  });

  it("路径内重复斜杠被压平（/wall//a.png、///a.png）", async () => {
    const demo = await importWithBase("/demo/");
    expect(demo.asset("/wall//a.png")).toBe("/demo/wall/a.png");
    expect(demo.asset("///a.png")).toBe("/demo/a.png");

    const root = await importWithBase("/");
    expect(root.asset("///a.png")).toBe("/a.png");
    expect(root.asset("wall//a.png")).toBe("/wall/a.png");
  });
});
