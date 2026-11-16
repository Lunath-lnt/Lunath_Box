# Lunath Box

为 PC 玩家打造的一站式游戏工具箱：硬件监控、系统优化、显示增强、游戏辅助、影音娱乐装进一个盒子。

- 当前版本：**v13.0.0**（2026-11-16-2）
- 平台：Windows（Tauri v2 桌面端）
- 许可：GPL-3.0（基于木流老师 NexBox 二次开发）

## 下载

| | 地址 |
|---|---|
| 主链 | 待上传：文件站分享位沿用 `lzyyx/lunathbox` 序列，上传 `Lunath_Box_13.0.0.exe` 后回填 |
| 备用 | https://gitcode.com/Lunath/Lunath_Box/releases/download/v13.0.0/Lunath_Box_13.0.0.exe （需先建 v13.0.0 Release 并上传） |
| 官网下载页 | https://lunath.top:8445/download.html （主链 10 秒不可达自动切备用） |

安装包本地副本 `发布版/Lunath_Box_13.0.0.exe`（67,849,728 字节，sha256 BBFC5999…306D7），校验值见 `发布版/SHA256_13.0.0.txt`。
服务器上传与云端配置（downloads.json / changelog.json / extension.json）尚未执行，草案见 `发布版/云端配置草案_13.0.0/`。

## 目录

| 目录 | 内容 |
|---|---|
| `前端源码/客户端` | 桌面客户端（Tauri + React + Rust），含安装器与卸载器 |
| `前端网页源码/` | 官网静态页面 |
| `管理端源码/` | 官网后端与管理端（Node.js，127.0.0.1:5216） |
| `管理端网页源码/` | 管理端页面源文件 |
| `浏览器扩展/` | 下载嗅探与客户端桥接扩展 |
| `发布版/` | 安装包与校验文件 |
| `文档/` | 全部文档，入口见 [文档/README.md](文档/README.md) |

## 文档

- [更新日志](文档/CHANGELOG.md)
- [项目结构](文档/PROJECT.md)
- [发布流程](文档/RELEASE.md)
- [版权与许可](文档/LEGAL.md)

## 署名

本项目基于 [NexBox](https://github.com/MuLiuSaMa/NexBox)（作者：木流老师 / MuLiuSaMa）二次开发，感谢原作者的工作。
