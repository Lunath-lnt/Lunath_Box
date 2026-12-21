import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "src/pages/CloudDrivePage.tsx"), "utf8");

describe("云盘直链页面结构回归", () => {
  it("活跃列表与回收站分离，并提供永久删除二次确认", () => {
    expect(source).toContain("partitionCloudLinks(items)");
    expect(source).toContain("recycleBinTitle");
    expect(source).toContain("AlertDialog");
    expect(source).toContain("(id) => purgeLink(id)");
    expect(source).toContain("visibleTrashLinks.map");
    expect(source).toContain("visibleActiveLinks.map");
  });

  it("关键操作具备可访问标签、错误反馈与加载态", () => {
    expect(source).toContain('role="alert"');
    expect(source).toContain('aria-pressed={selected}');
    expect(source).toContain("aria-label={`${tx(\"purgeNow\"");
    expect(source).toContain("isLoading={deletingId === item.id}");
    expect(source).toContain("isLoading={Boolean(purgeBusyId)}");
    expect(source).toContain("useAdaptiveTextColor()");
    expect(source).toContain("textShadow={adaptiveTitle.shadow}");
  });

  it("解析入口会先清洗文本、自动识别通道并校验未知链接", () => {
    expect(source).toContain("analyzeShareText(shareUrl)");
    expect(source).toContain("unsupportedLink");
    expect(source).toContain("provider: parsed.provider");
    expect(source).toContain("onPaste={handleSharePaste}");
    expect(source).toContain("setShareUrl(parsed.url)");
  });

  it("直链库支持检索、通道过滤、排序和串行批量管理", () => {
    expect(source).toContain("filterAndSortCloudLinks(activeLinks");
    expect(source).toContain("filterAndSortCloudLinks(trashLinks");
    expect(source).toContain("batchMoveToTrash");
    expect(source).toContain("batchPurgeNow");
    expect(source).toContain("runSequentialLinkBatch");
    expect(source).toContain("toggleVisible(visibleActiveLinks");
  });

  it("筛选与排序全部使用内置 CustomSelect，不再出现浏览器原生 Select", () => {
    expect(source).toContain("<CustomSelect");
    expect(source).not.toMatch(/<Select\b/);
    expect(source).not.toMatch(/<option\b/);
    expect(source).not.toContain("  Select,\n");
  });

  it("页面可读取服务端版本、延迟、聚合状态与永久删除能力", () => {
    expect(source).toContain("getServerStatus()");
    expect(source).toContain("serverStatus && !serverStatus.capabilities.permanentDelete");
    expect(source).toContain("serverAggregate");
    expect(source).toContain("serverPermanentUnavailableHint");
  });
});
