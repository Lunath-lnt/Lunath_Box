import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AURORA_DRAG,
  loupeStageOffset,
  nearestDragSlot,
  placeAuroraLoupe,
  type AuroraDragSlot,
} from "@/lib/aurora-drag";
import { UI_Z } from "@/lib/ui-layers";

const shell = readFileSync(resolve(process.cwd(), "src/components/ui/shells/aurora-shell.tsx"), "utf8");
const home = readFileSync(resolve(process.cwd(), "src/pages/HomePage.tsx"), "utf8");
const homeComponent = readFileSync(resolve(process.cwd(), "src/components/home/aurora-home.tsx"), "utf8");
const noticePage = readFileSync(resolve(process.cwd(), "src/pages/NoticeCenterPage.tsx"), "utf8");
const hardwarePage = readFileSync(resolve(process.cwd(), "src/pages/HardwarePage.tsx"), "utf8");
const navConfig = readFileSync(resolve(process.cwd(), "src/config/nav-items.ts"), "utf8");
const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");

describe("Aurora 侧栏与性能回归契约", () => {
  it("侧栏支持长按拖动、液态玻璃放大胶囊与松手跳转", () => {
    expect(shell).toContain("AURORA_DRAG.longPressMs");
    expect(shell).toContain("beginDrag");
    expect(shell).toContain("data-pressing={pressingPath");
    expect(shell).toContain("data-drop={isDropTarget");
    expect(shell).toContain("createPortal(");
    expect(shell).toContain("lunath-aurora-loupe-stage");
    expect(shell).toContain("data-target={drag.target}");
    expect(shell).toContain("navigate(activeDrag.target)");
    expect(shell).toContain("Math.hypot");
    expect(shell).toContain("nearestDragSlot(slots, startY - railRect.top)");
    expect(shell).toContain("nearestDragSlot(meta.slots, event.clientY - meta.railTop)");
    expect(shell).toContain("beginDragRef.current(press.path, event.clientY, press.pointerId)");
    expect(shell).not.toContain("lunath-aurora-drag-pill");
  });

  it("侧轨使用完整半透明液态玻璃，胶囊放大窗口复用同一玻璃语言", () => {
    expect(css).toMatch(/\.lunath-aurora-rail\s*\{[\s\S]*backdrop-filter:\s*blur\(30px\)\s*saturate\(1\.72\)/);
    expect(css).toMatch(/\.lunath-aurora-rail\s*\{[\s\S]*background-color:\s*rgba\(242,\s*249,\s*255,\s*0\.2\)/);
    expect(shell).toContain('data-liquid-glass="1"');
    expect(css).toMatch(/\.lunath-aurora-loupe\s*\{[\s\S]*backdrop-filter:\s*blur\(28px\)\s*saturate\(1\.9\)/);
    expect(css).toMatch(/\.lunath-aurora-loupe-stage\s*\{[\s\S]*transform-origin:\s*0 0/);
    expect(css).toContain(".lunath-aurora-loupe-row[data-target=\"1\"]");
    expect(css).toContain('.lunath-aurora-navitem[data-drop="1"]');
    expect(css).toContain("@keyframes aurora-loupe-in");
    expect(css).toContain("@keyframes aurora-press-charge");
  });

  it("Aurora 动效使用全局动效变量，固定玻璃规则不依赖玻璃设置", () => {
    expect(css).toMatch(/\.lunath-aurora-navitem[\s\S]*var\(--lb-motion-fast\)/);
    expect(css).toMatch(/\.lunath-aurora-action[\s\S]*var\(--lb-motion-fast\)/);
    expect(css).not.toContain("transform 160ms var(--lb-motion-ease)");
  });

  it("首页采用实用平铺布局、去除底部折叠快捷内容，公告独立成页并美化硬件卡片质感", () => {
    // 保留的 Aurora 监控组件自身的采样门控契约不受影响
    expect(homeComponent).toContain('useSamplingDemand("monitor", active)');
    expect(homeComponent).toContain("startRecurringAuroraTask");
    // 首页仅激活时挂载，避免切走后台空转
    expect(home).toContain("if (!homeActive) return <Box pt={1} />");
    // 首页直接平铺实用功能并提供公告页入口，彻底去掉折叠区状态与底部折叠容器
    expect(home).toContain("<GameLauncher />");
    expect(home).toContain('navigate("/notice")');
    expect(home).toContain('data-testid="aurora-clean-home"');
    expect(home).not.toContain("auroraExtraExpanded");
    expect(home).not.toContain("extraContent={extraContent}");
    expect(home).not.toContain("auroraHome.collapseExtra");
    // 公告独立成页并归类收纳原折叠区卡片（完整公告正文 + 更新日志 + 原有开关卡片）
    expect(navConfig).toContain('path: "/notice"');
    expect(noticePage).toContain("get_announcements");
    expect(noticePage).toContain("<ChangelogGroups");
    expect(noticePage).toContain("<TodayPopularity />");
    expect(noticePage).toContain("<RandomQuote />");
    expect(noticePage).toContain("<FeedbackCard />");
    // 硬件页外壳统一升级为 Aurora 玻璃质感卡片
    expect(hardwarePage).toContain("lunath-hw-glass-card");
    expect(hardwarePage).toContain("<HwGlassCard");
  });

  it("长按几何：最近槽位、边界钳制与胶囊内放大偏移可独立计算", () => {
    const slots: AuroraDragSlot[] = [
      { path: "/", top: 16, height: 48, center: 40 },
      { path: "/hardware", top: 72, height: 48, center: 96 },
      { path: "/settings", top: 128, height: 48, center: 152 },
    ];
    expect(nearestDragSlot(slots, -100)?.path).toBe("/");
    expect(nearestDragSlot(slots, 71)?.path).toBe("/hardware");
    expect(nearestDragSlot(slots, 999)?.path).toBe("/settings");
    expect(loupeStageOffset(slots, "/hardware")).toBeCloseTo(35 - 96 * 1.34, 6);
    expect(loupeStageOffset(slots, "/missing")).toBe(0);
    expect(placeAuroraLoupe({ railRight: 170, pointerY: 4, viewportWidth: 1000, viewportHeight: 640 }))
      .toEqual({ left: 180, top: 12 });
    expect(placeAuroraLoupe({ railRight: 980, pointerY: 638, viewportWidth: 1000, viewportHeight: 640 }))
      .toEqual({ left: 1000 - AURORA_DRAG.lensWidth - 12, top: 640 - AURORA_DRAG.lensHeight - 12 });
  });

  it("拖动预览位于工作区之上、灵动岛之下", () => {
    expect(UI_Z.dragPreview).toBeGreaterThan(UI_Z.searchPopover);
    expect(UI_Z.dragPreview).toBeLessThan(UI_Z.dynamicIsland);
  });
});
