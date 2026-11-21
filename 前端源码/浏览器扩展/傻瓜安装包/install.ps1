param([switch]$PrepareOnly)
$ErrorActionPreference = 'Stop'
$extDir = Join-Path $PSScriptRoot '扩展\Lunath_Download_Expand'
$guide = Join-Path $PSScriptRoot '图文教程.html'
if (-not (Test-Path -LiteralPath (Join-Path $extDir 'manifest.json'))) {
  Write-Host '扩展目录不完整：缺少 manifest.json。请先完整解压安装包。'
  exit 1
}
Set-Clipboard -Value $extDir
Write-Host ('已复制扩展文件夹路径：' + $extDir)
Write-Host '接下来：打开开发人员模式 → 加载解压缩的扩展 → 粘贴路径。'
if ($PrepareOnly) { exit 0 }
Start-Process $guide
