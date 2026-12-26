/** 分块流密钥 XOR 编解码；发送端与接收端使用相同偏移与会话密钥。 */
export function xorChunk(data: Uint8Array, key: Uint8Array, offset: number): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] ^ key[(offset + i) % key.length];
  }
  return out;
}
