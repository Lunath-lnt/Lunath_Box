import { describe, it, expect } from "vitest";
import { splitLinkTokens, linkifyText } from "./linkify";

function links(text: string): string[] {
  return splitLinkTokens(text)
    .filter((t) => t.kind === "link")
    .map((t) => t.value);
}

function texts(text: string): string[] {
  return splitLinkTokens(text)
    .filter((t) => t.kind === "text")
    .map((t) => t.value);
}

describe("splitLinkTokens — 中文紧跟域名", () => {
  it("域名后紧跟中文时只识别域名，中文全部落在普通文本里", () => {
    const tokens = splitLinkTokens("www.a.com的请求");
    expect(tokens).toEqual([
      { kind: "link", value: "www.a.com" },
      { kind: "text", value: "的请求" },
    ]);
    expect(links("www.a.com的请求")).toEqual(["www.a.com"]);
  });
});

describe("splitLinkTokens — 全角括号包裹", () => {
  it("链接内不含全角右括号，括号留在普通文本", () => {
    expect(links("（https://a.com）")).toEqual(["https://a.com"]);
    expect(texts("（https://a.com）")).toEqual(["（", "）"]);
  });
});

describe("splitLinkTokens — 句末中文句号", () => {
  it("链接不含句末中文句号", () => {
    const tokens = splitLinkTokens("请访问 https://a.com。");
    expect(links("请访问 https://a.com。")).toEqual(["https://a.com"]);
    expect(texts("请访问 https://a.com。")).toEqual(["请访问 ", "。"]);
    expect(tokens.find((t) => t.kind === "link")?.value).toBe("https://a.com");
  });
});

describe("splitLinkTokens — 版本号不误判", () => {
  it("13.2.1 这种版本号不被识别为链接", () => {
    expect(links("当前版本 13.2.1，发布于 13.2.0")).toEqual([]);
    expect(splitLinkTokens("13.2.1")).toEqual([{ kind: "text", value: "13.2.1" }]);
  });
});

describe("splitLinkTokens — 真实公告文案", () => {
  const announcement =
    "域名再次变更：原www.lunath.top的请求将会路由至box.lunath.cn，旧程序仍然可用";

  it("切出 2 条链接 + 3 段普通文本，中文不被吞进链接", () => {
    const tokens = splitLinkTokens(announcement);
    expect(links(announcement)).toEqual(["www.lunath.top", "box.lunath.cn"]);
    expect(texts(announcement)).toEqual([
      "域名再次变更：原",
      "的请求将会路由至",
      "，旧程序仍然可用",
    ]);
    expect(tokens.filter((t) => t.kind === "link")).toHaveLength(2);
    expect(tokens.filter((t) => t.kind === "text")).toHaveLength(3);
  });

  it("linkifyText 产出的节点数组与 token 序列一致（2 链接 + 3 文本）", () => {
    const nodes = linkifyText(announcement);
    const nodeKinds = nodes.map((n) =>
      typeof n === "string" ? "text" : "link",
    );
    expect(nodeKinds).toEqual(["text", "link", "text", "link", "text"]);
  });
});
