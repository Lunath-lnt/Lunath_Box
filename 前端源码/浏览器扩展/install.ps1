$ErrorActionPreference = 'Stop'
$manual = Join-Path $PSScriptRoot '傻瓜安装包\install.ps1'
if (-not (Test-Path -LiteralPath $manual)) { throw '缺少傻瓜安装包\install.ps1' }
& $manual
