@echo off
chcp 65001 >nul
setlocal
rem 浏览器扩展一键安装 · 企业策略 ExtensionInstallForcelist 方式（免解压、免开发者模式）
rem 与客户端「设置 → 下载器扩展」同一机制：只写 HKCU 用户级策略，无需管理员权限。
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
endlocal
