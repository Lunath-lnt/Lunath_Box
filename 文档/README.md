# Lunath Box 文档

为 PC 玩家打造的一站式游戏工具箱，基于木流老师的 NexBox 二次开发。

- 当前版本：**v13.1.0**（2026-11-24）
- 开源仓库：https://gitcode.com/Lunath/Lunath_Box
- 官网：https://www.lunath.top

## 目录

| 文件 | 内容 |
|---|---|
| `CHANGELOG.md` | 全版本更新记录，最新版本在最上面 |
| `PROJECT.md` | 项目结构：各端目录、技术栈、源码分布 |
| `RELEASE.md` | 发布流程：版本号、构建命令、发布与回滚 |
| `LEGAL.md` | 版权、GPL-3.0、原项目署名、第三方许可 |
| `LICENSE` | GPL-3.0 许可证全文 |
| `release-notes/` | 历次发行说明 |
| `截图/v13/` | 当前界面截图 |
| `tools/` | 出包前检查脚本 `发布前检查.sh` |

## 快速开始

1. 下载安装包：见仓库根目录 `README.md` 或 Releases 页面
2. 浏览器扩展：在`前端源码/浏览器扩展`中查看说明
3. 源码构建：见 `RELEASE.md`

## 维护约定

- 文档只记录当前版本仍然成立的内容，过时内容直接删除，git 历史里可以找回。
- 版本号以 `前端源码/客户端/package.json` 为真值，其余位置由 `scripts/sync-version.mjs` 同步。
- 更新日志一条一行，前缀只用 新增 / 优化 / 修复 / 删除。