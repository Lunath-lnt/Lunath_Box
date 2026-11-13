#!/usr/bin/env node
/**
 * 从自解压安装器 exe 里把内嵌的 payload.zip 原样切出来。
 *
 * installer.rs 用 include_bytes!("../payload.zip") 把整包载荷直接嵌进 exe，
 * 所以 exe 里必然存在一段完整的 zip（从首个 PK\x03\x04 到 EOCD 结束）。
 * 这里按 EOCD 反推 zip 起点，切出来后交给 System.IO.Compression 或 unzip 校验，
 * 用来证明"交付的安装器里装的确实是这一版的 payload"，而不是上一版的旧载荷。
 *
 * 用法: node extract-embedded-payload.mjs <installer.exe> --out <payload.zip 落盘路径>
 * 输出: JSON { ok, zipOffset, zipSize, entries, sha256, nsisMarker, error }
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const EOCD_SIG = 0x06054b50;      // PK\x05\x06
const CDFH_SIG = 0x02014b50;      // PK\x01\x02
const LFH_SIG = 0x04034b50;       // PK\x03\x04
const NSIS_MARKER = 'Nullsoft';

function fail(msg) {
  process.stdout.write(JSON.stringify({ ok: false, error: msg }) + '\n');
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length < 1) fail('usage: node extract-embedded-payload.mjs <installer.exe> [--out <path>]');
const exePath = args[0];
let outPath = null;
for (let i = 1; i < args.length; i++) {
  if (args[i] === '--out' && args[i + 1]) outPath = args[++i];
}

let buf;
try {
  buf = readFileSync(exePath);
} catch (e) {
  fail('cannot read ' + exePath + ': ' + e.message);
}

// 1. 找 EOCD。注意 include_bytes! 嵌进来的 zip 落在 .rdata 段里, 后面还跟着
//    .pdata/.rsrc 等段, 所以 EOCD 不在文件末尾 —— 必须全文件回扫, 而不是只看尾部 64KB。
//    每找到一个候选就校验"EOCD -> 中央目录 -> 首个本地文件头"这条链是否自洽。
const EOCD_BYTES = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
let eocd = -1;
let cdSize = 0;
let cdOffset = 0;
let totalEntries = 0;
let zipStart = -1;
let scanFrom = buf.length - 22;
let tries = 0;
while (scanFrom >= 0) {
  const pos = buf.lastIndexOf(EOCD_BYTES, scanFrom);
  if (pos < 0) break;
  scanFrom = pos - 1;
  tries++;
  if (pos + 22 > buf.length) continue;
  const cs = buf.readUInt32LE(pos + 12);
  const co = buf.readUInt32LE(pos + 16);
  const te = buf.readUInt16LE(pos + 10);
  const commentLen = buf.readUInt16LE(pos + 20);
  if (pos + 22 + commentLen > buf.length) continue;
  const cdAbs = pos - cs;
  const zs = cdAbs - co;
  if (cdAbs < 0 || zs < 0) continue;
  if (buf.readUInt32LE(cdAbs) !== CDFH_SIG) continue;
  if (buf.readUInt32LE(zs) !== LFH_SIG) continue;
  if (te === 0) continue;
  eocd = pos; cdSize = cs; cdOffset = co; totalEntries = te; zipStart = zs;
  break;
}
if (eocd < 0) fail('no valid ZIP layout found after ' + tries + ' EOCD candidates - not a self-extracting (payload-embedded) installer');

const zipSize = eocd + 22 - zipStart;
const slice = buf.subarray(zipStart, zipStart + zipSize);

// 2. 顺带判断是不是 NSIS 包（普通 NSIS 安装器没有内嵌 zip，且带 Nullsoft 标记）
const nsisMarker = buf.indexOf(NSIS_MARKER) >= 0;
const eocdAtEof = eocd + 22 >= buf.length - 1;

const sha256 = createHash('sha256').update(slice).digest('hex').toUpperCase();

if (outPath) {
  try {
    writeFileSync(outPath, slice);
  } catch (e) {
    fail('cannot write ' + outPath + ': ' + e.message);
  }
}

process.stdout.write(JSON.stringify({
  ok: true,
  exe: exePath,
  exeSize: buf.length,
  zipOffset: zipStart,
  zipSize,
  entries: totalEntries,
  sha256,
  nsisMarker,
  eocdAtEof,
  out: outPath
}) + '\n');
