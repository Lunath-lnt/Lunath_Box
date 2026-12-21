# Lunath Box 自解压安装器（发布用）

交付给用户的 **Lunath_Box_<version>.exe** 必须由本目录的 Tauri 安装器工程产出，
**不要**用主程序的 "tauri build --bundles nsis"：那个是 per-user 的普通 NSIS 包，
会装到 %LOCALAPPDATA%\Lunath Box、图标是 NSIS 默认图标（不是 Lunath 图标）、
也不会覆盖 C:\Program Files\LunathBox 下的旧版本，用户装完看到的还是旧版。

## 正确发布流程

    cd 源码\客户端\installer
    powershell -NoProfile -ExecutionPolicy Bypass -File build-release.ps1

链路（缺任何一步都会重演历史事故）：

1. client      前端 dist；内容指纹未变时由 scripts\build-cache.mjs 跳过 Vite 重建
2. main        主程序 release exe -> src-tauri\target\release\lunathbox.exe（直接调用本地 Tauri CLI，不再由 Tauri 重复构建前端）
3. uninstaller 卸载器 release exe -> uninstaller\src-tauri\target\release\uninstlunathbox.exe
   漏掉这步时 pack-payload.ps1 会直接 throw；以前就是因为没人构建卸载器而沿用旧 payload，
   最后 12.8.0 的安装包里装的还是 12.7.0。
4. payload     pack-payload.ps1 用 SmallestSize 生成 installer\src-tauri\payload.zip
   （带版本断言：载荷里的 lunathbox.exe / uninstlunathbox.exe 的 FileVersion 必须等于
   客户端 package.json 的 version，否则 throw；缺 monitor\LunathBoxMonitor.exe 也 throw）
5. installer   build-installer.ps1 先编译不含载荷的安装器基座，再用
   tools\append-payload.mjs 把 payload.zip 原样追加到 PE 尾部，复制到
   发行包\Lunath_Box_<version>.exe，同时校验图标组、requireAdministrator 清单、版本资源
6. verify      tools\verify-package.ps1 复核：图标 / 清单 / 自解压结构（内嵌 payload.zip）/
   载荷内主程序与卸载器版本，并比对 exe 尾部载荷的 SHA256 与 payload.zip 是否一致。

载荷不再通过 `include_bytes!` 进入 Rust 编译器；它只是同一套 547 个安装文件的压缩包，
换载荷不会触发安装器 Rust 重编。主程序、卸载器、安装器各自使用独立 Cargo target。

只想重跑后半段：

    powershell -NoProfile -ExecutionPolicy Bypass -File build-release.ps1 -Stage payload,installer,verify

## 升级/覆盖行为（installer.rs）

- requireAdministrator（清单里声明），装到 %ProgramFiles%\LunathBox，写
  HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox，属 per-machine。
- 已装过就在原安装目录就地覆盖（注册表 InstallLocation 优先）。
- 装前 taskkill /F /T 结束正在运行的 lunathbox.exe 及其监控子进程，避免文件占用。
- 清掉历史遗留：Inno 的 unins000.*、改名残留 NexBoxMonitor.exe。
- 清掉“游离副本”：曾被误交付的 per-user NSIS 安装（%LOCALAPPDATA%\Lunath Box 等）、
  它在 HKCU 下的卸载项、以及指向它的死快捷方式，保证机器上只留一份。
- 快捷方式四个位置先删后建（用户桌面 / Public 桌面 / ProgramData 开始菜单 / 用户开始菜单），
  新建的用户桌面 + ProgramData 开始菜单快捷方式都指向新安装目录。

## 本地回归

    # 覆盖升级 + 不留双份（会临时摆一份旧 12.7.0，跑完自动清理）
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\test-upgrade.ps1 -InstallerExe ..\..\..\发行包\Lunath_Box_14.0.0.exe -ExpectedVersion 14.0.0 -BackupDir <旧安装备份>

    # 看 exe 资源（图标组 / 清单等级 / 版本）
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\Get-ExeResources.ps1 -Path ..\..\..\发行包\Lunath_Box_14.0.0.exe
