# 发布流程

## 1. 版本真值

- 唯一真值：`发行源码/package.json` 的 `version`
- 同步到 11 处：`node scripts/sync-version.mjs`
- 发布前检查：`node scripts/sync-version.mjs --check`

本版版本号保持 `13.3.0`。

## 2. 本地构建

前置环境：Node.js 20+、Rust stable、MSVC 2022 Build Tools、WebView2 Runtime，以及 `发行源码/OPEN_SOURCE_NOTICES.md` 列出的本地第三方依赖。

```powershell
cd 发行源码
npm ci
npm run build
npm run tauri:build
```

完整安装包流水线：

```powershell
cd 发行源码
powershell -NoProfile -ExecutionPolicy Bypass -File installer/build-release.ps1 -Stage all
```

流水线阶段：前端 → 主程序 → 卸载器 → `payload.zip` → 自解压安装器 → 图标/清单/版本/哈希验收。

内存紧张时可为本次主程序构建指定：

```powershell
node node_modules/@tauri-apps/cli/tauri.js build --no-bundle --ci -- --config profile.release.package.lunathbox.codegen-units=1
```

仓库的 `src-tauri/Cargo.toml` 已把主 crate 默认代码生成单元设为 1，避免 LLVM 在 release 阶段内存峰值过高。

## 3. 产物验收

1. 安装器 PE 资源、图标、`requireAdministrator` 清单与 FileVersion 均为 `13.3.0`。
2. 内嵌 payload 条目完整，主程序与卸载器版本均为 `13.3.0`，载荷哈希与工作区一致。
3. 计算安装包 SHA256，并生成同名 `.sha256` 小写十六进制文件。
4. 在隔离环境执行覆盖安装、启动客户端并验证主要页面与退出流程。
5. 官网下载页、更新日志页与云端配置都指向同一版本和同一安装包。

## 4. GitCode 发行

1. 用 `发行源码/scripts/package-opensource.ps1` 生成白名单公开包，确认不含闭源目录、运行秘密和不可再分发二进制。
2. 将公开包同步到 GitCode `main` 分支，提交信息说明版本与范围。
3. 创建并推送标签 `v<版本>`。
4. 创建 GitCode Release，上传 `Lunath_Box_<版本>.exe` 附件。
5. 官方直链格式：
   `https://gitcode.com/Lunath/Lunath_Box/releases/download/v<版本>/Lunath_Box_<版本>.exe`

## 5. 官网同步

- 云端下载配置 `downloads.json`：`version`、`date`、`exe_url`、`asset_name`、`size`、`sha256` 必须与本版一致。
- 云端更新日志 `changelog.json`：首条为本版，且只有首条 `latest=true`。
- 静态官网：首页版本号、下载页回退版本号、更新日志页与演示站资源同步。
- 发布后验证首页、下载页、更新日志页、演示站与发行版直链均返回成功，且直链文件大小/SHA256 与本地一致。

## 6. 回滚

- 安装包：保留上一版文件与校验值，回滚时恢复上一版配置与官网入口。
- 源码：使用 `git revert` 或切回上一个稳定 tag。
- 线上配置：恢复发布前备份的 `downloads.json` 与 `changelog.json` 后重启对应后端服务。

## 7. 公开仓库边界

- 可以公开：客户端源码、公开官网静态源码、浏览器扩展、公开文档、图标与公开截图。
- 不公开：管理端网页源码、管理端服务、部署脚本、`cloudlink` 服务端与测试、云端配置、内部交接、提示词、运行数据库、密钥、Cookie、日志与不可再分发第三方二进制。
- 详见 `文档/协议/闭源范围说明.md` 与 `发行源码/OPEN_SOURCE_NOTICES.md`。
