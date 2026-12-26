import type { TFunction } from "i18next";

/**
 * 后端错误本地化层：把 Rust/系统层抛出的中文或英文原始报错，
 * 按常见模式映射到六语言友好文案；未匹配时保留原文兜底，不吞掉诊断信息。
 */

interface BackendErrorRule {
  /** 对应 errors.backend.<key> 语言键后缀 */
  key: string;
  /** 匹配子串（大小写不敏感）；中文按原样匹配，英文统一转小写后比对 */
  patterns: string[];
}

const BACKEND_ERROR_RULES: BackendErrorRule[] = [
  { key: "cannotReadSendFile", patterns: ["无法读取发送文件", "无法打开发送文件", "读取发送文件失败", "无法读取要发送的文件"] },
  { key: "receiveDirMissing", patterns: ["接收目录不存在", "接收文件夹不存在", "目标目录不存在", "保存目录不存在"] },
  { key: "codeMustBe", patterns: ["传输码必须", "配对码必须", "邀请码必须", "配对码格式", "传输码格式"] },
  { key: "cannotListenLan", patterns: ["无法监听局域网", "无法监听本地", "监听局域网失败", "监听端口失败"] },
  { key: "portInUse", patterns: ["端口被占用", "端口已被占用", "address already in use", "eaddrinuse"] },
  { key: "permissionDenied", patterns: ["权限不足", "拒绝访问", "access is denied", "permission denied"] },
  { key: "fileNotFound", patterns: ["找不到指定文件", "系统找不到指定的文件", "找不到文件", "no such file"] },
  { key: "pathMissing", patterns: ["路径不存在", "目录不存在", "路径无效", "无效路径"] },
  { key: "fileTooLarge", patterns: ["文件过大", "文件太大", "文件超出大小", "file too large"] },
  { key: "diskFull", patterns: ["磁盘空间不足", "磁盘已满", "空间不足", "no space left"] },
  { key: "checksumMismatch", patterns: ["sha 校验", "哈希校验", "校验和不匹配", "哈希不一致", "checksum mismatch", "sha256 不匹配"] },
  { key: "networkUnreachable", patterns: ["网络不可达", "无法连接网络", "网络连接失败", "network unreachable"] },
  { key: "timeout", patterns: ["超时", "连接超时", "请求超时", "timed out", "timeout"] },
  { key: "connectionRefused", patterns: ["连接被拒绝", "connection refused", "connection reset"] },
  { key: "remoteComputer", patterns: ["远程计算机", "远程主机", "对方计算机", "远程设备"] },
  { key: "registry", patterns: ["注册表", "registry"] },
  { key: "invalidParameter", patterns: ["参数无效", "参数错误", "无效的参数", "invalid parameter"] },
  { key: "unsupported", patterns: ["不支持的", "不被支持", "unsupported"] },
  { key: "operationCanceled", patterns: ["操作被取消", "已取消", "canceled", "cancelled"] },
  { key: "checksumFailed", patterns: ["校验失败", "哈希校验失败"] },
  { key: "ioError", patterns: ["读写失败", "设备错误", "io 错误", "io error"] },
];

/**
 * 匹配后端原始报错对应的语言键；匹配不到返回 null。
 * 返回值形如 `errors.backend.timeout`，可直接传给 t()。
 */
export function matchBackendErrorKey(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  for (const rule of BACKEND_ERROR_RULES) {
    const hit = rule.patterns.some((pattern) => lower.includes(pattern.toLowerCase()));
    if (hit) return `errors.backend.${rule.key}`;
  }
  return null;
}

function extractRawMessage(error: unknown): string {
  if (typeof error === "string") return error.trim();
  if (error instanceof Error && error.message) return error.message.trim();
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message: unknown }).message;
    if (typeof message === "string") return message.trim();
  }
  const fallback = String(error ?? "");
  return fallback.trim();
}

/**
 * 把后端错误转成用户可读的本地化文案；未匹配类别时返回原始报错原文。
 */
export function localizeBackendError(error: unknown, t: TFunction): string {
  const raw = extractRawMessage(error);
  if (!raw) return t("errors.backend.unknown");
  const key = matchBackendErrorKey(raw);
  if (!key) return raw;
  return t(key);
}
