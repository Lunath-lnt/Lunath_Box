# Lunath Box

<p align="center">
  <img src="文档/截图/v13/live-site-v13.png" alt="Lunath Box" width="820">
</p>

<p align="center">
  <a href="https://gitcode.com/Lunath/Lunath_Box">
    <img src="https://gitcode.com/Lunath/Lunath_Box/star/badge.svg" alt="GitCode Stars">
  </a>
  <img src="https://img.shields.io/badge/version-13.2.1-2dd4bf?style=flat-square" alt="Version">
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

Lunath Box 是一个 Windows 桌面游戏工具箱：把硬件监控、系统优化、显示增强、游戏辅助、影音娱乐、下载加速这些平时要装七八个软件才凑齐的功能，收进同一个窗口里。

基于木流老师（MuLiuSaMa）的 [NexBox](https://github.com/MuLiuSaMa/NexBox) 二次开发，遵循 GPL-3.0 开源，保留原作者署名与许可。

- 当前版本：**v13.2.1**（2026-12-09）
- 平台：Windows 10 / 11 x86_64
- 运行时：WebView2（Win11 自带，Win10 由安装器补齐）
- 发行形态：EXE 安装包 + 免安装扩展套件

## 下载 v13.2.1

- 直链：https://gitcode.com/Lunath/Lunath_Box/releases/download/v13.2.1/Lunath_Box_13.2.1.exe
- 安装包：`Lunath_Box_13.2.1.exe`，162,389,504 字节（154.9 MB）
- SHA256：`3052DABA3D334C74FD0CCD863EDDD41E6076EB78F1500D4A86BD21D6EFAB9723`


---

## 核心亮点

PC 玩家在游戏内外经常要同时开一堆工具：看温度开一个、调色彩开一个、清内存再开一个，安装繁琐、切换低效，部分工具还会被反作弊误判。

Lunath Box 的做法是把它们做成同一套界面里的页面，共用同一份硬件采集和同一套主题，切换只点一次侧栏。

| 亮点 | 说明 |
| --- | --- |
| 一个窗口装齐 | 硬件、优化、显示、辅助、影音、下载共用侧栏与搜索，Ctrl+K 直达任意页面 |
| 真机采集 | CPU / GPU / 内存 / 磁盘 / 主板 / 声卡 / 网卡 / 显示器逐项读取，N 卡走 NVML，数据不出本机 |
| 显示增强 | 显示滤镜、色彩与 ICC、准星、DLSS 预设、分辨率转换，游戏内外都能用 |
| 下载加速 | 浏览器扩展接管下载，转交桌面端多线程通道，大文件不掉速、断网可续传 |
| 影音一体 | 本地音乐播放器、桌面歌词、歌词逐行卡拉 OK、音效均衡器、动态壁纸 |
| 换肤与动效 | 7 套界面风格随点随换，深浅色双主题，系统开启“减少动态效果”时自动降级 |
| 纯本地 | 不上传硬件信息、不读用户文件内容；需要联网的功能（更新、音乐、公告）单独开关 |

---

## 界面预览

| 首页 | 硬件信息 |
| --- | --- |
| ![首页](文档/截图/v13/demo-with-wallpaper.png) | ![硬件](文档/截图/v13/memory-cleanup-pro.png) |

| 官网（浅色） | 在线体验 |
| --- | --- |
| ![官网](文档/截图/v13/site-restructured-hero.png) | ![演示站](文档/截图/v13/demo-station-final.png) |

---

## 功能矩阵

### 硬件与监控

| 功能 | 说明 |
| --- | --- |
| 硬件信息 | CPU 型号/核心线程/主频/缓存，显卡型号/显存/驱动版本，内存条型号/频率/插槽，主板、声卡、网卡、显示器逐项列出，可一键复制或导出报告 |
| 传感器总览 | 温度、占用、频率、风扇、功耗、电压统一表格，支持曲线视图与多卡切换 |
| 显卡功耗 | 展开列表内显示实时功耗（0.5 秒刷新，一位小数）与本机实测功耗上限，不联网查规格 |
| 磁盘健康 | SMART 读数、通电时间、坏块预警，支持 NVMe 与 SATA |
| 磁盘测速 | 顺序/随机读写、IOPS、延迟分档测试 |
| 鼠标回报率 | 实时轮询率、按键计数、丢帧统计 |
| 按键测试 | 键盘全键无冲检测、按键响应与连击测试 |
| 屏幕测试 | 坏点、灰阶、色带、亮度均匀性、刷新率验证 |
| 网络延迟监测 | 目标地址持续 ping，抖动与丢包可视化，支持窗口置顶 |
| DNS 探测 | 多组 DNS 解析耗时对比 |

### 系统优化

| 功能 | 说明 |
| --- | --- |
| 内存清理 | 常规清理与进阶清理（工作集、待机列表、系统缓存），显示释放前后对比 |
| 内存限制 | 按进程设置内存上限，超限自动收口 |
| 着色器缓存 | 一键清理 D3D/N 卡着色器缓存，解决卡顿与花屏 |
| ACE 优化 | 反作弊进程优先级与亲和性调整，降低卡顿 |
| 系统优化 | 电源计划、视觉特效、服务项、计划任务集中开关 |
| 关闭 Windows 更新 | 暂停/恢复更新与驱动推送，带还原点 |
| 启动项管理 | 注册表与启动文件夹统一视图，可禁用、可恢复 |
| 系统体检 | 一键检查常见卡顿与异常项，给出可执行建议 |
| 优化还原中心 | 所有改动留痕，可逐项回滚 |
| 运行库修复 | 缺失 VC++ / .NET / DirectX 组件检测与补齐 |
| 定时关机 / 息屏 | 倒计时、定时、条件触发 |

### 显示与画面

| 功能 | 说明 |
| --- | --- |
| 显示滤镜 | 亮度、对比度、饱和度、色温、伽马实时调整，支持游戏内叠加 |
| 色彩与 ICC | 加载 ICC 配置文件、对比预览、一键还原 |
| 准星 | 内置多种准星样式，支持自定义图片、大小、颜色、透明度 |
| DLSS 预设 | 三角洲等游戏的 DLSS 档位预设，一键写入 |
| 分辨率转换 | 16:9 / 16:10 / 4:3 常用分辨率换算与缩放比对照 |
| 显卡改名 | 修改显示适配器名称，用于兼容性排查 |
| 屏幕取色 | 全屏取色、历史色板、HEX/RGB/HSL 复制 |
| 截图与长截图 | 区域截图、窗口截图、滚动长截图 |
| 动态壁纸 | 视频壁纸导入（MP4/WebM/MKV/MOV/AVI 等），不兼容格式自动转换，不覆盖原视频 |

### 游戏辅助

| 功能 | 说明 |
| --- | --- |
| 悬浮面板 | 帧率、温度、占用、延迟实时叠加，位置与透明度可调 |
| 竖排悬浮框 | 竖屏或副屏场景的紧凑悬浮显示 |
| 自动点击器 | 定点/连点/间隔/次数，支持热键启停 |
| 宏录制 | 键鼠宏录制与回放，支持循环与延时 |
| 手柄与按键映射 | 按键重映射、组合键、长按 |
| 窗口置顶 / 钉窗口 | 任意窗口置顶、截图钉屏比对 |
| 游戏环境检测 | 反作弊、虚拟化、驱动签名等环境项检查 |

### 影音娱乐

| 功能 | 说明 |
| --- | --- |
| 本地音乐播放器 | 本地曲库、播放列表、封面与元数据、逐行歌词 |
| 桌面歌词 | 独立歌词窗口，字体、颜色、描边、位置可调 |
| 卡拉 OK 视图 | 逐字高亮、节奏对齐 |
| 音效均衡器 | 多段均衡、预设、声道测试 |
| 心境 | 官网与客户端同源的心情墙，匿名发布、按心情筛选 |

### 下载与扩展

| 功能 | 说明 |
| --- | --- |
| 下载加速 | 浏览器点下载自动转交桌面端多线程通道，断点续传、进度浮窗 |
| 下载器迷你窗 | 只开下载器时的精简窗口，可随时切回完整界面 |
| 浏览器扩展 | 随包附带扩展与图文安装教程，扩展装一次桌面端与下载工具通用 |

### 实用工具

| 功能 | 说明 |
| --- | --- |
| 剪贴板历史 | 文本/图片历史、搜索、固定、一键回填 |
| 右键菜单管理 | 上下文菜单项增删与排序 |
| 文件重命名 | 批量规则重命名、预览、撤销 |
| OCR 文字识别 | 区域截图识别，支持中英混排 |
| 屏幕计时与护眼 | 用眼提醒、息屏、蓝光过滤 |
| 时间同步 | NTP 校时、时区与时间偏差修正 |
| 蓝屏记录 | 读取 dump 与事件日志，定位最近一次异常关机 |
| 安全中心 | 启动项、计划任务、服务、驱动签名的集中检查 |

---

## 与 NexBox 的关系

Lunath Box 是在 [NexBox](https://github.com/MuLiuSaMa/NexBox) 基础上二次开发的发行版，遵循 GPL-3.0：

- 保留原项目的许可、版权声明与作者署名，见 [文档/LEGAL.md](文档/LEGAL.md) 与 [OPEN_SOURCE_NOTICES.md](前端源码/客户端/OPEN_SOURCE_NOTICES.md)。
- 在 NexBox 的基础上重做了界面风格与交互（侧栏、搜索、主题、动效），补充了官网、在线演示、浏览器扩展、下载加速与安装器流水线。
- 对上游的修改同样以 GPL-3.0 开源，源码即本仓库。

如果只需要上游原版，请访问 NexBox 仓库。

---

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面壳 | Tauri v2（Rust） |
| 前端 | React 19 + TypeScript + Vite 6 |
| 组件与主题 | Chakra UI v2 + 自定义主题与动效层 |
| 状态与存储 | React Context + tauri-plugin-store |
| 硬件采集 | Windows API / WMI / NVML / LHM 传感器桥 |
| 安装器 | 独立 Tauri 应用，自解压安装包 + 版本与载荷校验 |
| 官网 | 静态 HTML + 原生 JS，演示站为同一份前端源码的 demo 构建 |

---

## 目录结构

```
Lunath_Box/
├─ 前端源码/
│  ├─ 客户端/            # 桌面端：React 前端 + Tauri/Rust 后端 + 安装器 + 监控进程
│  └─ 浏览器扩展/        # 下载接管扩展与图文安装套件
├─ 前端网页源码/public/  # 官网静态站（首页、下载、更新日志、文档、作者、心境、反馈）
├─ 管理端源码/           # 官网后端与部署脚本（Node 静态与接口服务）
├─ 管理端网页源码/       # 管理端页面
├─ 图标/                 # 应用图标、安装器图标、外设品牌图标
└─ 文档/
   ├─ CHANGELOG.md       # 全版本更新日志
   ├─ PROJECT.md         # 工程结构与模块说明
   ├─ RELEASE.md         # 发布流程与校验
   ├─ LEGAL.md           # 许可与第三方声明
   ├─ release-notes/     # 单版本更新说明
   └─ 截图/              # 界面与官网截图
```

客户端内部结构：

```
前端源码/客户端/
├─ src/                  # React 页面与组件（pages / components / contexts / hooks / lib）
├─ src-tauri/            # Rust 后端（硬件、优化、下载、音乐、悬浮窗、安装器接口）
├─ installer/            # 独立安装器工程（自解压包 + 安装流程）
├─ monitor/              # 监控子进程
├─ public/               # 静态资源（图标、字体、预设）
└─ scripts/              # 构建与打包脚本
```

---

## 构建与运行

前置：Node.js 20+、Rust stable、MSVC 2022 Build Tools、WebView2 Runtime。

```powershell
cd 前端源码/客户端
npm ci
npm run tauri:dev      # 开发模式（热更新）
npm run build          # 仅构建前端
npm run tauri:build    # 构建桌面端可执行文件
npm run build:demo     # 构建官网在线演示包（dist-demo）
```

安装包流水线（前端 → 主程序 → 卸载器 → 载荷 → 安装器 → 校验）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File installer/build-release.ps1 -Stage all
```

产物落在 `发行版/Lunath_Box_<版本>.exe`，同目录生成 `SHA256值.txt`。

常见构建参数：`CARGO_BUILD_JOBS` 控制并发、`CARGO_TARGET_DIR` 指定产物目录；内存紧张的机器可加 `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4` 降低编译峰值。

---

## 版本与校验

| 项 | 值 |
| --- | --- |
| 版本 | 13.2.1 |
| 安装包 | Lunath_Box_13.2.1.exe |
| 大小 | 162,389,504 字节（154.9 MB） |
| SHA256 | `3052DABA3D334C74FD0CCD863EDDD41E6076EB78F1500D4A86BD21D6EFAB9723` |
| 下载直链 | https://gitcode.com/Lunath/Lunath_Box/releases/download/v13.2.1/Lunath_Box_13.2.1.exe |
| 下载页 | https://box.lunath.cn/download.html |

校验命令：

```powershell
Get-FileHash .\Lunath_Box_13.2.1.exe -Algorithm SHA256
```

---

## 官网与在线体验

- 官网：https://box.lunath.cn
- 在线体验（浏览器里直接点，不用装）：https://box.lunath.cn/demo/
- 更新日志：https://box.lunath.cn/changelog.html
- 使用文档：https://box.lunath.cn/docs.html


---

## v13.2.1 更新摘要

- 安装器与卸载器统一同一套界面；卸载前先列占用进程，确认后再关闭继续。
- 安装器首页新增「创建快捷方式」「安装后删除安装包」；覆盖安装沿用旧快捷方式位置。
- 卸载器取得管理员权限，修复 Program Files 下删除失败。
- 修复启动白屏、「通透质感」开关无效、更新日志页加载白点与页脚提前显示。
- 浏览器扩展改走商店分发并新增「从商店获取」入口；公告支持手动刷新与正文链接跳转。

## v13.2.0 更新摘要

- 启动进程优化支持整文件夹导入，并新增「一键清空永久项」。
- 文件工具箱新增 11 种编码/转义工具；新增 AI 定制优化，密钥只留在内存。
- 动态壁纸改为后台准备与壁纸库，导入不再假死，停止后恢复桌面并清理残留。
- 截图识字改为截屏、拖选自动识别、复制结果三步；下拉选择器、准心与悬浮框排版统一。
- 修复文件夹批量添加丢失、壁纸导入/状态/恢复异常、识字空结果、图标发糊与官网演示图未更新等问题。

## v13.0.2 更新摘要

- 动态壁纸支持常见视频格式导入，不兼容时自动转换，不覆盖原视频。
- 下载加速扩展加入同款图文安装教程，设置页与安装完成页都能直接打开。
- 云更新下载增加安装包完整性校验（大小 + SHA-256）。
- 全站下拉选择器统一适配主题、键盘操作与展开方向。
- 修复顶部偶发蓝线、下拉展开遮挡与错位、云更新检查与下载异常、视频壁纸导入中断残留等问题。

完整条目见 [文档/CHANGELOG.md](文档/CHANGELOG.md)。

---

## 常见问题

**安装时提示“Windows 已保护你的电脑”**
安装包未做代码签名，选择“更多信息 → 仍要运行”即可。

**浏览器提示“保留文件”**
安装包体积较大且未签名，浏览器会提示保留，选择“保留”后正常安装。

**安装需要管理员权限**
安装器要写入安装目录、注册卸载信息并创建快捷方式，属于正常行为。

**扩展装不上或提示“不受信任”**
使用随包附带的图文教程手动加载；商店版本上线后可一键安装。

**硬件读数不全**
部分传感器依赖驱动与主板支持，笔记本双显卡请在内置工具中切换独显/核显查看。

---

## 反馈

- 问题反馈：https://box.lunath.cn/feedback/
- 仓库 Issue：https://gitcode.com/Lunath/Lunath_Box/issues

提交问题时请附上系统版本、显卡型号、复现步骤与截图，涉及硬件读数请导出报告。

---

## 许可证与致谢

- 本项目遵循 **GPL-3.0**，详见 [文档/LICENSE](文档/LICENSE) 与 [文档/LEGAL.md](文档/LEGAL.md)。
- 上游项目：[NexBox](https://github.com/MuLiuSaMa/NexBox)（作者：木流老师 / MuLiuSaMa）。
- 第三方组件与素材来源见 [OPEN_SOURCE_NOTICES.md](前端源码/客户端/OPEN_SOURCE_NOTICES.md)。

## 免责声明

本项目为个人维护的开源工具，按“现状”提供，不对因使用造成的系统改动、数据丢失或账号风险承担责任。涉及系统优化与显示调整的功能都会写入可回滚记录，请在了解影响后再执行。
