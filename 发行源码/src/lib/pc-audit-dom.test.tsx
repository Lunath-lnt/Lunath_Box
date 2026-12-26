import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QRCodeSVG } from "qrcode.react";
import { buildLanPairPayload, parseLanPairPayload } from "./lan-transfer";

describe("局域网配对二维码真实矩阵渲染", () => {
  it("QRCodeSVG 输出真实 SVG 矩阵 <path> 图形（非纯文本占位），payload 可解析", () => {
    const payload = buildLanPairPayload({ code: "K7M2Q9XA", host: "192.168.31.88", port: 52712, name: "桌面主机" });
    const svg = renderToStaticMarkup(React.createElement(QRCodeSVG, { value: payload, size: 160, level: "M" }));
    expect(svg).toContain("<svg");
    expect(svg).toContain("<path");
    // 真实 QR 矩阵 path 包含大量模块矩形指令（M...h...v...h...z），长度远大于短占位符
    const pathMatches: string[] = svg.match(/ d="[^"]+"/g) || [];
    expect(pathMatches.length).toBeGreaterThanOrEqual(1);
    const totalPathLen = pathMatches.reduce((acc: number, s: string) => acc + s.length, 0);
    expect(totalPathLen).toBeGreaterThan(1000);

    // 不同配对码 -> 不同二维码矩阵图形
    const payload2 = buildLanPairPayload({ code: "Z9X8C7V6", host: "192.168.31.99", port: 52713 });
    const svg2 = renderToStaticMarkup(React.createElement(QRCodeSVG, { value: payload2, size: 160, level: "M" }));
    expect(svg2).not.toBe(svg);
    expect(parseLanPairPayload(payload)?.host).toBe("192.168.31.88");
  });
});
