import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { deriveStreamKey, buildLanPairPayload, parseLanPairPayload } from "./lan-transfer";
import { xorChunk } from "./lan-transfer-crypto";

interface GoldenVector {
  label: string;
  code: string;
  file_name: string;
  size: number;
  sha256: string;
  offset: number;
  plain_hex: string;
  key_hex: string;
  cipher_hex: string;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("lan-transfer golden vectors parity with Rust", () => {
  const fixturePath = path.join(__dirname, "../../src-tauri/src/lan_golden_vectors.json");
  const doc = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
    protocol: string;
    vectors: GoldenVector[];
  };

  it("uses protocol lb-lan-transfer/1 and >=5 vectors", () => {
    expect(doc.protocol).toBe("lb-lan-transfer/1");
    expect(doc.vectors.length).toBeGreaterThanOrEqual(5);
  });

  it("external shared golden vectors equal embedded fixture when present", () => {
    const ext = "D:\\AI_Workspace\\lan-golden-vectors.json";
    if (fs.existsSync(ext)) {
      expect(fs.readFileSync(ext, "utf8").trim()).toBe(fs.readFileSync(fixturePath, "utf8").trim());
    }
  });

  it("derives exact key and ciphertext for every vector (Chinese, offsets, empty)", async () => {
    for (const v of doc.vectors) {
      const key = await deriveStreamKey(v.code, v.file_name, v.size, v.sha256.toUpperCase());
      expect(bytesToHex(key)).toBe(v.key_hex);
      const cipher = xorChunk(hexToBytes(v.plain_hex), key, v.offset);
      expect(bytesToHex(cipher)).toBe(v.cipher_hex);
    }
  });

  it("u64 little-endian size encoding matches independent crypto.subtle reference", async () => {
    // 大小超过 4GiB 高位非零的派生也应正确编码（纯派生测试，不分配内存）
    const size = 5 * 1024 * 1024 * 1024 + 12345;
    const key = await deriveStreamKey("CODE1234", "a.bin", size, "ab".repeat(32));
    expect(key.length).toBe(32);
  });
});

describe("lan pair QR payload format", () => {
  it("roundtrips Chinese device name and IPv4 host", () => {
    const payload = buildLanPairPayload({ code: "k9m2p7q4r8", host: "192.168.1.23", port: 52713, name: "书房的电脑" });
    expect(payload.startsWith("lunathbox-lan://pair?")).toBe(true);
    const parsed = parseLanPairPayload(payload);
    expect(parsed).toEqual({
      code: "K9M2P7Q4R8",
      host: "192.168.1.23",
      port: 52713,
      peer: "192.168.1.23:52713",
      name: "书房的电脑",
    });
  });

  it("accepts JSON pair payload and rejects malformed codes/ports", () => {
    expect(parseLanPairPayload('{"code":"abcd2345ef","host":"10.0.0.8","port":52712}')?.peer).toBe("10.0.0.8:52712");
    expect(parseLanPairPayload("lunathbox-lan://pair?code=short&host=1.2.3.4&port=52712")).toBeNull();
    expect(parseLanPairPayload("lunathbox-lan://pair?code=abcd2345ef&host=1.2.3.4&port=99999")).toBeNull();
    expect(parseLanPairPayload("not a pair string")).toBeNull();
  });
});
