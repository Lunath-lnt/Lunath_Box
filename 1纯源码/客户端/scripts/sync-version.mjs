#!/usr/bin/env node
/* Lunath Box 版本号唯一来源同步器
 *
 * 背景：一次发版要在 8 个文件里手写同一个版本号（客户端/installer/uninstaller 各自的
 * package.json + tauri.conf.json + Cargo.toml，外加 Cargo.lock 里的 lunathbox 条目）。
 * 手写必然漂移 —— 上一次发版就漂成了 package.json=10.0.9 / tauri.conf=10.0.10 /
 * Cargo.toml=10.0.10 / installer=10.0.9 四种值并存。客户端拿 package.json 的 10.0.9
 * 去比服务器最新版，于是"更新完再打开还是提示更新"。
 *
 * 规则：客户端/package.json 的 version 是唯一真值，其它全部由本脚本注入。
 * 改版本只改那一个字段，然后 `npm run version:set`。
 *
 *   node scripts/sync-version.mjs           写入（已一致则不落盘，避免无谓重编）
 *   node scripts/sync-version.mjs --check   只校验，不一致就 exit 1（发版/CI 前置门）
 *   node scripts/sync-version.mjs 10.1.0    先把真值写成 10.1.0，再同步全部文件
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 只改自己那一条，不动依赖树的其它 version
const TARGETS = [
  { file: "src-tauri/tauri.conf.json", kind: "json-field", label: "主程序 Tauri 配置" },
  { file: "src-tauri/Cargo.toml", kind: "cargo-package", label: "主程序 Cargo 清单" },
  { file: "src-tauri/Cargo.lock", kind: "cargo-lock", pkg: "lunathbox", label: "主程序 Cargo 锁" },
  { file: "installer/package.json", kind: "json-self", label: "安装器 npm 清单" },
  { file: "installer/src-tauri/tauri.conf.json", kind: "json-field", label: "安装器 Tauri 配置" },
  { file: "installer/src-tauri/Cargo.toml", kind: "cargo-package", label: "安装器 Cargo 清单" },
  { file: "installer/src-tauri/Cargo.lock", kind: "cargo-lock", pkg: "lunathbox-installer", label: "安装器 Cargo 锁" },
  { file: "uninstaller/package.json", kind: "json-self", label: "卸载器 npm 清单" },
  { file: "uninstaller/src-tauri/tauri.conf.json", kind: "json-field", label: "卸载器 Tauri 配置" },
  { file: "uninstaller/src-tauri/Cargo.toml", kind: "cargo-package", label: "卸载器 Cargo 清单" },
  // 卸载器的 crate 名是 uninstlunathbox（历史命名，与 installer 不对称）
  { file: "uninstaller/src-tauri/Cargo.lock", kind: "cargo-lock", pkg: "uninstlunathbox", label: "卸载器 Cargo 锁" },
];

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function readJSON(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
}

// Cargo.lock / tauri.conf 里的包名必须先核实，写错名字会让 --check 永远查不到而静默放行
function assertLockPackages() {
  for (const t of TARGETS) {
    if (t.kind !== "cargo-lock") continue;
    const p = path.join(ROOT, t.file);
    if (!fs.existsSync(p)) {
      fail(`${t.file} 不存在：${t.label}（新克隆需先 cargo fetch 生成锁文件，或从仓库提交它）`);
    }
    const text = fs.readFileSync(p, "utf8");
    if (!lockRe(t.pkg).test(text)) {
      fail(`${t.file} 中匹配不到 ${t.pkg} 的 name+version 块 —— 包名写错或锁文件被改写过`);
    }
  }
}

function fail(msg) {
  console.error(`[version] ${msg}`);
  process.exit(1);
}

// 仓库全部文件是 CRLF，正则里的换行与行尾都必须容忍 \r，否则静默不匹配
// 捕获组 1 = `... version = "` 前缀，捕获组 2 = 版本号本体
function lockRe(pkg) {
  return new RegExp(`(\\[\\[package\\]\\]\\r?\\nname = "${pkg}"\\r?\\nversion = ")([^"]*)"`);
}

/** 读出某文件当前的版本号 */
function readVersion(rel, kind) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  const text = fs.readFileSync(p, "utf8");
  if (kind === "json-field" || kind === "json-self") {
    return (JSON.parse(text).version ?? null);
  }
  if (kind === "cargo-package") {
    const m = text.match(/^version\s*=\s*"([^"]+)"/m);
    return m ? m[1] : null;
  }
  if (kind === "cargo-lock") {
    const t = TARGETS.find((x) => x.file === rel);
    const m = text.match(lockRe(t.pkg));
    return m ? m[2] : null;
  }
  return null;
}

/** 改写某文件的版本号，返回是否发生变化 */
function writeVersion(rel, kind, version) {
  const p = path.join(ROOT, rel);
  const text = fs.readFileSync(p, "utf8");
  let next = text;
  if (kind === "json-field" || kind === "json-self") {
    // 保持原缩进、键序与换行风格：只替换 version 那一行
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    next = text.replace(
      /^([ \t]*)"version":[ \t]*"[^"]*"(,?)[ \t]*\r?$/m,
      (_m, indent, comma) => `${indent}"version": "${version}"${comma}${eol}`,
    );
    if (next === text && JSON.parse(text).version !== version) {
      fail(`${rel} 里没找到可替换的 "version" 行`);
    }
  } else if (kind === "cargo-package") {
    next = text.replace(/^version\s*=\s*"[^"]*"/m, `version = "${version}"`);
  } else if (kind === "cargo-lock") {
    const t = TARGETS.find((x) => x.file === rel);
    next = text.replace(lockRe(t.pkg), (_m, head) => `${head}${version}"`);
  }
  if (next === text) return false;
  fs.writeFileSync(p, next, "utf8");
  return true;
}

const checkOnly = process.argv.includes("--check");
const setArg = process.argv.slice(2).find((a) => !a.startsWith("-"));

const pkg = readJSON("package.json");

if (setArg) {
  if (!SEMVER.test(setArg)) fail(`版本号不是 x.y.z 形式: ${setArg}`);
  if (!checkOnly) writeVersion("package.json", "json-self", setArg);
  pkg.version = setArg;
}

const want = pkg.version;
if (!SEMVER.test(want || "")) fail(`客户端/package.json 的 version 不是 x.y.z: ${want}`);

assertLockPackages();

const drift = [];
const changed = [];
for (const t of TARGETS) {
  const p = path.join(ROOT, t.file);
  if (!fs.existsSync(p)) {
    if (t.file.endsWith("package.json")) continue; // installer/uninstaller 可能没有 npm 清单
    drift.push(`${t.file} 缺失`);
    continue;
  }
  const have = readVersion(t.file, t.kind);
  if (have === want) continue;
  if (checkOnly) {
    drift.push(`${t.file} = ${have ?? "(读不到)"}  应为 ${want}   [${t.label}]`);
  } else if (writeVersion(t.file, t.kind, want)) {
    changed.push(`${t.file}: ${have} -> ${want}`);
  }
}

if (checkOnly) {
  if (drift.length) {
    console.error(`[version] 真值 ${want}，但以下文件不一致（运行 npm run version:set 修正）:`);
    drift.forEach((d) => console.error("  - " + d));
    process.exit(1);
  }
  console.log(`[version] 一致: ${want}（${TARGETS.length} 处）`);
} else {
  if (changed.length) {
    console.log(`[version] 真值 ${want}，已同步 ${changed.length} 个文件:`);
    changed.forEach((c) => console.log("  - " + c));
  } else {
    console.log(`[version] 全部已是 ${want}，无需改动`);
  }
  if (drift.length) {
    drift.forEach((d) => console.error("[version] 未解决: " + d));
    process.exit(1);
  }
}
