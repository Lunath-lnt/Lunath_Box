# Lunath Box

为 PC 游戏玩家打造的一站式游戏工具箱：硬件监控 / 系统优化 / 显示增强 / 游戏辅助 / 音乐播放器 / Steam 库管理。基于木流老师的 [NexBox](https://github.com/MuLiuSaMa/NexBox) 二次开发，遵循 GPL-3.0 开源并保留原作者署名。

**当前版本：12.8.2**（2026-11-14）

## 下载

| 内容 | 链接 |
| --- | --- |
| Windows 安装包（12.8.2）· 主下载 | https://zl.lunath.top:8445/lzyyx/lunathbox1282 |
| Windows 安装包（12.8.2）· 备用 | https://gitcode.com/Lunath/Lunath_Box/releases/download/v12.8.2/Lunath_Box_12.8.2.exe |
| 浏览器扩展（CRX 1.2.1） | https://lunath.top:8445/downloads/LunathBox-Extension-1.2.1.crx |
| 官网 / 云更新 | https://lunath.top:8445/download.html |
| 更新日志 | https://lunath.top:8445/changelog.html |
| 在线体验演示站 | https://lunath.top:8445/demo/ |

> 若 443 端口连接不稳定，官网与下载链接均可使用 8445 备用入口。

## 本版更新（v12.8.2）

- 新增：安装器界面整页重写（四步向导 + 品牌区 + 卡片化分区），安装进度改为后端真实事件驱动
- 新增：官网「新境」专区，官网版网页内直接体验、程序版走客户端「心境」窗口，两版同一内容源
- 优化：官网下载页重做（主卡/安装步骤/备用地址/更新日志摘要）
- 修复：次元玻璃侧栏首尾裁切、窗口关闭键悬停不可见、下滑白色渐隐带、内置工具 BETA 徽标遮挡标题
- 删除：不再交付免安装主程序，发布版只保留安装程序一个 exe

客户端内置云更新检查，会从官网同步最新版本信息与官方下载链接；完整日志见官网更新日志页。

## 源码结构

- `前端源码/客户端/` —— Tauri + React 桌面客户端
- `前端网页源码/` —— 官网页面源码
- `浏览器扩展/` —— CRX 扩展源码
- `图标/`、`文档/` —— 图标与项目文档

## 构建

桌面客户端需要 Node.js、Rust 与 MSVC 构建环境；依赖安装后执行 `npm run build` 与 `npm run tauri:build`。开源内容不含管理端、发布包、服务器连接实现及任何真实凭据。

## 许可

GPL-3.0，详见 [LICENSE](文档/LICENSE)。原作者木流老师（MuLiuSaMa）署名保留。
