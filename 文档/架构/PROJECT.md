# 项目结构

## 公开仓库组成

| 目录 | 技术栈 | 说明 |
| --- | --- | --- |
| `发行源码/` | Tauri v2 + React + TypeScript + Rust | 桌面客户端、安装器、卸载器、监控桥接与下载引擎 |
| `用户网页源码/` | 静态 HTML + CSS + JS | 公开官网、文档、下载页、更新日志、演示站与静态资源 |
| `扩展源码/` | JS + Manifest V3 | 浏览器下载接管扩展、傻瓜安装包与商店提审材料 |
| `图标/` | PNG / ICO / SVG | 程序图标与公开图标资源 |
| `文档/` | Markdown / TXT | 公开更新日志、架构、发布流程、协议与安全说明 |

管理端网页、管理端服务、部署脚本与 `cloudlink` 服务端属于闭源范围，不在本仓库中。其边界见 `文档/协议/闭源范围说明.md`。

## 客户端源码分布

| 位置 | 内容 |
| --- | --- |
| `src/` | React 页面、组件、上下文、Hooks 与公共库 |
| `src/locales/` | 简体中文、繁体中文、英语、日语、德语、法语语言包 |
| `src-tauri/src/` | Rust 后端：系统优化、显示、下载、硬件监控、存储清理、右键菜单、扩展桥接、WebView 守护等 |
| `src-tauri/nx-dl-engine/` | 多线程下载引擎，含 FluxDown 衍生代码（AGPL-3.0） |
| `installer/` | 安装器前端与 Rust 安装逻辑、载荷打包、自解压与验收工具 |
| `uninstaller/` | 卸载器前端与 Rust 清理逻辑 |
| `monitor/` | C# 传感器桥接源码，构建输出不进入公开仓库 |
| `scripts/` | 版本同步、构建缓存、开源打包与密钥扫描脚本 |

## 客户端数据与安全边界

- 客户端通过 `src/lib/site.ts` 访问公开官网与更新接口，默认主口为 `https://box.lunath.cn`，同机备用口为 `https://box.lunath.cn:1314`。
- 云盘直链客户端只负责登录会话、提交分享链接与展示结果；解析器、Cookie 托管和管理接口属于闭源服务端。
- 客户端不读取与功能无关的用户文件；浏览器扩展仅处理用户主动触发的下载接管。
- 详细安全设计见 `文档/协议/云盘直链安全说明.md`。

## 公开官网页面

`index.html`、`download.html`、`changelog.html`、`docs.html`、`love.html`、`feedback/`、`author.html`、`demo/` 与共享样式/脚本。导航不展示作者与问题反馈入口，但页面本体保留；客户端问题反馈使用内置弹窗。

## 构建产物

`node_modules/`、`dist/`、`dist-demo/`、`target/`、`bin/`、`obj/`、`payload.zip`、安装包与第三方不可再分发二进制不进入公开仓库。构建与本地依赖补齐方式见 `文档/工具/RELEASE.md` 与 `发行源码/OPEN_SOURCE_NOTICES.md`。
