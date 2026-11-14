# Lunath Box

为 PC 游戏玩家打造的一站式游戏工具箱：硬件监控 / 系统优化 / 显示增强 / 游戏辅助 / 音乐播放器 / Steam 库管理。

基于 [NexBox](https://github.com/MuLiuSaMa/NexBox)（原作者木流老师，账号 MuLiuSaMa）二次开发，遵循 GPL-3.0 开源，保留原作者署名。

当前版本：**12.8.2**（2026-11-13）

## 下载与链接

| 内容 | 链接 |
| --- | --- |
| Windows 安装包 12.8.1 | https://zl.lunath.top:8445/lzyyx/lunathbox1281 |
| 浏览器扩展 CRX 1.1.0 | https://zl.lunath.top:8445/lzyyx/lunathboxcrx110 |
| 官网 / 云更新入口 | https://lunath.top:8445/download.html |
| 在线体验演示站 | https://lunath.top:8445/demo/ |
| 更新日志 | https://lunath.top:8445/changelog.html |
| 使用文档 | https://lunath.top:8445/docs.html |
| 问题反馈 | https://lunath.top:8445/feedback/ |
| 心境心声墙 | https://lunath.top:8445/love.html |
| 发行版页面 | https://gitcode.com/Lunath/Lunath_Box/releases |
| 木流老师的 NexBox 原仓库 | https://github.com/MuLiuSaMa/NexBox |

> 客户端内置云更新检查，会从官网同步最新版本信息与官方下载链接；443 端口不稳定时统一使用 8445 备用入口。

## 本版更新（12.8.1，含 12.8.0）

- 新增：浏览器扩展支持拖拽安装，弹窗显示桌面端连接状态、客户端版本与云端扩展信息
- 新增：在线体验演示站，可在网页中试用主要界面
- 新增：下载器支持历史记录、线程数记忆、动态多线程加速，断点续传与写盘更稳
- 优化：写盘与刷盘策略、界面间距与换行、启动加载、显卡名称下拉浮层、安装器旧版本清理
- 修复：扩展连接与状态误报、白屏自愈、内部报错外露、窗口尺寸恢复、显卡下拉遮挡、壁纸偶发不显示

完整分组日志见官网更新日志页与仓库 `文档/更新日志.txt`。

## 目录结构

- `前端源码/客户端/` —— 桌面客户端工程（TypeScript/TSX + Rust/Tauri，含安装器与卸载器子工程）
- `前端网页源码/` —— 官网面向访客的页面源码（首页、下载页、更新日志页、文档页、反馈页）
- `浏览器扩展/` —— CRX 扩展源码
- `图标/` —— 各端应用图标、安装器图标、外设品牌图标与网页标签图标
- `文档/` —— 开发进度记录、更新日志、LICENSE、版权声明与整理规则

开源仓库只包含公开源码：不含管理端、发布安装包、服务器连接实现、密钥或真实凭据。

## 版本迭代约定

版本号遵循语义化版本 `主.次.补丁`，每段到 999 才进位。版本号的唯一真值是 `前端源码/客户端/package.json`，构建前由 `scripts/sync-version.mjs` 注入客户端、安装器、卸载器共 11 份清单，`prebuild` 门禁自动校验一致性。

```bash
cd 前端源码/客户端
npm run version:set 12.8.1    # 一处改，全树同步
npm run version:check         # 只校验，不写
```

## 构建说明

公开源码出于第三方许可与体积考虑不包含部分运行组件，构建前需自行补齐或本地编译，详见 [OPEN_SOURCE_NOTICES.md](../前端源码/客户端/OPEN_SOURCE_NOTICES.md)。

```bash
cd 前端源码/客户端
npm install
npx tsc --noEmit          # 前端类型检查
npm run tauri:dev         # 开发调试
npm run tauri:build       # 产出桌面端程序（prebuild 自动校验版本一致性）
```

## 开源许可

GPL-3.0。NexBox 原作者：木流老师（账号 MuLiuSaMa）。第三方组件许可见 [OPEN_SOURCE_NOTICES.md](../前端源码/客户端/OPEN_SOURCE_NOTICES.md)。
