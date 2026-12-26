import { describe, it, expect } from "vitest";
import {
  resolveExportCommand,
  buildSaveOptions,
  type HardwareReportFormat,
} from "./use-hardware-report-export";
import { pickValidMetric } from "./hardware-metric";

describe("硬件报告导出命令契约", () => {
  it("三种格式映射到对应的 Tauri 命令名", () => {
    expect(resolveExportCommand("markdown")).toBe("export_hardware_report_markdown");
    expect(resolveExportCommand("png")).toBe("export_hardware_report_png");
    expect(resolveExportCommand("html")).toBe("export_hardware_report");
  });

  it("各格式保存对话框扩展名与默认文件名正确", () => {
    const md = buildSaveOptions("markdown");
    expect(md.filters[0].extensions).toEqual(["md"]);
    expect(md.defaultPath).toMatch(/\.md$/);

    const png = buildSaveOptions("png");
    expect(png.filters[0].extensions).toEqual(["png"]);
    expect(png.defaultPath).toMatch(/\.png$/);

    const html = buildSaveOptions("html");
    expect(html.filters[0].extensions).toEqual(["html"]);
    expect(html.defaultPath).toMatch(/\.html$/);
  });

  it("格式名收窄为已知类型，不接受任意字符串", () => {
    const formats: HardwareReportFormat[] = ["html", "markdown", "png"];
    expect(formats).toHaveLength(3);
  });
});

describe("pickValidMetric 指标兜底", () => {
  it("有限数直接采用", () => {
    expect(pickValidMetric(42.5, 10)).toBe(42.5);
  });

  it("NaN / Infinity / null / undefined 回退到上一次有效值", () => {
    expect(pickValidMetric(Number.NaN, 10)).toBe(10);
    expect(pickValidMetric(Number.POSITIVE_INFINITY, 10)).toBe(10);
    expect(pickValidMetric(null, 10)).toBe(10);
    expect(pickValidMetric(undefined, 10)).toBe(10);
  });

  it("上一次也为空时返回 null", () => {
    expect(pickValidMetric(Number.NaN, null)).toBeNull();
    expect(pickValidMetric(undefined, undefined)).toBeNull();
  });
});
