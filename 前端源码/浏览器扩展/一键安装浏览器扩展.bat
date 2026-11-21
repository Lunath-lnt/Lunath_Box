@echo off
chcp 65001 >nul
rem 统一进入共享扩展 1.2.2 的手动图文安装，不写注册表。
call "%~dp0傻瓜安装包\安装扩展.cmd"
