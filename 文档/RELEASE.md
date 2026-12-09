# 发布流程

## 一、版本号

- 唯一真值：`前端源码/客户端/package.json` 的 `version`
- 同步到客户端、安装器、卸载器、`tauri.conf.json`、`Cargo.toml` 等位置：`node scripts/sync-version.mjs`
- 出包前自查：`node scripts/sync-version.mjs --check` 返回「一致」

## 二、构建

```bash
cd 前端源码/客户端
powershell -NoProfile -ExecutionPolicy Bypass -File installer/build-release.ps1
```

流水线六段：`client`（tsc + vite）→ `main`（Tauri 主程序）→ `uninstaller`（卸载器）→ `payload`（带版本检查的载荷包）→ `installer`（自解压安装器）→ `verify`（图标/清单/载荷版本自检）。

产物为 `Lunath_Box_<版本>.exe` 和 `SHA256_<版本>.txt`，常见耗时 25–30 分钟，Rust release 编译占大头。

只补某一段时用 `-Stage payload,installer,verify`。

## 三、发布

| 项目 | 位置 |
|---|---|
| 安装包 | 官网下载目录与 GitCode Release 附件 |
| 云端下载配置 | `downloads.json`：主链 + 备用链，带大小与 SHA256 |
| 云端更新日志 | `changelog.json`：首条必须是本版，`latest` 唯一 |
| 官网页面 | `changelog.html`、`download.html`、首页版本号三处同步 |
| 源码 | `git push` main + 打 tag `v<版本>`，并在 GitCode 建 Release |

修改线上文件前先备份到 `/root/backups/<任务>-<时间戳>/`，改完执行 `nginx -t` 再 reload。纯静态文件替换可以跳过 reload。

## 四、验收

1. 安装包：本地 `Get-FileHash` 与 `SHA256_<版本>.txt` 一致，`verify-package.ps1` 输出 PASS
2. 真机：实际安装一次，启动客户端，走主要路径
3. 官网：443 与 1314 两个入口分别访问首页、下载页、更新日志页，均返回 200；安装包直链走 GitCode 发行版
4. 云端：`downloads.json` 的 exe_url 指向本版，`changelog.json` 首条为本版，无旧版残留
5. 文档：`CHANGELOG.md` 顶部已加本版条目，`release-notes/v<版本>.md` 已就位

## 五、回滚

- 安装包：保留上一版 exe 与 SHA，云端 `downloads.json` 指回旧包
- 官网：从 `/root/backups/` 取回被替换的文件
- 源码：`git revert` 对应提交，或切回上一个 tag

## 六、注意事项

- 仓库不保存安装包，构建产物与大文件只随 Release 发布。
- 工程目录改名后，`installer` / `uninstaller` 的 cargo target 可能残留旧绝对路径，导致 tauri 构建脚本找不到文件。清理对应 `src-tauri/target` 后重编即可。