# Lunath_Download_Expand 1.2.2 · Lunath Box 共享扩展

同一扩展同时服务 **Lunath Download Tool（优先）** 与 **Lunath Box**。Box 内嵌副本、
根扩展和傻瓜安装包副本逐字节一致；本次只适配 Box 桥接/安装层，参考扩展无需修改。

## 教程入口

- 主程序：设置 → 下载器扩展 → 安装教程（5 步、3 张截图、复制路径、导出桌面教程）。
- 安装器：完成页 → 浏览器扩展安装教程（图文）。
- 安装目录：`浏览器扩展安装教程\一键准备安装.cmd`。
- 源码：`傻瓜安装包\图文教程.html`。

## 协议行为

1. 按“记住端口 → 5212 → 5213…5232”探测 `/status`；读取 `/version.product`，
   `LunathDownloadTool` 优先，不在时才回退 Box，并记住实际端口。
2. 每次下载前、安装/浏览器启动及每分钟 alarm 同步 `/extension/config`。
3. `POST /download` 字段：`url`、`file_name`、`save_dir:null`、`max_segments`。
   成功响应含 `success/task_id/file_name/save_dir/error`。
4. 成功后 `suggest()` → 标记 8 秒 → cancel/erase；onCreated 再兜底防双份。
   失败重试一次，仍失败或桌面停用则回退原生下载。
5. Box 桥接只监听 127.0.0.1，支持自定义端口及 5212–5232 回退；桥接任务沿用
   `download_accelerator`/`dl_popup` 的既有事件与下载弹窗行为。

## 文件与副本

- `manifest.json`：MV3，downloads/storage/alarms，仅回环 host 权限。
- `background.js`：端口发现、下载事件、启停、重试与防双份。
- `options.*` / `popup.*`：端口/分段设置与连接状态。
- `傻瓜安装包\`：扩展、教程、3 图和纯手动启动脚本。
- 发行必需副本：`发行源码\src-tauri\shared-extension\`（编译期内嵌）。
- 教程截图双份：Rust `src-tauri/tutorial` 与前端 `src/assets/tutorial`，构建必需。

## 安装脚本安全边界

`install.ps1` / `安装扩展.cmd` / `一键安装浏览器扩展.bat` 统一转交手动教程，
只复制扩展路径并打开图文页；不写注册表、不自动向浏览器安装扩展。
旧 `LunathBox-Extension-1.2.1.crx` 已从本交付移除；当前唯一入口是共享扩展 `Lunath_Download_Expand` 1.2.2 与内置教程。

## 可重复验证

在 `发行源码`：

```
node --test tests/extension-protocol.test.mjs
# 可选逐字节对照参考（参考目录只读）：
LUNATH_REFERENCE_DIR=D:/AI_Deliver/Lunath_Download_Tool_v1.1.0 npm run test:extension
```

测试含端口/product 矩阵、字段契约、启停/alarm、成功取消、失败回退、onCreated、
三副本同步和真实 127.0.0.1 HTTP 服务；不会启动真实浏览器或写注册表。
