# Lunath Box

为 PC 玩家打造的一站式游戏工具箱：硬件监控、系统优化、显示增强、游戏辅助、影音娱乐装进一个盒子。

- 当前版本：**v13.0.1**（2026-11-17）
- 平台：Windows（Tauri v2 桌面端）
- 许可：GPL-3.0（基于木流老师 NexBox 二次开发）

## 下载

| | 地址 |
|---|---|
| 主链 | 待上传：主链接另行提供后回填 |
| 备用 | https://gitcode.com/Lunath/Lunath_Box/releases/download/v13.0.1/Lunath_Box_13.0.1.exe （需先建 v13.0.1 Release 并上传） |
| 官网下载页 | https://lunath.top:8445/download.html （主链 10 秒不可达自动切备用） |

安装包本地副本 `发布版/Lunath_Box_13.0.1.exe`（69,215,744 字节，sha256 见 `发布版/SHA256_13.0.1.txt`）。
服务器上传与云端配置（downloads.json / changelog.json / extension.json）尚未执行，草案见 `发布版/云端配置草案_13.0.1/`。

## 目录

| 目录 | 内容 |
|---|---|
| `发布版/` | 安装包、校验文件、官网静态站、浏览器扩展（CRX+安装脚本）、云端配置草案 |
| `文档/` | 全部文档，入口见 [文档/README.md](文档/README.md) |
| `源码/浏览器扩展/` | 浏览器扩展开源件（manifest/脚本/页面 + README），同源 GitCode 仓库 |

浏览器扩展安装：`发布版/浏览器扩展/` 内有 `一键安装浏览器扩展.bat`（企业策略 Forcelist 方式，免解压免开发者模式）；安装与桥接协议细节见 `源码/浏览器扩展/README.md`。

## 文档

- [更新日志](文档/CHANGELOG.md)
- [项目结构](文档/PROJECT.md)
- [发布流程](文档/RELEASE.md)
- [版权与许可](文档/LEGAL.md)

## 署名

本项目基于 [NexBox](https://github.com/MuLiuSaMa/NexBox)（作者：木流老师 / MuLiuSaMa）二次开发，感谢原作者的工作。
