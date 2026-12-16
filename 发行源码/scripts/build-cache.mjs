#!/usr/bin/env node
/**
 * 前端内容指纹：输入未变化时允许流水线跳过 Vite 重建，
 * 避免 dist 时间戳变化触发 Tauri/Rust 主 crate 重编。
 *
 * check <stamp> <root> <input...>  -> 输出 HIT 或 MISS
 * write <stamp> <root> <input...>  -> 写入指纹并输出 WRITTEN
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

const [mode, stampArg, rootArg, ...inputArgs] = process.argv.slice(2);
if (!["check", "write"].includes(mode) || !stampArg || !rootArg || inputArgs.length === 0) {
  process.stderr.write("usage: build-cache.mjs <check|write> <stamp> <root> <input...>\n");
  process.exit(2);
}

const stampPath = resolve(stampArg);
const root = resolve(rootArg);
const hash = createHash("sha256");
const files = [];

function collect(path) {
  if (!existsSync(path)) {
    hash.update("MISSING\0" + relative(root, path).replaceAll(sep, "/") + "\0");
    return;
  }
  const stat = lstatSync(path);
  if (stat.isDirectory()) {
    for (const name of readdirSync(path).sort()) {
      collect(resolve(path, name));
    }
    return;
  }
  if (stat.isFile()) files.push(path);
}

for (const input of inputArgs) collect(resolve(root, input));
files.sort();
for (const file of files) {
  const rel = relative(root, file).replaceAll(sep, "/");
  const data = readFileSync(file);
  hash.update("FILE\0" + rel + "\0" + data.length + "\0");
  hash.update(data);
  hash.update("\0");
}

const digest = hash.digest("hex");
if (mode === "check") {
  const previous = existsSync(stampPath) ? readFileSync(stampPath, "utf8").trim() : "";
  process.stdout.write(previous === digest ? "HIT\n" : "MISS\n");
  process.exit(0);
}

mkdirSync(dirname(stampPath), { recursive: true });
writeFileSync(stampPath, digest + "\n", "utf8");
process.stdout.write("WRITTEN\n");
