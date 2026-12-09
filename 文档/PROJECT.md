# 项目结构

## 四个端

| 端 | 目录 | 技术栈 | 说明 |
|---|---|---|---|
| 桌面客户端 | `前端源码/客户端` | Tauri v2 + React + TypeScript + Rust | 主程序；`installer/` 是安装器，`uninstaller/` 是卸载器，`src-tauri/nx-dl-engine` 是下载引擎 |
| 官网 | `前端网页源码/public` | 静态 HTML + CSS + JS | 部署到服务器 `/opt/box-backend/public`，由 nginx 直发静态 + 后端代理 |
| 管理端 | `管理端源码` | Node.js（`server.cjs`）+ HTML/CSS/JS | 后端默认监听 `127.0.0.1:5216`；配置与运行时数据在 `管理端源码/data` |
| 管理端网页 | `管理端网页源码` | HTML + CSS + JS | 管理端页面源文件 |
| 浏览器扩展 | `前端源码/浏览器扩展` | JS + Manifest V3 | 下载嗅探与客户端桥接，CRX 由安装器内置 |

## 客户端源码分布

| 位置 | 内容 |
|---|---|
| `src/` | React 页面与组件（TS/TSX），`pages/` 下按功能分页 |
| `src-tauri/src/` | Rust 后端：系统优化、显示、准星、下载、监控、安全审计等模块 |
| `src-tauri/nx-dl-engine/` | 多线程下载引擎（含 FluxDown 衍生代码，AGPL-3.0） |
| `installer/` | 安装器（Tauri 前端 + Rust 载荷解压） |
| `uninstaller/` | 卸载器（Tauri 前端 + Rust 清理） |
| `src/lib/` | 前端公共逻辑：站点基址、外观档位、更新检查、演示 mock |
| `src/locales/` | 多语言文案 |

## 官网页面

`index.html`（首页，含 `styles.index.css` + `styles.home.css` 两份样式）、`download.html`、`changelog.html`、`author.html`、`docs.html`、`love.html`（心境/新境）、`feedback/`、`demo/`。

## 站点基址

客户端所有对外请求走 `src/lib/site.ts` 的 `BOX_BASES`：`https://box.lunath.cn`（443）主、`https://box.lunath.cn:1314` 备；连接超时 4 秒、请求超时 12 秒。每个基址失败后按递增间隔重试，再顺序兜底。
