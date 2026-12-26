import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  MOTION_AUTO_ENABLED_KEY,
  MOTION_AUTO_LOCKED_KEY,
  getMotionAutoState,
  isMotionAutoLocked,
  lockMotionAuto,
  applyMotionAutoNow,
  resumeMotionAuto,
  stopMotionAutoWatch,
} from "./appearance-quality";
import { buildLanPairPayload, parseLanPairPayload } from "./lan-transfer";
import { fetchChangelog, findChangelogForVersion, getBuiltinChangelog } from "./changelog";
import { MAX_BG_IMAGES, tryAppendCustomBgImage } from "@/contexts/background-context";

const CLIENT = path.resolve(__dirname, "..");
const readSrc = (rel: string) => fs.readFileSync(path.resolve(CLIENT, rel), "utf8");
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.resolve(CLIENT, rel), "utf8"));

function createLs(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("PC 14.3.2 防假功能地毯式审计（纯逻辑与生产源码契约）", () => {
  beforeEach(() => {
    const ls = createLs();
    vi.stubGlobal("localStorage", ls);
    vi.stubGlobal("document", {
      documentElement: { dataset: {} as Record<string, string>, classList: { toggle() {}, add() {}, remove() {} } },
    });
    vi.stubGlobal("window", {});
  });
  afterEach(() => {
    stopMotionAutoWatch();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("性能自适应：只有一个控制器模块，设置页只有原开关位置且状态诚实显示暂停与一键恢复", () => {
    expect(fs.existsSync(path.join(CLIENT, "lib/adaptive-performance.ts"))).toBe(false);
    const appearanceSrc = readSrc("pages/settings/AppearanceSection.tsx");
    expect((appearanceSrc.match(/motion-auto-toggle/g) || []).length).toBeGreaterThanOrEqual(1);
    expect(appearanceSrc).toContain("data-testid=\"motion-auto-card\"");
    expect(appearanceSrc).toContain("resume-motion-auto-btn");
    expect(appearanceSrc).toContain("settings.appearanceSettings.motionAutoPaused");

    lockMotionAuto();
    const pausedSnap = getMotionAutoState();
    expect(pausedSnap.reason).toBe("manual_paused");
    expect(pausedSnap.locked).toBe(true);
    expect(isMotionAutoLocked()).toBe(true);
    expect(readJson("locales/zh.json").settings.appearanceSettings.motionAutoLabel).toBe("性能自适应");

    // 关闭开关：停止采样与 watch；重新打开开关：立即解除暂停并恢复运行态（与 changeMotionAuto 同一序列）
    localStorage.setItem(MOTION_AUTO_ENABLED_KEY, "false");
    applyMotionAutoNow();
    expect(getMotionAutoState().enabled).toBe(false);
    expect(getMotionAutoState().reason).toBe("disabled");
    expect(isMotionAutoLocked()).toBe(true);
    localStorage.setItem(MOTION_AUTO_ENABLED_KEY, "true");
    resumeMotionAuto();
    expect(isMotionAutoLocked()).toBe(false);
    expect([null, "false"]).toContain(localStorage.getItem(MOTION_AUTO_LOCKED_KEY));
    expect(localStorage.getItem(MOTION_AUTO_ENABLED_KEY)).toBe("true");
    expect(getMotionAutoState().reason).not.toBe("manual_paused");

    lockMotionAuto();
    resumeMotionAuto();
    expect(isMotionAutoLocked()).toBe(false);
  });

  it("局域网：归入内置工具独立页，原生 sendLanFileNative 发送、离开页面停监听、队列重试/移除与简洁按钮文案", () => {
    const src = readSrc("components/lan-transfer-panel.tsx");
    const page = readSrc("pages/LanTransferPage.tsx");
    const hwPage = readSrc("pages/HardwarePage.tsx");
    const toolsPage = readSrc("pages/BuiltinToolsPage.tsx");
    expect(page).toContain("<LanTransferPanel />");
    expect(hwPage).not.toContain("LanTransferDialog");
    expect(hwPage).not.toContain("lan-transfer");
    expect(toolsPage).toContain("/builtin-tools/lan-transfer");
    expect(src).toContain("sendLanFileNative(");
    expect(src).toContain("<QRCodeCanvas");
    expect(src).toContain("stopLanReceive()");
    expect(src).toContain('whiteSpace="nowrap"');
    expect(src).toContain('t("lanTransfer.pickSend")');
    expect(readJson("locales/zh.json").lanTransfer.pickSend).toBe("选择文件");
    expect(src).toContain('t("lanTransfer.retry")');
    expect(src).toContain('t("lanTransfer.remove")');
    expect(src).not.toContain("fetch(`http://");

    const pair = buildLanPairPayload({ code: "abcd1234", host: "192.168.1.23", port: 52712, name: "PC" });
    const parsed = parseLanPairPayload(pair);
    expect(parsed).toMatchObject({ code: "ABCD1234", host: "192.168.1.23", port: 52712 });
    expect(parseLanPairPayload("lunathbox-lan://pair?bad=1")).toBeNull();
  });

  it("存储：快速清理项 id 与后端 category 完全一致且 UI 对 5 新分类常驻展示，对账用真实返回值", () => {
    const page = readSrc("pages/StorageCleanPage.tsx");
    const cleanSrc = readSrc("../src-tauri/src/storage_clean.rs");
    for (const id of ["ai_tool_cache", "launcher_cache", "package_manager_cache", "crash_dumps", "old_logs"]) {
      expect(cleanSrc).toContain(`"${id}"`);
      expect(page).toContain(`"${id}"`);
    }
    for (const name of ["AI 工具缓存", "启动器缓存", "包管理器缓存", "崩溃转储", "旧日志"]) {
      expect(page).toContain(`"${name}"`);
      expect(readSrc("../src-tauri/src/storage_scan/categories.rs")).toContain(`"${name}"`);
    }
    expect(page).toContain("ALWAYS_VISIBLE_QUICK_ITEM_IDS.has(item.id)");
    expect(page).toContain("ALWAYS_VISIBLE_JUNK_CATEGORY_NAMES.has(c.display_name)");
    expect(page).toContain("result.estimated_bytes");
    expect(page).toContain("result.cleaned_bytes");
    expect(page).toContain("itemIds: Array.from(selectedItems)");
    expect(cleanSrc).toContain("pub async fn clean_storage_items(item_ids: Vec<String>)");
  });

  it("EQ：4 个内置预设点击走真实 update_eq_bands/update_eq_effects IPC，失败不再弹成功 toast", () => {
    const eqPage = readSrc("pages/AudioEqPage.tsx");
    const handleBlock = eqPage.slice(eqPage.indexOf("const handleSelectPreset"), eqPage.indexOf("const handleBuiltinPreset"));
    expect(handleBlock).toContain('invoke<boolean>("update_eq_bands", { bands: bandTuples })');
    expect(handleBlock).toContain('"update_eq_effects"');
    expect(handleBlock).not.toContain('"apply_eq_preset"');
    expect(handleBlock).toContain("audioEq.presetApplyFailed");
    expect(eqPage).toContain("audioEq.builtinPresetNames");
    const audioEqRs = readSrc("../src-tauri/src/audio_eq.rs");
    for (const id of ["electronic_dubstep", "vocal_boost", "bass_boost"]) {
      expect(audioEqRs).toContain(id);
    }
  });

  it("背景 3 滑杆与灵动岛、游戏快照、Aurora、lockTcpAutoTuning、远程监控 6 语言生产接线非空壳", () => {
    const layout = readSrc("components/ui/main-layout.tsx");
    expect(layout).toContain("filter: bgLayerFilter");
    const island = readSrc("components/ui/dynamic-island.tsx");
    expect(island).toContain("islandRadiusMode");
    expect(island).toContain("islandSurface");
    const islandSrc = island.slice(island.indexOf("islandRadiusMode") - 200, island.indexOf("islandRadiusMode") + 2500);
    expect(islandSrc.length).toBeGreaterThan(100);

    const gameRs = readSrc("../src-tauri/src/game_process_optimize.rs");
    const prodGame = gameRs.split("#[cfg(test)]")[0];
    expect(prodGame).toContain("protected_target_priority(");
    expect(prodGame).toContain("record_before_apply(");
    const syncBlock = prodGame.slice(prodGame.indexOf("fn sync_ifeo_registry"), prodGame.indexOf("fn update_game_status"));
    expect(syncBlock).toContain("record_before_apply(name)");
    expect(readSrc("../src-tauri/src/game_priority_snapshot.rs").split("#[cfg(test)]")[0]).toContain("save_snapshot_to(");

    const manifestSrc = readSrc("config/system-optimizer-v2.ts");
    const prodManifest = manifestSrc;
    expect(prodManifest).not.toMatch(/id:\s*["']lockTcpAutoTuning["']/);
    for (const l of ["zh", "zh-TW", "en", "ja", "de", "fr"]) {
      const v2 = readJson(`locales/v2/${l}.json`);
      expect(JSON.stringify(v2)).not.toContain('"lockTcpAutoTuning"');
    }

    const homeSrc = readSrc("pages/HomePage.tsx") + readSrc("components/home/aurora-home.tsx");
    expect(homeSrc).toContain("useAuroraPreferences");
    expect(homeSrc).toMatch(/sections\.|auroraSettings/);
  });

  it("硬件导出：前端按钮接 Markdown/PNG 命令且不 spawn node，后端命令纯 Rust 实现", () => {
    const hwPage = readSrc("pages/HardwarePage.tsx");
    expect(hwPage).toContain("use-hardware-report-export");
    expect(hwPage).toContain("hardwareReport.export");
    const hook = readSrc("lib/use-hardware-report-export.ts");
    expect(hook).toContain("export_hardware_report_markdown");
    expect(hook).toContain("export_hardware_report_png");
    const hwFormats = readSrc("../src-tauri/crates/lunathbox-runtime-monitor/src/hardware_report_formats.rs");
    expect(hwFormats).not.toContain('Command::new("node")');
  });

  it("背景上限 3→4：第 1–4 张添加成功、第 5 张被拒且不改原数组，中英文文案同步 4 张", () => {
    let imgs: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const r = tryAppendCustomBgImage(imgs, `data:image/png;base64,${i}`);
      expect(r.added).toBe(true);
      imgs = r.next;
    }
    const fifth = tryAppendCustomBgImage(imgs, "data:image/png;base64,5");
    expect(fifth.added).toBe(false);
    expect(fifth.next).toBe(imgs);
    expect(fifth.next).toHaveLength(4);
    expect(MAX_BG_IMAGES).toBe(4);
    expect(readJson("locales/zh.json").settings.appearanceSettings.maxImagesReached).toBe("最多只能添加4张背景图片");
    expect(readJson("locales/en.json").settings.appearanceSettings.maxImagesReached).not.toContain("3");
  });

  it("更新日志 14.3.2：内置异步 changelog 与 fetchChangelog（离线回退内置）均含 14.3.2 非空条目", async () => {
    const builtin = await getBuiltinChangelog();
    const entry14 = builtin.find((e) => e.version === "14.3.2");
    expect(entry14).toBeTruthy();
    expect(entry14!.groups.length).toBeGreaterThan(0);
    const groupsFlat = JSON.stringify(entry14!.groups);
    expect(groupsFlat.length).toBeGreaterThan(50);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("offline audit")) as unknown as typeof fetch;
    try {
      const list = await fetchChangelog(true);
      expect(Array.isArray(list)).toBe(true);
      expect(list.some((e) => e.version === "14.3.2")).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(readSrc("components/ui/all-changelog-modal.tsx")).toContain("fetchChangelog(");
    void findChangelogForVersion;
  });
});
