Lunath Box 13.1.0 开源与版权说明

本项目是基于木流老师的 NexBox 二次开发版本，主体按 GPL-3.0 发布。原项目地址：https://github.com/MuLiuSaMa/NexBox

本版本的修改包括六套可切换的界面风格（含次元玻璃风格与官网全站壁纸下发与自动轮换）、
游戏环境精修、在线音乐增强（倍速播放、睡眠定时）、存储清理与重建图标缓存、
键鼠测试与护眼休息提醒、页面按需加载与传感器轮询后台降耗、
传感器与显卡监控修复、下载线程设置、管理端配置、推荐工具配置、启动进程与游戏进程优化合并、以及相关问题修复。完整许可证文本见 LICENSE.md 文件。

分发本项目或修改版本时，请保留 LICENSE.md、原项目版权与作者信息、源码中的第三方许可证和免责声明，并提供对应的完整源代码。nx-dl-engine 中含有来自 FluxDown 的 AGPL-3.0 相关代码；React、Chart.js、winapp2.ini 及其他组件仍按各自许可证执行。

一、公开源码中不包含的运行组件

以下文件因许可证或体积原因不进公开源码仓库（由根目录与各工程的 .gitignore 排除），
本地构建前需从对应版本的发行包解出，或在本地自行编译/下载：

  nvidiaProfileInspector.exe / .config / Reference.xml
    NVIDIA 配置工具第三方可执行文件，构建时随包打进 resources
  src-tauri/resources/binaries/PawnIO_setup.exe
    PawnIO 反作弊驱动安装器，第三方分发
  src-tauri/resources/binaries/icc-tools/（DVChange.exe、GammaAdjust.exe、GammaApplier.exe、icc_gen.exe、xcalib.exe）
    ICC/亮度调节第三方命令行工具集
  src-tauri/resources/binaries/fxvad/（fxvad.sys、fxvad.inf、fxvadntamd64.cat、fxdevcon64.exe）
    虚拟音频驱动本体，第三方预编译组件，仓库内只保留 presets 数据；驱动文件从发行包补齐
  src-tauri/resources/qishui-auth/ 下 bdms.node、metasecml.dll、node.exe
    音乐平台签名所需的专有二进制，无再分发授权，禁止公开分发
  monitor/bin/Release/net48/、tools/bin|obj
    C# 传感器服务编译输出，可用仓库内源码重新编译得到
  安装器/卸载器的 payload.zip
    构建中间产物，由打包流程生成

传感器服务是主程序读取 CPU/显卡/硬盘实时数据的子进程，必须编译好再打包，否则装完显卡监控是空的：

  cd 发行源码
  dotnet build monitor/LunathBoxMonitor.csproj -c Release
  # 产物 monitor/bin/Release/net48/LunathBoxMonitor.exe（x64，目标框架 .NET Framework 4.8）

打包脚本 installer/pack-payload.ps1 在第 4 步检查这个文件，缺失会直接中断，不会静默产出无监控的安装包。

二、构建完整性自检

  cd 发行源码/src-tauri
  node -e "for(const r of require('./tauri.conf.json').bundle.resources){const p=require('path').resolve('.',r.replace(/\/\*$/,''));try{require('fs').statSync(p)}catch(e){console.log('缺失 '+r)}}"

逐行输出"缺失 ..."即为需要补齐的项；无输出表示可构建。

三、其他

未确认再分发授权的动漫图片、游戏素材、品牌图标不应直接放入公开发行包。
管理端上传的背景图与用户图片属于运行时内容，不内置在公开发行包中，也不改变本项目源码许可证。
公开源码不含任何服务器地址、口令、密钥与访客数据；部署所需的配置项由部署脚本在服务器本机生成。

项目开源入口：https://gitcode.com/Lunath/Lunath_Box

四、动态壁纸视频兼容转换组件

动态壁纸的全格式导入依赖随安装包分发的 FFmpeg / FFprobe（Gyan.FFmpeg 9.0.2 essentials_build，Windows x64）。该组件随包附带 GPL-3.0 LICENSE 全文（具体以 FFmpeg LICENSE 文件为准）授权，源码位于 https://github.com/FFmpeg/FFmpeg。分发本项目时请保留本声明与 FFmpeg LICENSE 文件，并按许可证提供对应源码或源码获取方式。

FFmpeg 仅用于把用户选择的视频转换为 WebView2 可播放的 MP4/WebM 缓存，不覆盖、不修改、不删除用户源视频。
