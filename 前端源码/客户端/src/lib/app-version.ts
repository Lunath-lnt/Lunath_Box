/**
 * 应用版本号唯一来源。
 *
 * 直接读取 package.json 的 version 字段（与 src-tauri/tauri.conf.json、Cargo.toml 同步维护）。
 * 严禁在页面或上下文里硬编码版本号：一旦硬编码，发版后客户端会拿旧版本号去和服务器最新版比较，
 * 导致「永远显示有新版本」或更新日志里高亮不到当前版本。
 */
import pkg from "../../package.json";

/** 不带 v 前缀，例如 "10.0.5" */
export const APP_VERSION: string = pkg.version;

/** 带 v 前缀，例如 "v10.0.5" */
export const APP_VERSION_TAG = `v${APP_VERSION}`;
