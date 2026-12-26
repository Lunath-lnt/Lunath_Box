import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { matchBackendErrorKey, localizeBackendError } from "@/lib/localize-backend-error";

const t = ((key: string) => `[${key}]`) as unknown as TFunction;

describe("matchBackendErrorKey 模式匹配", () => {
  it("匹配中文常见后端报错", () => {
    expect(matchBackendErrorKey("无法读取发送文件：xxx")).toBe("errors.backend.cannotReadSendFile");
    expect(matchBackendErrorKey("接收目录不存在")).toBe("errors.backend.receiveDirMissing");
    expect(matchBackendErrorKey("传输码必须为 6 位数字")).toBe("errors.backend.codeMustBe");
    expect(matchBackendErrorKey("无法监听局域网 192.168.1.2")).toBe("errors.backend.cannotListenLan");
    expect(matchBackendErrorKey("端口被占用")).toBe("errors.backend.portInUse");
    expect(matchBackendErrorKey("权限不足，拒绝访问")).toBe("errors.backend.permissionDenied");
    expect(matchBackendErrorKey("找不到指定文件")).toBe("errors.backend.fileNotFound");
    expect(matchBackendErrorKey("路径不存在")).toBe("errors.backend.pathMissing");
    expect(matchBackendErrorKey("文件过大")).toBe("errors.backend.fileTooLarge");
    expect(matchBackendErrorKey("磁盘空间不足")).toBe("errors.backend.diskFull");
    expect(matchBackendErrorKey("哈希校验不匹配")).toBe("errors.backend.checksumMismatch");
    expect(matchBackendErrorKey("网络不可达")).toBe("errors.backend.networkUnreachable");
    expect(matchBackendErrorKey("连接超时")).toBe("errors.backend.timeout");
    expect(matchBackendErrorKey("连接被拒绝")).toBe("errors.backend.connectionRefused");
    expect(matchBackendErrorKey("远程计算机无响应")).toBe("errors.backend.remoteComputer");
    expect(matchBackendErrorKey("注册表写入失败")).toBe("errors.backend.registry");
    expect(matchBackendErrorKey("参数无效")).toBe("errors.backend.invalidParameter");
    expect(matchBackendErrorKey("不支持的协议")).toBe("errors.backend.unsupported");
    expect(matchBackendErrorKey("操作被取消")).toBe("errors.backend.operationCanceled");
    expect(matchBackendErrorKey("校验失败")).toBe("errors.backend.checksumFailed");
    expect(matchBackendErrorKey("设备错误，读写失败")).toBe("errors.backend.ioError");
  });

  it("匹配英文/小写报错", () => {
    expect(matchBackendErrorKey("EADDRINUSE: address already in use")).toBe("errors.backend.portInUse");
    expect(matchBackendErrorKey("Permission denied")).toBe("errors.backend.permissionDenied");
    expect(matchBackendErrorKey("No such file or directory")).toBe("errors.backend.fileNotFound");
    expect(matchBackendErrorKey("timed out")).toBe("errors.backend.timeout");
    expect(matchBackendErrorKey("Connection refused")).toBe("errors.backend.connectionRefused");
  });

  it("未匹配或空输入返回 null", () => {
    expect(matchBackendErrorKey("一段完全无关的诊断信息")).toBeNull();
    expect(matchBackendErrorKey("")).toBeNull();
    expect(matchBackendErrorKey(null)).toBeNull();
  });
});

describe("localizeBackendError 兜底", () => {
  it("匹配到时返回本地化文案", () => {
    expect(localizeBackendError("连接超时", t)).toBe("[errors.backend.timeout]");
    expect(localizeBackendError(new Error("端口被占用"), t)).toBe("[errors.backend.portInUse]");
    expect(localizeBackendError({ message: "磁盘空间不足" }, t)).toBe("[errors.backend.diskFull]");
  });

  it("未匹配时保留原文，不吞诊断信息", () => {
    expect(localizeBackendError("custom debug line 42", t)).toBe("custom debug line 42");
  });

  it("空错误回退到 unknown 文案", () => {
    expect(localizeBackendError("", t)).toBe("[errors.backend.unknown]");
    expect(localizeBackendError(null, t)).toBe("[errors.backend.unknown]");
  });
});
