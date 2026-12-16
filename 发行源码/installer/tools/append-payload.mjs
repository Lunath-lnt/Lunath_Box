#!/usr/bin/env node
/**
 * 将 payload.zip 作为 PE overlay 追加到未带载荷的安装器基座 exe 后面。
 * 不经过 rustc/LLVM/链接器，载荷变化不再触发安装器重编。
 *
 * 尾部 16 字节：payload 长度 (u64 LE) + "LBOXPAY1"。
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  openSync,
  readSync,
  statSync,
  writeSync,
} from "node:fs";
import { resolve } from "node:path";

const MAGIC = "LBOXPAY1";
const FOOTER_SIZE = 16;
const CHUNK_SIZE = 4 * 1024 * 1024;
const [baseArg, payloadArg, outArg] = process.argv.slice(2);
if (!baseArg || !payloadArg || !outArg) {
  process.stderr.write("usage: append-payload.mjs <base.exe> <payload.zip> <out.exe>\n");
  process.exit(2);
}

const basePath = resolve(baseArg);
const payloadPath = resolve(payloadArg);
const outPath = resolve(outArg);
const baseSize = statSync(basePath).size;
const payloadSize = statSync(payloadPath).size;

function openRead(path) {
  return openSync(path, "r");
}

function appendFrom(readFd, writeFd, hasher) {
  const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
  let total = 0;
  while (true) {
    const read = readSync(readFd, buffer, 0, buffer.length, null);
    if (read === 0) break;
    if (hasher) hasher.update(buffer.subarray(0, read));
    let offset = 0;
    while (offset < read) {
      const written = writeSync(writeFd, buffer, offset, read - offset);
      if (written <= 0) throw new Error("short write");
      offset += written;
    }
    total += read;
  }
  return total;
}

const baseFd = openRead(basePath);
try {
  if (baseSize >= FOOTER_SIZE) {
    const tail = Buffer.allocUnsafe(FOOTER_SIZE);
    readSync(baseFd, tail, 0, FOOTER_SIZE, baseSize - FOOTER_SIZE);
    if (tail.subarray(8).toString("ascii") === MAGIC) {
      throw new Error("base executable already contains an appended payload");
    }
  }
} finally {
  closeSync(baseFd);
}

const payloadFd = openRead(payloadPath);
const payloadHash = createHash("sha256");
let outFd = null;
try {
  outFd = openSync(outPath, "w");
  const baseFdCopy = openRead(basePath);
  try {
    const copiedBase = appendFrom(baseFdCopy, outFd, null);
    if (copiedBase !== baseSize) throw new Error("base executable changed while copying");
  } finally {
    closeSync(baseFdCopy);
  }
  const copiedPayload = appendFrom(payloadFd, outFd, payloadHash);
  if (copiedPayload !== payloadSize) throw new Error("payload changed while copying");
  const footer = Buffer.alloc(FOOTER_SIZE);
  footer.writeBigUInt64LE(BigInt(payloadSize), 0);
  footer.write(MAGIC, 8, "ascii");
  let offset = 0;
  while (offset < footer.length) {
    const written = writeSync(outFd, footer, offset, footer.length - offset);
    if (written <= 0) throw new Error("short footer write");
    offset += written;
  }
  fsyncSync(outFd);
  process.stdout.write(JSON.stringify({
    out: outPath,
    baseSize,
    payloadSize,
    exeSize: baseSize + payloadSize + FOOTER_SIZE,
    payloadSha256: payloadHash.digest("hex").toUpperCase(),
  }) + "\n");
} finally {
  closeSync(payloadFd);
  if (outFd !== null) closeSync(outFd);
}
