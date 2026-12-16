# Lunath Box

<p align="center">
  <img src="文档/截图/v13/live-site-v13.png" alt="Lunath Box" width="820">
</p>

<p align="center">
  <a href="https://gitcode.com/Lunath/Lunath_Box"><img src="https://gitcode.com/Lunath/Lunath_Box/star/badge.svg" alt="GitCode Stars"></a>
  <img src="https://img.shields.io/badge/version-13.3.0-2dd4bf?style=flat-square" alt="Version">
  <img src="https://img.shields.io/badge/Tauri-2-ffc131?style=flat-square&logo=tauri" alt="Tauri">
  <img src="https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react" alt="React">
  <img src="https://img.shields.io/badge/Rust-stable-dea584?style=flat-square&logo=rust" alt="Rust">
  <img src="https://img.shields.io/badge/license-GPL--3.0-green?style=flat-square" alt="License">
</p>

<p align="center">
  <a href="https://box.lunath.cn/download.html">官网下载</a> ·
  <a href="https://box.lunath.cn/demo/">在线体验</a> ·
  <a href="https://box.lunath.cn/changelog.html">更新日志</a> ·
  <a href="https://box.lunath.cn/docs.html">使用文档</a>
</p>

Lunath Box 是一个 Windows 桌面游戏工具箱，把硬件监控、系统优化、显示增强、游戏辅助、影音娱乐、下载加速和文件工具收进同一个窗口。

项目基于木流老师（MuLiuSaMa）的 [NexBox](https://github.com/MuLiuSaMa/NexBox) 二次开发，主体遵循 GPL-3.0，保留原作者署名与许可。

- 当前版本：**v13.3.0**（2026-12-16）
- 平台：Windows 10 / 11 x86_64
- 运行时：WebView2
- 发行形态：EXE 安装包 + 浏览器扩展套件

## 下载 v13.3.0

- 官网下载页：https://box.lunath.cn/download.html
- GitCode 发行版：https://gitcode.com/Lunath/Lunath_Box/releases/tag/v13.3.0
- 官方直链：https://gitcode.com/Lunath/Lunath_Box/releases/download/v13.3.0/Lunath_Box_13.3.0.exe
- 安装包：`Lunath_Box_13.3.0.exe`，152,692,537 字节（145.6 MB）
- SHA256：`39d8709de8e2a83bb4dafe4ffb45085a5a6fa8466c3e94096e457791b2f95574`

校验命令：

```powershell
Get-FileHash .\Lunath_Box_13.3.0.exe -Algorithm SHA256
```

## 核心亮点

| 模块 | 说明 |
| --- | --- |
| 硬件与监控 | CPU / GPU / 内存 / 磁盘 / 主板 / 声卡 / 网卡 / 显示器信息，传感器总览、磁盘健康、磁盘测速、鼠标回报率、按键测试与屏幕测试 |
| 系统优化 | 内存清理与限制、着色器缓存、反作弊进程优化、启动项、系统体检、运行库修复、电源管理与还原中心 |
| 存储清理 | 快速清理与深度扫描，覆盖用户临时文件、网络缓存、着色器缓存、开发工具缓存、浏览器缓存、错误报告、崩溃转储和缩略图缓存；统一白名单与重解析点防护 |
| 显示与画面 | 显示滤镜、ICC、准星、DLSS 预设、分辨率转换、显卡/CPU 名字改写、屏幕取色、截图与动态壁纸 |
| 游戏辅助 | 悬浮面板、竖排悬浮框、自动点击、宏录制、按键映射、窗口置顶、游戏环境检测 |
| 影音与下载 | 本地音乐播放器、桌面歌词、音效均衡器、下载加速、下载器迷你窗与浏览器扩展 |
| 实用工具 | 剪贴板历史、右键菜单管理、批量重命名、OCR、护眼、时间同步、蓝屏记录、安全中心、外设优化与云盘直链 |
| 界面体验 | 多套界面风格、深浅主题、圆角与阴影档位、统一动效令牌、键盘焦点与减少动态效果模式 |

## v13.3.0 更新摘要

- 修复页面偶发自动刷新或像重启一样回到首页的问题，只有主渲染进程异常退出且恢复条件满足时才允许单次重载。
- 修复 PawnIO 驱动安装失效，使用官方静默参数并轮询注册表确认结果。
- 修复安装器未勾选「安装后删除安装包」仍删除本体，以及普通双击被误判为自动安装的问题。
- 存储清理扩展安全缓存分类，统一白名单并拒绝联接点、重解析点、路径逃逸和浏览器核心数据。
- 右键菜单管理覆盖传统 verb、Shell 扩展、Windows 11 PackagedCom 与程序级项，无法安全修改的项目明确标为只读。
- 问题反馈改为客户端内置弹窗；热键总开关关闭后子项灰显；浏览器扩展设置失效项与官网演示站加载问题修复。
- 统一客户端动效与交互反馈，优化公告按钮对齐、窄窗口布局、多语言长文案和深浅主题可读性。

完整说明见 [v13.3.0 更新日志](文档/Lunath_Box_v13.3.0_更新日志.txt) 与 [Release Notes](文档/release-notes/v13.3.0.md)。

## 界面预览

| 首页 | 硬件信息 |
| --- | --- |
| ![首页](文档/截图/v13/demo-with-wallpaper.png) | ![硬件](文档/截图/v13/memory-cleanup-pro.png) |

| 官网 | 在线体验 |
| --- | --- |
| ![官网](文档/截图/v13/site-restructured-hero.png) | ![演示站](文档/截图/v13/demo-station-final.png) |

## 目录结构

```text
Lunath_Box/
├─ 发行源码/                  # 桌面客户端、安装器、卸载器、监控桥接与下载引擎
│  ├─ src/                    # React + TypeScript 前端
│  ├─ src-tauri/              # Rust 后端与 Tauri 配置
│  ├─ installer/              # 安装器与打包验收工具
│  ├─ uninstaller/            # 卸载器
│  ├─ monitor/                # C# 传感器桥接源码
│  └─ scripts/                # 版本同步、构建缓存、开源打包与密钥扫描
├─ 扩展源码/                  # 浏览器扩展、傻瓜安装包与商店材料
├─ 用户网页源码/              # 公开官网、下载页、更新日志、文档与演示站
├─ 图标/                      # 程序与公开图标资源
├─ 文档/                      # 公开更新日志、架构、发布流程、协议与安全说明
├─ README.md
└─ .gitignore
```

管理端网页、管理端服务、部署脚本与 `cloudlink` 服务端属于闭源范围，不在本仓库中。第三方不可再分发二进制与构建产物也不进入公开仓库，详见 [闭源范围说明](文档/协议/闭源范围说明.md) 与 [开源与版权说明](发行源码/OPEN_SOURCE_NOTICES.md)。

## 构建与运行

前置：Node.js 20+、Rust stable、MSVC 2022 Build Tools、WebView2 Runtime，以及 `发行源码/OPEN_SOURCE_NOTICES.md` 中列出的本地第三方依赖。

```powershell
cd 发行源码
npm ci
npm run tauri:dev      # 开发模式
npm run build          # 仅构建前端
npm run tauri:build    # 构建桌面端可执行文件
```

完整安装包流水线：

```powershell
cd 发行源码
powershell -NoProfile -ExecutionPolicy Bypass -File installer/build-release.ps1 -Stage all
```

产物为 `Lunath_Box_13.3.0.exe` 与同名 `.sha256`。主 crate 默认使用 `codegen-units = 1` 控制 release 阶段内存峰值。

## 公开包与安全检查

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File 发行源码/scripts/package-opensource.ps1 -OutDir C:\Temp\Lunath_Box_public
```

脚本采用白名单复制，排除管理端、`cloudlink`、部署配置、运行密钥、构建缓存、内部文档和第三方不可再分发二进制，并执行密钥门禁。

## 许可证与致谢

- 本项目主体遵循 **GPL-3.0**，详见 [许可证全文](文档/协议/LICENSE.md) 与 [版权与开源许可](文档/协议/LEGAL.md)。
- 上游项目：[NexBox](https://github.com/MuLiuSaMa/NexBox)，作者：木流老师 / MuLiuSaMa。
- `nx-dl-engine` 含 FluxDown 衍生代码（AGPL-3.0）；React、Chart.js、Tauri、Rust 生态库与 `winapp2.ini` 等按各自许可证执行。
- 第三方组件与素材来源见 [OPEN_SOURCE_NOTICES.md](发行源码/OPEN_SOURCE_NOTICES.md)。

## 反馈与社区

- GitCode Issue：https://gitcode.com/Lunath/Lunath_Box/issues
- 客户端内置问题反馈：首页「问题反馈」或设置 → 关于

## 免责声明

本项目为个人维护的开源工具，按“现状”提供。系统优化、注册表修改、硬件读取和网络功能在不同设备上结果可能不同，使用前请自行备份重要数据并了解功能影响。
