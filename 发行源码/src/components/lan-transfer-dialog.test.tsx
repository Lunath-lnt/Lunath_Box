import { describe, expect, it } from "vitest";
import { xorChunk } from "@/lib/lan-transfer-crypto";

describe("局域网传输分块编解码", () => {
  it("相同密钥与偏移下 XOR 可逆，且不同偏移产生不同密文", () => {
    const key = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const plain = new TextEncoder().encode("Lunath Box 14.3.2 局域网传输测试");
    const encrypted = xorChunk(plain, key, 0);
    const shifted = xorChunk(plain, key, 1);
    expect(Array.from(encrypted)).not.toEqual(Array.from(plain));
    expect(Array.from(encrypted)).not.toEqual(Array.from(shifted));
    expect(Array.from(xorChunk(encrypted, key, 0))).toEqual(Array.from(plain));
    expect(Array.from(xorChunk(shifted, key, 1))).toEqual(Array.from(plain));
  });
});
