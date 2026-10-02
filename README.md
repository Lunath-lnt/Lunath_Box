# Lunath Box

为 PC 游戏玩家打造的一站式游戏工具箱：硬件监控 / 系统优化 / 显示增强 / 游戏辅助 / 音乐播放器 / Steam 库管理。

基于 [NexBox](https://github.com/MuLiuSaMa/NexBox)（原作者木流老师，账号 MuLiuSaMa）二次开发，遵循 GPL-3.0 开源，保留原作者署名。

当前版本：**10.7.1**

## 相关链接

- 官网首页: https://box.lunath.top/
- 下载页（推荐入口，随版本自动更新）: https://box.lunath.top/download.html
- 更新日志: https://box.lunath.top/changelog.html
- 使用文档: https://box.lunath.top/docs.html
- 问题反馈: https://box.lunath.top/feedback/
- 心境心声墙: https://box.lunath.top/love
- 发行版页面（源码存档 + 安装包附件）: https://gitcode.com/Lunath/Lunath_Box/releases
- 木流老师的 NexBox 原仓库: https://github.com/MuLiuSaMa/NexBox
- 原作者官网: https://nexbox.cn

## 目录结构

- [1纯源码](1纯源码/) —— 桌面客户端（TypeScript/TSX + Rust，含安装器与卸载器工程）与网站后端、官网页面、管理台源码
- [2发布版](2发布版/) —— 各版本发行文件说明（安装程序本体走发行版页面附件与官网直链，不进源码仓库）
- [3图标和UI](3图标和UI/) —— 各端应用图标、安装器 UI 源码与界面资源
- [4进度日志与开源许可](4进度日志与开源许可/) —— 开发进度记录、更新日志、编程语言构成、LICENSE 与版权声明

## 版本迭代约定

版本号遵循语义化版本 `主.次.修订`：修订位到 9 之后进位到次版本号，即 10.0.9 的下一版是 **10.1.0**，不存在 10.0.10。

版本号的唯一真值是 `1纯源码/客户端/package.json`，构建前由 `scripts/sync-version.mjs` 注入客户端、安装器、卸载器共 11 份清单（各自的 package.json / tauri.conf.json / Cargo.toml / Cargo.lock）。三处 `prebuild` 门禁会在打包前自动校验一致性，不一致直接失败，不允许手改单个文件来"对齐"：

```bash
cd 1纯源码/客户端
npm run version:set 10.1.0    # 一处改，全树同步
npm run version:check         # 只校验，不写
```

每次迭代：源码覆盖至 1纯源码，发行文件上传至 2发布版 与发行版页面并保留全部历史版本。

## 发行版页面怎么下载

打上 tag 后，GitCode 会自动生成 4 个**源码存档**附件（只含源码，不含安装程序）：

| 文件名 | 含义 |
| --- | --- |
| Source code (zip) | zip 格式源码包 |
| Source code (tar.gz) | tar.gz 格式源码包 |
| Source code (tar.bz2) | tar.bz2 格式源码包 |
| Source code (tar) | 未压缩 tar 源码包 |

普通用户要装软件请点 **Lunath_Box_X.Y.Z.exe**（安装程序，随发行版页面附件或官网下载页提供），不要下载上面四个源码包；想编译的开发者才需要源码包。

## 构建说明

公开源码出于第三方许可与体积考虑不包含部分运行组件（nvidiaProfileInspector、PawnIO、汽水签名专有二进制、icc-tools 可执行文件、C# 传感器服务编译输出等），构建前需从对应版本的发行包补齐，或在本地重新编译相应组件，详见 [OPEN_SOURCE_NOTICES.md](1纯源码/客户端/OPEN_SOURCE_NOTICES.md)。

```bash
cd 1纯源码/客户端
npm install
npx tsc --noEmit          # 前端类型检查
npm run tauri:dev         # 开发调试
npm run tauri:build       # 产出安装包（prebuild 自动校验版本一致性）
cd ../管理端
node --check server.cjs   # 后端语法检查
```

## 开源许可

GPL-3.0。NexBox 原作者：木流老师（账号 MuLiuSaMa）。第三方组件许可见 [OPEN_SOURCE_NOTICES.md](1纯源码/客户端/OPEN_SOURCE_NOTICES.md)。
