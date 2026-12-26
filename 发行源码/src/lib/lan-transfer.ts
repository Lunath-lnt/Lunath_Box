import { invoke } from "@tauri-apps/api/core";
import { xorChunk } from "@/lib/lan-transfer-crypto";

export interface LanTransferStatus {
  enabled: boolean;
  protocol: string;
  code: string | null;
  receive_dir: string | null;
  port: number;
  transferred_bytes: number;
  instance_id?: string;
  local_ip?: string | null;
}

export interface LanTransferPrepare {
  session: string;
  chunk_size: number;
  next_offset: number;
  target_name?: string;
  skipped?: boolean;
  completed?: boolean;
}

export interface LanTransferChunkResult {
  received: number;
  completed: boolean;
}

export interface LanTransferFileInfo {
  name: string;
  size: number;
  sha256: string;
}

export type LanConflictPolicy = "rename" | "skip" | "error";

export interface LanDiscoveredPeer {
  name: string;
  ip: string;
  port: number;
  addr: string;
  code: string;
  last_seen_ms: number;
}

export interface LanSendResult {
  name: string;
  size: number;
  sha256: string;
  bytes_transferred: number;
  resumed_from: number;
  duration_ms: number;
  speed_mbps: number;
  skipped: boolean;
  target_name: string;
}

export interface LanDiagnoseResult {
  ok: boolean;
  rtt_ms: number | null;
  download_mbps: number | null;
  message: string;
}

export interface LanTransferHistoryEntry {
  id: string;
  timestamp_ms: number;
  direction: "send" | "receive" | string;
  peer: string;
  name: string;
  size: number;
  duration_ms: number;
  speed_mbps: number;
  result: "success" | "failed" | "skipped" | string;
  error: string | null;
}

export interface LanPairInfo {
  code: string;
  host: string;
  port: number;
  peer: string;
  name?: string;
}

const HTTP_TIMEOUT_MS = 15_000;

export async function getLanTransferStatus(): Promise<LanTransferStatus> {
  return invoke<LanTransferStatus>("cmd_transfer_status");
}

export async function startLanReceive(
  receiveDir: string,
  code?: string,
): Promise<LanTransferStatus> {
  return invoke<LanTransferStatus>("cmd_start_receive", { receiveDir, code });
}

export async function stopLanReceive(): Promise<LanTransferStatus> {
  return invoke<LanTransferStatus>("cmd_stop_receive");
}

export async function inspectLanSendFile(path: string): Promise<LanTransferFileInfo> {
  const [name, size, sha256] = await invoke<[string, number, string]>(
    "cmd_inspect_send_file",
    { path },
  );
  return { name, size, sha256 };
}

export async function discoverLanPeers(code: string): Promise<string[]> {
  return invoke<string[]>("cmd_discover_peers", { code });
}

export async function discoverLanDevices(code?: string): Promise<LanDiscoveredPeer[]> {
  return invoke<LanDiscoveredPeer[]>("cmd_discover_lan_devices", { code: code || null });
}

export async function sendLanFileNative(
  path: string,
  peer: string,
  code: string,
  onConflict: LanConflictPolicy = "rename",
): Promise<LanSendResult> {
  return invoke<LanSendResult>("cmd_send_lan_file", { path, peer, code, onConflict });
}

export async function lanDiagnose(
  peer: string,
  code: string,
  testSize?: number,
): Promise<LanDiagnoseResult> {
  return invoke<LanDiagnoseResult>("cmd_lan_diagnose", { peer, code, testSize: testSize ?? null });
}

export async function getLanTransferHistory(limit = 200): Promise<LanTransferHistoryEntry[]> {
  return invoke<LanTransferHistoryEntry[]>("cmd_get_lan_transfer_history", { limit });
}

export async function clearLanTransferHistory(): Promise<boolean> {
  return invoke<boolean>("cmd_clear_lan_transfer_history");
}

/** 生成二维码/一键复制用的配对字符串。 */
export function buildLanPairPayload(info: { code: string; host: string; port: number; name?: string }): string {
  const params = new URLSearchParams({
    v: "1",
    code: info.code.trim().toUpperCase(),
    host: info.host.trim(),
    port: String(info.port || 52712),
  });
  if (info.name) params.set("name", info.name);
  return `lunathbox-lan://pair?${params.toString()}`;
}

/** 解析 lunathbox-lan://pair 链接或 JSON 配对串；非法输入返回 null。 */
export function parseLanPairPayload(input: string): LanPairInfo | null {
  const s = input.trim();
  if (!s) return null;
  try {
    if (s.startsWith("{")) {
      const obj = JSON.parse(s) as { code?: unknown; host?: unknown; ip?: unknown; port?: unknown; name?: unknown };
      const code = String(obj.code ?? "").toUpperCase();
      const host = String(obj.host ?? obj.ip ?? "").trim();
      const port = Number(obj.port ?? 52712);
      return validatePair(code, host, port, typeof obj.name === "string" ? obj.name : undefined);
    }
    const u = new URL(s);
    if (u.protocol !== "lunathbox-lan:") return null;
    const code = (u.searchParams.get("code") || "").toUpperCase();
    const host = (u.searchParams.get("host") || "").trim();
    const port = Number(u.searchParams.get("port") || "52712");
    return validatePair(code, host, port, u.searchParams.get("name") || undefined);
  } catch {
    return null;
  }
}

function validatePair(code: string, host: string, port: number, name?: string): LanPairInfo | null {
  if (!/^[A-Z0-9]{8,16}$/.test(code)) return null;
  if (!host || /\s/.test(host) || host.includes("/")) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { code, host, port, peer: `${host}:${port}`, name };
}

async function loadFileSha256(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 与 Rust stream_key 完全一致：u64 小端 size + 小写 hex sha256 + UTF-8 name/code。 */
export async function deriveStreamKey(
  code: string,
  name: string,
  size: number,
  sha256: string,
): Promise<Uint8Array> {
  const proto = new TextEncoder().encode("lb-lan-transfer/1");
  const codeBytes = new TextEncoder().encode(code);
  const nameBytes = new TextEncoder().encode(name);
  const shaBytes = new TextEncoder().encode(sha256.toLowerCase());
  const sizeBytes = new Uint8Array(8);
  const view = new DataView(sizeBytes.buffer);
  view.setUint32(0, size >>> 0, true);
  view.setUint32(4, Math.floor(size / 4294967296) >>> 0, true);
  const total = new Uint8Array(proto.length + codeBytes.length + nameBytes.length + sizeBytes.length + shaBytes.length);
  let p = 0;
  for (const part of [proto, codeBytes, nameBytes, sizeBytes, shaBytes]) {
    total.set(part, p);
    p += part.length;
  }
  const digest = await crypto.subtle.digest("SHA-256", total.buffer as ArrayBuffer);
  return new Uint8Array(digest);
}

async function responseErrorText(resp: Response, fallback: string): Promise<string> {
  let detail = "";
  try {
    detail = await resp.text();
  } catch {
    detail = "";
  }
  return `${fallback}（HTTP ${resp.status}）${detail ? `：${detail}` : ""}`;
}

/** 通过专属传输码向局域网内同应用设备发送浏览器 File（支持 .part 断点续传与 SHA-256 终检）。 */
export async function sendLanFile(
  peer: string,
  code: string,
  file: File,
  onProgress?: (received: number, total: number) => void,
  onConflict: LanConflictPolicy = "rename",
): Promise<{ skipped: boolean; resumedFrom: number }> {
  const sha256 = await loadFileSha256(file);
  const normalizedCode = code.trim().toUpperCase();
  const key = await deriveStreamKey(normalizedCode, file.name, file.size, sha256);
  const host = peer.includes(":") ? peer : `${peer}:52712`;
  const base = `http://${host}`;
  const prepareUrl = new URL("/api/lan-transfer/prepare", base);
  prepareUrl.search = `name=${encodeURIComponent(file.name)}&size=${file.size}&sha256=${sha256}&code=${encodeURIComponent(normalizedCode)}&on_conflict=${onConflict}`;

  const prepareResponse = await fetch(prepareUrl, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  if (!prepareResponse.ok) {
    throw new Error(await responseErrorText(prepareResponse, "传输准备失败"));
  }
  const prepared = (await prepareResponse.json()) as LanTransferPrepare;
  if (prepared.skipped) return { skipped: true, resumedFrom: 0 };
  let offset = prepared.next_offset;
  if (offset > file.size) throw new Error("续传偏移超出文件大小");
  const resumedFrom = offset;
  onProgress?.(offset, file.size);
  if (prepared.completed || file.size === 0) return { skipped: false, resumedFrom };

  let sessionId = prepared.session;
  while (offset < file.size) {
    const plain = new Uint8Array(
      await file.slice(offset, Math.min(offset + prepared.chunk_size, file.size)).arrayBuffer(),
    );
    const body = xorChunk(plain, key, offset);
    const chunkUrl = new URL(`/api/lan-transfer/chunk/${offset}`, base);
    chunkUrl.search = new URLSearchParams({ session: sessionId, code: normalizedCode }).toString();
    const response = await fetch(chunkUrl, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: body.buffer as ArrayBuffer,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(await responseErrorText(response, "分块发送失败"));
    }
    const result = (await response.json()) as LanTransferChunkResult;
    if (result.received < offset) throw new Error("服务端返回异常偏移");
    offset = result.received;
    onProgress?.(offset, file.size);
    if (result.completed) break;
  }
  if (offset !== file.size) throw new Error("文件传输未完成");
  return { skipped: false, resumedFrom };
}
