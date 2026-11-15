# 发布流程

## 一、版本真值

- 唯一真值：`前端源码/客户端/package.json` 的 `version`
- 同步到 11 处（客户端、安装器、卸载器、`tauri.conf.json`、`Cargo.toml` 等）：`node scripts/sync-version.mjs`
- 出包前必须自查：`node scripts/sync-version.mjs --check` 返回「一致」

## 二、构建

```bash
cd 前端源码/客户端
powershell -NoProfile -ExecutionPolicy Bypass -File installer/build-release.ps1
```

流水线六段：`client`（tsc + vite）→ `main`（Tauri 主程序）→ `uninstaller`（卸载器）→ `payload`（带版本断言的载荷包）→ `installer`（自解压安装器）→ `verify`（图标/清单/载荷版本自检）。

产物：`发布版/Lunath_Box_<版本>.exe` + `SHA256_<版本>.txt`。常见耗时 25–30 分钟（Rust release 编译占大头）。

只补某一段时用 `-Stage payload,installer,verify`。

## 三、上传与发布

| 步骤 | 位置 |
|---|---|
| 安装包 | 服务器 `lunath.top` 的下载目录，官网下载页主链 |
| 备用直链 | GitCode Release 附件（`https://gitcode.com/Lunath/Lunath_Box/releases/download/v<版本>/Lunath_Box_<版本>.exe`） |
| 云端下载配置 | `downloads.json`：主链 + 备用链两条，含大小与 SHA256 |
| 云端更新日志 | `changelog.json`：首条必须是本版，`latest` 唯一 |
| 官网页面 | `changelog.html`、`download.html`、首页版本号三处同步 |
| 源码 | `git push` main + 打 tag `v<版本>`，并在 GitCode 建 Release |

改线上文件前先备份到 `/root/backups/<任务>-<时间戳>/`；改完 `nginx -t` 再 reload（纯静态文件替换可跳过）。

## 四、验收

1. 安装包：本地 `Get-FileHash` 与 `SHA256_<版本>.txt` 一致；安装器自检 `verify-package.ps1` 输出 OK
2. 真机：实际安装一次，启动客户端，走主要路径，截图存档
3. 官网：三个入口（443 / 8445 / 2053）分别 GET 首页、下载页、更新日志页、安装包直链，全部 200
4. 云端：`downloads.json` 的 exe_url 指向本版，`changelog.json` 首条为本版，无旧版残留
5. 文档：`CHANGELOG.md` 顶部已加本版条目，`release-notes/v<版本>.md` 已就位

## 五、回滚

- 安装包：保留上一版 exe 与 SHA；回滚即把云端 `downloads.json` 指回旧包
- 官网：从 `/root/backups/` 取回被替换文件
- 源码：`git revert` 对应提交，或切回上一个 tag
