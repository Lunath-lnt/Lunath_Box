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

## 本版直链（v13.0.0，2026-11-16-2）

| 用途 | 地址 |
|---|---|
| 主链（网盘直链） | 待上传：上传 `Lunath_Box_13.0.0.exe` 到文件站后回填，并同步云端 `downloads.json` |
| 备用（GitCode Release） | https://gitcode.com/Lunath/Lunath_Box/releases/download/v13.0.0/Lunath_Box_13.0.0.exe （需先建 v13.0.0 Release 并上传） |
| 官网下载页 | https://lunath.top:8445/download.html |
| 校验值 | `发布版/SHA256_13.0.0.txt`（67,849,728 字节，sha256 BBFC5999BDDF57D94E851559FAA08C7C5AF9A115C3E1F67BC7A0A9232FFDC1D6） |

本轮构建实测（2026-11-16 12:09）：流水线六段全绿（client → main → uninstaller → payload → installer → verify），`verify-package.ps1` 输出 PASS（图标、requireAdministrator 清单、自解压结构、载荷版本自检）。
安装器 67,849,728 字节，内嵌 payload.zip 60.4 MB / 352 条目，payload SHA256 `6F0DC16269F074FF60F908968E3934CDA7A5A6D7DD5A14D71B6BE85D03B87782`；
payload 内 `lunathbox.exe` FileVersion=13.0.0（99.1 MB）、`uninstlunathbox.exe` FileVersion=13.0.0（11.2 MB），与工作区哈希一致。
服务器上传与云端三份配置（downloads.json / changelog.json / extension.json）尚未执行，草案见 `发布版/云端配置草案_13.0.0/`。

> 踩坑记录（本轮）：工程目录改过名（…v12.8.2 → …v12.8.5）后，installer/uninstaller 的 cargo target 里仍留着旧绝对路径，
> tauri 构建脚本会因「找不到 D:\...\Lunath_Box_v12.8.2\...\permissions\...」直接 panic。
> 本轮处理：临时建立目录联接 `cmd /c mklink /J <旧路径> <当前路径>` 后重跑对应 stage，构建完成后已删除该联接（已验证删除后工程目录完好）。
> 彻底处理：删除 installer/uninstaller 的 `src-tauri/target` 后全量重编，代价是重跑一遍 release 编译。

实测（2026-11-16）：主链 302 → CDN，206 分片可取，Content-Range 总长 66,211,840 与本地一致，文件名 `Lunath_Box_12.8.5.exe`；备用链同为 206，总长一致。
云端 `downloads.json` 的 `exe_url` 指主链、`mirrors[0].url` 指备用链；`changelog.json` 首条 v12.8.5 带 `asset.size`，下载页「文件大小」由它渲染。
### 本轮真机验证（2026-11-16 12:53）

- 直接运行构建产物 `src-tauri/target/release/lunathbox.exe`（FileVersion 13.0.0）：进程正常启动并完成 setup（日志「正常启动：主窗口已显示」，setup 合计 79ms），工作集 222 MB、线程 73。
- 本地桥接服务 http://127.0.0.1:5212/status 返回 `{"running":true,"port":5212}`，扩展桥接通路可用。
- 说明：本次为「便携直跑」验证，未执行安装器（安装会替换 C:\Program Files\LunathBox 下正在使用的文件，属改系统动作，需单独确认）。
- 已知环境问题（与本次改动无关）：脚本里配置拉取的 2053 备用口当前不可达，日志出现 notice/ads/qq_groups 等 2053 超时并回退内置默认值；主口 8445 正常。
