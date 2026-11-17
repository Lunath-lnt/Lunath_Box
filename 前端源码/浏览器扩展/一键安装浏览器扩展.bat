@echo off
chcp 65001 >nul
rem 统一入口：旧版独立安装逻辑已废弃，全部转交「安装扩展.cmd」
call "%~dp0安装扩展.cmd"
