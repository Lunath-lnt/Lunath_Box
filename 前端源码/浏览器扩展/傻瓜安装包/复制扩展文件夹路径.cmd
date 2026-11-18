@echo off
powershell -NoProfile -Command "Set-Clipboard -Value (Join-Path '%~dp0' '扩展\Lunath_Download_Expand')"
echo 已复制扩展文件夹路径，去扩展页直接粘贴即可。
echo %~dp0扩展\Lunath_Download_Expand
pause
