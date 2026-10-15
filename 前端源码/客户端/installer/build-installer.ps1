param([string]$Root = (Split-Path $PSScriptRoot))

$ErrorActionPreference = "Stop"
$InstallerProject = "$Root\installer"

# Read version from main project's Cargo.toml
$mainCargo = "$Root\src-tauri\Cargo.toml"
$version = (Select-String -Path $mainCargo -Pattern '^version\s*=\s*"(.+)"').Matches[0].Groups[1].Value
Write-Host "Main app version: $version" -ForegroundColor Cyan

# Build installer (仅产出 exe, 跳过 msi/nsis 打包, 产物自解压安装器)
Set-Location $InstallerProject
npm run tauri:build -- --no-bundle
if ($LASTEXITCODE -ne 0) { throw "Installer build failed" }

# Rename output
# 与 pack-payload.ps1 一致: 设了 CARGO_TARGET_DIR 时产物在共享目标目录里
$TargetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "$InstallerProject\src-tauri\target" }
$builtExe = Join-Path $TargetDir "release\lunathbox-installer.exe"
$outputName = "Lunath_Box_${version}.exe"
$outputPath = "$InstallerProject\$outputName"

if (Test-Path $builtExe) {
    Copy-Item $builtExe $outputPath -Force
    $size = (Get-ChildItem $outputPath).Length
    Write-Host "`n=== SUCCESS ===" -ForegroundColor Green
    Write-Host "Output: $outputPath" -ForegroundColor Green
    Write-Host "Size: $('{0:N1}' -f ($size / 1MB)) MB" -ForegroundColor Green
} else {
    Write-Host "`n=== BUILD FAILED ===" -ForegroundColor Red
}
