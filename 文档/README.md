# Lunath Box 文档

为 PC 玩家打造的一站式游戏工具箱，基于木流老师的 NexBox 二次开发。

- 当前版本：**v12.8.5**（2026-11-16）
- 开源仓库：https://gitcode.com/Lunath/Lunath_Box
- 官网：https://lunath.top:8445 （443 有丢包，日常走 8445，2053 为备用）

## 目录

| 文件 | 内容 |
|---|---|
| `CHANGELOG.md` | 全版本更新记录（46 个版本，最新在最上面） |
| `PROJECT.md` | 项目结构：四个端、技术栈、源码位置、构建入口 |
| `RELEASE.md` | 发布流程：版本真值、构建命令、上传位置、验收与回滚 |
| `LEGAL.md` | 版权、GPL-3.0、原项目署名、第三方许可 |
| `LICENSE` | GPL-3.0 许可证全文 |
| `release-notes/` | 历次发行版正文（GitCode Release 用） |
| `assets/screenshots/` | 当前版本交付级截图 |
| `archive/` | 历史交接、过程记录、调研、旧截图、过时清单 |
| `tools/` | 出包前检查脚本 `发布前检查.sh` |

## 快速开始

1. 主链：https://dl.lunath.top:8445/lzyyx/lunathbox1285
2. 备用：https://gitcode.com/Lunath/Lunath_Box/releases/download/v12.8.5/Lunath_Box_12.8.5.exe
3. 本地安装包：`发布版/Lunath_Box_12.8.5.exe`，校验值见 `发布版/SHA256_12.8.5.txt`
4. 源码构建见 `RELEASE.md`

## 维护约定

- 文档只记**当前版本仍然成立**的事实；过期内容移入 `archive/`，不留在根层。
- 版本号以 `前端源码/客户端/package.json` 为真值，其余位置由 `scripts/sync-version.mjs` 同步。
- 更新日志一条一行，前缀只用 新增 / 优化 / 修复 / 删除。
