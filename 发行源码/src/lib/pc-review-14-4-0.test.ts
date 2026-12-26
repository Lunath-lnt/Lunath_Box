import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isValidSensorTemp, normalizeSensorTemp, pickSensorTempMetric } from "./hardware-metric";
import { classifyPawnIoCommandResult, isPawnIoRunning, normalizePawnIoState, planPawnIoAction } from "./pawnio-state";
import {
  applyImportedPairToSendTarget,
  isReceiveCodeDirty,
  normalizeLanCodeInput,
  resolveOutboundLanCode,
  resolveReceivePairString,
} from "./lan-code-state";
import { buildLanPairPayload, parseLanPairPayload } from "./lan-transfer";
import { createBatchSuccessTracker, isBatchTweakResult } from "./optimizer-batch-outcome";

function readSrc(rel: string): string {
  return readFileSync(resolve(process.cwd(), "src", rel), "utf8");
}
function readJson(rel: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "src", rel), "utf8")) as Record<string, unknown>;
}

describe("14.4.0 审查修复：传感器温度过滤与 PawnIO 四态", () => {
  it("0°C / 1°C / 负温 / NaN / 超量程温度均不视为有效传感器温度", () => {
    expect(isValidSensorTemp(0)).toBe(false);
    expect(isValidSensorTemp(1)).toBe(false);
    expect(isValidSensorTemp(-5)).toBe(false);
    expect(isValidSensorTemp(Number.NaN)).toBe(false);
    expect(isValidSensorTemp(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidSensorTemp(126)).toBe(false);
    expect(isValidSensorTemp(62)).toBe(true);
    expect(normalizeSensorTemp(0)).toBeNull();
    expect(normalizeSensorTemp("58")).toBeNull();
    expect(pickSensorTempMetric(0, 58)).toBe(58);
    expect(pickSensorTempMetric(0, null)).toBeNull();
    expect(pickSensorTempMetric(63, 58)).toBe(63);
  });

  it("PawnIO 四态映射到正确动作，且只有 running 才算运行", () => {
    expect(isPawnIoRunning({ installed: true, state: "files_missing" })).toBe(false);
    expect(isPawnIoRunning({ installed: true, state: "installed_stopped" })).toBe(false);
    expect(isPawnIoRunning({ installed: true, state: "running" })).toBe(true);
    expect(normalizePawnIoState("weird")).toBe("unknown");
    expect(planPawnIoAction("not_installed").invokeCmd).toBe("install_pawnio_driver");
    expect(planPawnIoAction("not_installed").hwButtonKey).toBe("hardware.driverInstall");
    expect(planPawnIoAction("installed_stopped").invokeCmd).toBe("start_pawnio_service");
    expect(planPawnIoAction("installed_stopped").hwButtonKey).toBe("hardware.driverStart");
    expect(planPawnIoAction("files_missing").mode).toBe("repair");
    expect(planPawnIoAction("files_missing").hwButtonKey).toBe("hardware.driverRepair");
    expect(classifyPawnIoCommandResult("already_installed")).toBe("already_installed");
    expect(classifyPawnIoCommandResult("success")).toBe("ok");
  });

  it("PawnioInstallModal 与 HardwarePage 接线：复核 running、非 running 显示短键按钮", () => {
    const modal = readSrc("components/PawnioInstallModal.tsx");
    expect(modal).toContain("check_pawnio_status");
    expect(modal).toContain("start_pawnio_service");
    expect(modal).toContain("isPawnIoRunning(after)");
    expect(modal).toContain("statusState");
    expect(modal).not.toContain("installDriverCpuTemp");
    const hw = readSrc("pages/HardwarePage.tsx");
    expect(hw).not.toContain("installDriverCpuTemp");
    expect(hw).toContain("hardware.driverInstall");
    expect(hw).toContain("hardware.driverRepair");
    expect(hw).toContain("hardware.driverStart");
    expect(hw).toContain("!isPawnIoRunning(pawnioStatus)");
  });

  it("Aurora 首页温度采样接入 normalizeSensorTemp，不改 aurora-health 评分契约", () => {
    const aurora = readSrc("components/home/aurora-home.tsx");
    expect(aurora).toContain("normalizeSensorTemp(sample?.cpuTemp)");
    expect(aurora).toContain("normalizeSensorTemp(sample?.gpuTemp)");
  });
});

describe("14.4.0 审查修复：局域网收发码彻底分离", () => {
  it("pairString 只由运行中本机服务码生成，不受对方 sendCode 影响", () => {
    const pairA = resolveReceivePairString(
      { enabled: true, serviceCode: "AAAA1111", host: "192.168.1.10", port: 52712, name: "A" },
      buildLanPairPayload,
    );
    expect(parseLanPairPayload(pairA)).toMatchObject({ code: "AAAA1111", host: "192.168.1.10", port: 52712 });
    const imported = applyImportedPairToSendTarget({ code: "bbbb2222", peer: "192.168.1.20:52712" });
    expect(imported.sendCode).toBe("BBBB2222");
    expect(imported.peerInput).toBe("192.168.1.20:52712");
    // 再次用相同本机状态生成 pairString，导入对方码不会改变它
    const pairB = resolveReceivePairString(
      { enabled: true, serviceCode: "AAAA1111", host: "192.168.1.10", port: 52712, name: "A" },
      buildLanPairPayload,
    );
    expect(pairB).toBe(pairA);
    expect(resolveReceivePairString({ enabled: false, serviceCode: "AAAA1111", host: "192.168.1.10", port: 52712 }, buildLanPairPayload)).toBe("");
  });

  it("发送码只取对方码不回退本机码；码格式规范与脏草稿提示准确", () => {
    expect(resolveOutboundLanCode("abcd-1234!")).toBe("ABCD1234");
    expect(resolveOutboundLanCode("")).toBe("");
    expect(normalizeLanCodeInput("ab@12cd34ef56gh78ij")).toBe("AB12CD34EF56GH78");
    expect(isReceiveCodeDirty("NEW1", "OLD1", true)).toBe(true);
    expect(isReceiveCodeDirty("OLD1", "OLD1", true)).toBe(false);
    expect(isReceiveCodeDirty("NEW1", "OLD1", false)).toBe(false);
  });

  it("lan-transfer-panel 接线：sendCode 字段存在、importPair 不改 receiveCode、保留既有契约字符串", () => {
    const src = readSrc("components/lan-transfer-panel.tsx");
    expect(src).toContain("const [receiveCode, setReceiveCode]");
    expect(src).toContain("const [sendCode, setSendCode]");
    const importFn = src.slice(src.indexOf("const importPair ="), src.indexOf("const qStatusLabel"));
    expect(importFn).toContain("setSendCode(");
    expect(importFn).toContain("setPeerInput(");
    expect(importFn).not.toContain("setReceiveCode(");
    expect(src).toContain("t(\"lanTransfer.pickSend\")");
    expect(src).toContain("<QRCodeCanvas");
    expect(src).toContain("sendLanFileNative(");
    expect(src).not.toMatch(/[^a-zA-Z]sendLanFile\(/);
  });
});

describe("14.4.0 审查修复：批量优化部分失败与交互真实性", () => {
  it("BatchTweakResult 按 succeeded 精确追踪；旧 mock 兼容全成功", () => {
    const raw = { success: false, succeeded: ["a.reg"], failed: ["b.reg"], message: "成功 1 项，失败 1 项: b.reg" };
    expect(isBatchTweakResult(raw)).toBe(true);
    const t1 = createBatchSuccessTracker(raw);
    expect(t1.structured).toBe(true);
    expect(t1.isNameSucceeded("a.reg")).toBe(true);
    expect(t1.isNameSucceeded("b.reg")).toBe(false);
    const legacy = createBatchSuccessTracker(undefined);
    expect(legacy.structured).toBe(false);
    expect(legacy.isNameSucceeded("anything.reg")).toBe(true);
  });

  it("SystemOptimizerPage / V2 / GuardKit / DiskHealth / OpsCenter / Tools 源码接线真实有效", () => {
    const opt1 = readSrc("pages/SystemOptimizerPage.tsx");
    expect(opt1).toContain("createBatchSuccessTracker");
    expect(opt1).toContain("systemOptimizer.batchPartial");
    expect(opt1).toContain("tracker.isNameSucceeded(");
    const opt2 = readSrc("pages/SystemOptimizerV2Page.tsx");
    expect(opt2).toContain("createBatchSuccessTracker");
    expect(opt2).toContain("failCount > 0");
    const guard = readSrc("pages/GuardKitPage.tsx");
    expect(guard).toContain("saveTemp({ cooldownSecs: next })");
    expect(guard).toContain("saveTemp({ autoLower: next })");
    expect(guard).toContain("if (!ok) setCooldown(prev)");
    expect(guard).toContain("if (!ok) setAutoLower(prev)");
    const disk = readSrc("pages/DiskHealthPage.tsx");
    expect(disk).toContain("diskHealth.healthy");
    expect(disk).not.toContain(">Healthy<");
    const ops = readSrc("pages/OpsCenterPage.tsx");
    expect(ops).toContain("levelText(");
    expect(ops).toContain("sourceText(");
    expect(ops).toContain("opsCenter.levelInfo");
    const tools = readSrc("pages/ToolsPage.tsx");
    expect(tools).toContain(".exe$/i.test(");
    expect(tools).toContain("description: detail");
  });

  it("六语言新键齐全、扁平键集合完全一致且 en/de/fr 无汉字混入", () => {
    const locales = ["zh", "zh-TW", "en", "ja", "de", "fr"] as const;
    const bundles = Object.fromEntries(locales.map((l) => [l, readJson(`locales/${l}.json`)]));
    const flatten = (v: unknown, p = "", out = new Set<string>()): Set<string> => {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        for (const [k, child] of Object.entries(v as Record<string, unknown>)) flatten(child, p ? `${p}.${k}` : k, out);
      } else out.add(p);
      return out;
    };
    const zhKeys = flatten(bundles.zh);
    const required = [
      "hardware.driverInstall", "hardware.driverRepair", "hardware.driverStart", "hardware.cpuTempNotReady",
      "pawnio.repairBtn", "pawnio.startServiceBtn", "pawnio.installConfirmBtn", "pawnio.repairTitle",
      "pawnio.startServiceTitle", "pawnio.missingDesc", "pawnio.stoppedDesc", "pawnio.stillNotRunning", "pawnio.installDoneActive",
      "lanTransfer.sendCodeLabel", "lanTransfer.sendCodePlaceholder", "lanTransfer.sendCodeRequired", "lanTransfer.codeRestartHint",
      "systemOptimizer.batchPartial",
      "opsCenter.levelOk", "opsCenter.levelInfo", "opsCenter.levelWarn", "opsCenter.levelBad", "opsCenter.levelHigh",
      "opsCenter.sourceAi", "opsCenter.sourceOffline",
    ];
    for (const r of required) expect(zhKeys.has(r)).toBe(true);
    for (const l of locales) {
      const keys = flatten(bundles[l]);
      expect(keys.size).toBe(zhKeys.size);
      for (const k of zhKeys) expect(keys.has(k)).toBe(true);
    }
    for (const l of ["en", "de", "fr"]) {
      for (const r of required) {
        const val = r.split(".").reduce<unknown>((acc, k) => (acc as Record<string, unknown>)[k], bundles[l]);
        expect(typeof val).toBe("string");
        expect(/[\u4e00-\u9fff]/.test(String(val))).toBe(false);
      }
    }
  });
});

describe("14.4.0 审查补漏：PC-007 / PC-010 / PC-012 接线", () => {
  it("PC-007：发送 Tab 也能直接看到测速诊断结果卡，两个 Tab 共用 diagCard", () => {
    const src = readSrc("components/lan-transfer-panel.tsx");
    expect(src).toContain("const diagCard = diag ? (");
    expect(src.split("{diagCard}").length - 1).toBe(2);
    expect(src).not.toContain("{diag && (");
    const sendPanelIdx = src.indexOf('t("lanTransfer.conflictAsk")');
    const diagInSend = src.indexOf("{diagCard}", sendPanelIdx);
    const firstTabEnd = src.indexOf("</TabPanel>", sendPanelIdx);
    expect(diagInSend).toBeGreaterThan(sendPanelIdx);
    expect(diagInSend).toBeLessThan(firstTabEnd);
  });

  it("PC-010：三角洲 4 个内部互跳路径全部有真实 Route、内置工具卡片与全局搜索入口", () => {
    const app = readSrc("App.tsx");
    for (const p of ["/delta-force", "/delta-force/other-platforms", "/delta-force/random-equipment", "/delta-force/stats"]) {
      expect(app).toContain(`path="${p}"`);
    }
    expect(app).toContain("<DeltaForcePage />");
    expect(app).toContain("<OtherGunCodePlatformsPage />");
    expect(app).toContain("<DeltaForceRoulettePage />");
    expect(app).toContain("<DeltaStatsPage />");
    const builtin = readSrc("pages/BuiltinToolsPage.tsx");
    expect(builtin).toContain('id: "delta-force"');
    expect(builtin).toContain('path: "/delta-force"');
    const search = readSrc("config/search-index.ts");
    expect(search).toContain('id: "delta-force"');
    for (const loc of ["zh", "zh-TW", "en", "ja", "de", "fr"]) {
      const bundle = readJson(`locales/${loc}.json`) as Record<string, Record<string, unknown>>;
      expect(typeof bundle.deltaForce.toolDesc).toBe("string");
    }
  });

  it("PC-012：便携工具空路径绝不拼目录冒充运行，前端未添加自定义路径只引导去官网", () => {
    const rust = readFileSync(resolve(process.cwd(), "src-tauri/src/thirdparty_tools.rs"), "utf8");
    expect(rust).toContain("fn resolve_portable_exe(");
    expect(rust).toContain("if !exe_path.is_file()");
    expect(rust).toContain("fn validate_tool_download(");
    const tools = readSrc("pages/ToolsPage.tsx");
    expect(tools).toContain("const isCustomAdded = !!customToolPath");
    expect(tools).toContain("t(\"tools.buttons.website\")");
  });
});
