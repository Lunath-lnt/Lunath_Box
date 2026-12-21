Lunath Box 14.0.0 开源与版权说明

本项目是基于木流老师的 NexBox 二次开发版本，主体按 GPL-3.0 发布。
原项目地址：https://github.com/MuLiuSaMa/NexBox

本版本在既有基础上完成了界面动效与精细度收口、安装器与卸载器修复、PawnIO 驱动安装修复、
存储清理白名单与重解析点防护、右键菜单扩展、内置问题反馈、官网演示站修复、
云盘直链解析、30 天回收站与管理接口配套、硬件与显示工具增强，以及页面刷新与后台稳定性修复。
完整许可证文本见交付文档目录中的 `LICENSE.md`。

分发本项目或修改版本时，请保留 `LICENSE.md`、原项目版权与作者信息、源码中的第三方许可证和
免责声明，并提供对应的完整源代码。`nx-dl-engine` 含有来自 FluxDown 的 AGPL-3.0 相关代码；
React、Chart.js、Tauri、Rust 生态库、`winapp2.ini` 及其他组件仍按各自许可证执行。

一、公开源码中不包含的运行组件

以下文件因许可证、再分发授权或体积原因不进入公开源码仓库，本地构建前需从合法来源获取、
自行编译，或从官方发行包中解出对应版本后放到指定位置：

- `nvidiaProfileInspector.exe`、`nvidiaProfileInspector.exe.config`、`Reference.xml`
  NVIDIA 配置工具第三方文件，构建时随包放入客户端根目录。
- `R560-developer/amd64/nvapi64.lib`
  NVIDIA SDK 导入库，公开源码不包含，需从合法 SDK 获取后放回原路径。
- `src-tauri/resources/binaries/PawnIO_setup.exe`
  PawnIO 驱动安装器，第三方二进制，公开源码不包含。
- `src-tauri/resources/binaries/icc-tools/` 下的
  `DVChange.exe`、`GammaAdjust.exe`、`GammaApplier.exe`、`icc_gen.exe`、`xcalib.exe`
  ICC 与亮度调节第三方命令行工具集。
- `src-tauri/resources/binaries/fxvad/` 下的
  `fxvad.sys`、`fxvad.inf`、`fxvadntamd64.cat`、`fxdevcon64.exe`
  虚拟音频驱动预编译组件；仓库只保留 `presets/` 文本数据。
- `src-tauri/resources/qishui-auth/` 下的
  `bdms.node`、`metasecml.dll`、`node.exe`
  音乐平台签名所需专有二进制，无再分发授权，禁止公开分发；JS/HTML 包装层按仓库现状保留。
- `src-tauri/resources/binaries/ffmpeg/ffmpeg.exe`、`ffprobe.exe`
  官方发行包按 GPL-3.0 随附的 FFmpeg 可执行文件；公开源码保留 `LICENSE` 与源码获取说明。
- `monitor/bin/Release/net48/`、`tools/bin/`、`tools/obj/`
  C# 传感器服务与工具的编译输出，可由仓库内源码重新构建。
- `installer/src-tauri/payload.zip`
  打包流程生成的中间载荷，不进入源码仓库。
- 所有 `.exe`、`.dll`、`.sys`、`.node`、`.lib`、`.pdb`、`.cat` 以及构建缓存均由
  客户端源码根目录的 `scripts/package-opensource.ps1` 排除。

传感器服务是主程序读取 CPU、显卡、硬盘实时数据的子进程，构建安装包前必须先编译：

```powershell
cd 客户端源码目录
dotnet build monitor/LunathBoxMonitor.csproj -c Release
```

产物为 `monitor/bin/Release/net48/LunathBoxMonitor.exe`。`installer/pack-payload.ps1`
会检查该文件，缺失时直接中止，不会静默产出缺少监控组件的安装包。

二、构建完整性自检

补齐本地依赖后，可在 `客户端源码目录/src-tauri` 检查 Tauri 资源声明是否完整：

```powershell
node -e "for(const r of require('./tauri.conf.json').bundle.resources){const p=require('path').resolve('.',r.replace(/\/\*$/,''));try{require('fs').statSync(p)}catch(e){console.log('缺失 '+r)}}"
```

三、其他

- 未确认再分发授权的动漫图片、游戏素材、品牌图标与字体不应直接放入公开发行包。
- 管理端上传的背景图与用户图片属于运行时内容，不内置在公开发行包中，也不改变源码许可证。
- 公开源码不包含服务器地址凭据、管理员口令、密钥、Cookie、访客数据或运行数据库。
- 管理端网页、管理端服务、部署脚本与 `cloudlink` 服务端属于闭源范围，不随本仓库发布。
- 公开仓库入口：https://gitcode.com/Lunath/Lunath_Box

四、动态壁纸视频兼容转换组件

动态壁纸的全格式导入依赖随安装包分发的 FFmpeg / FFprobe（Gyan.FFmpeg 9.0.2
essentials_build，Windows x64）。该组件按 GPL-3.0 授权，发行包内附带 `LICENSE`
全文，源码位于 https://github.com/FFmpeg/FFmpeg 。分发时请保留本声明与 FFmpeg LICENSE，
并按许可证提供对应源码或源码获取方式。

FFmpeg 仅用于把用户选择的视频转换为 WebView2 可播放的 MP4/WebM 缓存，不覆盖、不修改、
不删除用户源视频。
