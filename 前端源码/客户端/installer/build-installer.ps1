param(
    [string]$Root = (Split-Path $PSScriptRoot),
    [switch]$SkipBuild
)

# 产出交付用自解压安装器: 发布版\Lunath_Box_<version>.exe
# 流水线: pack-payload.ps1 (生成 payload.zip) -> 本脚本 (编译并改名 + 校验 + SHA256)
# 版本真值: 客户端 package.json (scripts\sync-version.mjs 同步其余 10 处)
$ErrorActionPreference = "Stop"
$InstallerProject = "$Root\installer"
$ReleaseDir = Join-Path (Resolve-Path "$Root\..\..").Path '发布版'
if (-not (Test-Path -LiteralPath $ReleaseDir)) { New-Item -ItemType Directory -Path $ReleaseDir -Force | Out-Null }

$ClientVersion = (Get-Content "$Root\package.json" -Raw | ConvertFrom-Json).version
$CargoVersion = (Select-String -Path "$Root\src-tauri\Cargo.toml" -Pattern '^version\s*=\s*"(.+)"').Matches[0].Groups[1].Value
if ($ClientVersion -ne $CargoVersion) {
    throw "版本不一致: package.json=$ClientVersion 而 src-tauri\Cargo.toml=$CargoVersion；先跑 node scripts\sync-version.mjs"
}
Write-Host "Main app version: $ClientVersion" -ForegroundColor Cyan

$payloadZip = "$InstallerProject\src-tauri\payload.zip"
if (-not (Test-Path -LiteralPath $payloadZip)) {
    throw "缺少 $payloadZip：先跑 installer\pack-payload.ps1"
}
$payloadAge = (Get-Item -LiteralPath $payloadZip).LastWriteTime
Write-Host ("payload.zip: {0:N1} MB, {1}" -f ((Get-Item -LiteralPath $payloadZip).Length / 1MB), $payloadAge) -ForegroundColor Cyan

if (-not $SkipBuild) {
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "npm 不在 PATH 里" }
    Push-Location $InstallerProject
    try {
        # PS 5.1 的坑: npm 往 stderr 写 warn 时, 在 $ErrorActionPreference='Stop' 下会被
        # 当成终止性错误把脚本打断(表面现象是构建成功后脚本静默退出、产物没搬走)。
        # 这里临时放宽并把 stderr 并回 stdout。
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            & npm run tauri:build -- --no-bundle 2>&1 | ForEach-Object { Write-Host $_ }
        } finally {
            $ErrorActionPreference = $prevEap
        }
        if ($LASTEXITCODE -ne 0) { throw ("Installer build failed, exit=" + $LASTEXITCODE) }
    } finally {
        Pop-Location
    }
}

# 与 pack-payload.ps1 一致: 设了 CARGO_TARGET_DIR 时产物在共享目标目录里
$TargetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "$InstallerProject\src-tauri\target" }
$builtExe = Join-Path $TargetDir "release\lunathbox-installer.exe"
if (-not (Test-Path -LiteralPath $builtExe)) { throw "未找到构建产物: $builtExe" }

# 验收前置检查: 图标组 + requireAdministrator 清单 + 版本号
$verifyOut = & "$PSScriptRoot\tools\Get-ExeResources.ps1" -Path $builtExe
$verifyOut | ForEach-Object { Write-Output $_ }
$joined = $verifyOut -join [string][char]10
if ($joined -notmatch 'ICON_VERDICT\s*:\s*OK') { throw "安装器 exe 没有图标组(资源管理器里会显示白图标/NSIS 默认图标)，先检查 bundle.icon" }
if ($joined -notmatch 'MANIFEST LEVEL : requireAdministrator') { throw "安装器不是 requireAdministrator，装不进 Program Files、也写不了 HKLM 卸载项" }

$actualVersion = (Get-Item -LiteralPath $builtExe).VersionInfo.FileVersion
if ($actualVersion -ne $ClientVersion) { throw "安装器版本资源=$actualVersion，期望 $ClientVersion" }

$outputName = "Lunath_Box_$ClientVersion.exe"
$outputPath = Join-Path $ReleaseDir $outputName
Copy-Item -LiteralPath $builtExe -Destination $outputPath -Force

# §3.3 交付只保留安装程序: 历史上手工拷进 发布版 的免安装 exe 一律清掉(进回收站, 可还原)。
# pack-payload.ps1 仍然需要主程序 exe 当载荷, 所以只清交付目录, 不动构建中间产物。
$staleMain = @(Get-ChildItem -LiteralPath $ReleaseDir -Filter '*_主程序.exe' -File -ErrorAction SilentlyContinue)
foreach ($stale in $staleMain) {
    Add-Type -AssemblyName Microsoft.VisualBasic
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($stale.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin')
    Write-Host ("已移除非交付物(进回收站): " + $stale.Name) -ForegroundColor Yellow
}

$hash = (Get-FileHash -LiteralPath $outputPath -Algorithm SHA256).Hash
$size = (Get-Item -LiteralPath $outputPath).Length
$nl = [Environment]::NewLine
$shaText = "文件: $outputName" + $nl + "SHA256: $hash" + $nl + "大小: $size bytes" + $nl + "生成时间: " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
Set-Content -LiteralPath (Join-Path $ReleaseDir "SHA256_$ClientVersion.txt") -Value $shaText -Encoding UTF8

Write-Host ""
Write-Host "=== SUCCESS ===" -ForegroundColor Green
Write-Host "Output: $outputPath" -ForegroundColor Green
Write-Host ("Size  : {0:N1} MB ({1} bytes)" -f ($size / 1MB), $size) -ForegroundColor Green
Write-Host "SHA256: $hash" -ForegroundColor Green
