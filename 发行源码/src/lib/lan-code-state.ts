export interface PairPayloadInput {
  code: string;
  host: string;
  port: number;
  name?: string;
}

/** 将传输码规范化为大写字母数字，最多 16 位。 */
export function normalizeLanCodeInput(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
}

/**
 * 本机二维码/配对串严格由当前运行中的接收服务真实 code 构建：
 * 用户在「对方传输码」里输入或导入的任何对方码都绝不进入本机配对串。
 */
export function resolveReceivePairString(
  info: { enabled: boolean; serviceCode?: string | null; host: string; port: number; name?: string },
  buildPayload: (input: PairPayloadInput) => string,
): string {
  if (!info.enabled || !info.serviceCode) return "";
  return buildPayload({
    code: info.serviceCode,
    host: info.host,
    port: info.port,
    name: info.name,
  });
}

/** 导入对方配对信息只更新发送目标（对方码 + 对方 IP:端口），不污染本机接收码。 */
export function applyImportedPairToSendTarget(
  parsed: { code: string; peer: string },
): { sendCode: string; peerInput: string } {
  return { sendCode: normalizeLanCodeInput(parsed.code), peerInput: parsed.peer };
}

/** 发送给对端时必须使用对方码（sendCode），绝不回退用本机接收码冒充对方码导致鉴权失败。 */
export function resolveOutboundLanCode(sendCode: string): string {
  return normalizeLanCodeInput(sendCode).trim();
}

/** 本机接收服务运行中修改了接收码草稿时提示下次启动生效，避免误以为当前服务已换码。 */
export function isReceiveCodeDirty(
  draftReceiveCode: string,
  activeServiceCode: string | null | undefined,
  receiveEnabled: boolean,
): boolean {
  if (!receiveEnabled) return false;
  return draftReceiveCode.trim() !== (activeServiceCode || "").trim();
}
