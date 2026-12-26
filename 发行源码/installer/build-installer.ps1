param(
    [string]$Root = (Split-Path $PSScriptRoot),
    [switch]$SkipBuild
)

# 产出交付用自解压安装器: 发行版\Lunath_Box_<version>.exe
# 流水线: pack-payload.ps1 (生成 payload.zip) -> 本脚本 (编译并改名 + 校验 + SHA256)
# 版本真值: 客户端 package.json (scripts\sync-version.mjs 同步其余 10 处)
$ErrorActionPreference = "Stop"
$InstallerProject = "$Root\installer"
$RootParent = (Resolve-Path (Split-Path $Root)).Path
$GrandParent = Split-Path $RootParent -Parent
$DefaultReleaseDir = if ((Split-Path $RootParent -Leaf) -eq '源码' -and (Test-Path -LiteralPath (Join-Path $GrandParent '文档\公开'))) {
    Join-Path $GrandParent '发行包'
} else {
    Join-Path $RootParent '发行版'
}
$ReleaseDir = if ($env:LUNATHBOX_RELEASE_DIR) { $env:LUNATHBOX_RELEASE_DIR } else { $DefaultReleaseDir }
$PackageManager = if (Get-Command pnpm -ErrorAction SilentlyContinue) {
    'pnpm'
} elseif (Get-Command npm -ErrorAction SilentlyContinue) {
    'npm'
} else {
    $null
}
if (-not (Test-Path -LiteralPath $ReleaseDir)) { New-Item -ItemType Directory -Path $ReleaseDir -Force | Out-Null }

$ClientVersion = (Get-Content "$Root\package.json" -Raw | ConvertFrom-Json).version
$CargoVersion = (Select-String -Path "$Root\src-tauri\Cargo.toml" -Pattern '^version\s*=\s*"(.+)"').Matches[0].Groups[1].Value
if ($ClientVersion -ne $CargoVersion) {
    throw "版本不一致: package.json=$ClientVersion 而 src-tauri\Cargo.toml=$CargoVersion；先跑 node scripts\sync-version.mjs"
}
Write-Host "Main app version: $ClientVersion" -ForegroundColor Cyan

function Invoke-PackageCommand([string]$Dir, [string[]]$ArgList) {
    if (-not $PackageManager) { throw 'pnpm/npm 都不在 PATH 里，无法构建安装器前端' }
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    Push-Location $Dir
    try {
        & $PackageManager @ArgList 2>&1 | ForEach-Object { Write-Host $_ }
        $code = $LASTEXITCODE
    } finally {
        Pop-Location
        $ErrorActionPreference = $prevEap
    }
    if ($code -ne 0) { throw ($PackageManager + ' ' + ($ArgList -join ' ') + ' 失败, exit=' + $code) }
}

function Invoke-NodeCommand([string]$Dir, [string]$Script, [string[]]$ArgList) {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    Push-Location $Dir
    try {
        & node $Script @ArgList 2>&1 | ForEach-Object { Write-Host $_ }
        $code = $LASTEXITCODE
    } finally {
        Pop-Location
        $ErrorActionPreference = $prevEap
    }
    if ($code -ne 0) { throw ('node ' + $Script + ' 失败, exit=' + $code) }
}

$payloadZip = "$InstallerProject\src-tauri\payload.zip"
if (-not (Test-Path -LiteralPath $payloadZip)) {
    throw "缺少 $payloadZip：先跑 installer\pack-payload.ps1"
}
$payloadAge = (Get-Item -LiteralPath $payloadZip).LastWriteTime
Write-Host ("payload.zip: {0:N1} MB, {1}" -f ((Get-Item -LiteralPath $payloadZip).Length / 1MB), $payloadAge) -ForegroundColor Cyan

if (-not $SkipBuild) {
    if (-not $PackageManager) { throw "pnpm/npm 都不在 PATH 里" }
    Write-Host ("安装器前端包管理器: " + $PackageManager)
    if (-not (Test-Path -LiteralPath (Join-Path $InstallerProject 'node_modules'))) {
        if ($PackageManager -eq 'pnpm' -and (Test-Path -LiteralPath (Join-Path $InstallerProject 'pnpm-lock.yaml'))) {
            Invoke-PackageCommand $InstallerProject @('install', '--frozen-lockfile', '--reporter=append-only', '--config.strict-dep-builds=false')
        } else {
            Invoke-PackageCommand $InstallerProject @('ci', '--no-audit', '--no-fund', '--legacy-peer-deps')
        }
    }
    Push-Location $InstallerProject
    try {
        # 前端只在这里构建一次；内容未变化时跳过，避免 dist 时间戳触发 Tauri 重编。
        $cacheScript = Join-Path $Root 'scripts\build-cache.mjs'
        $stamp = Join-Path $InstallerProject '.build-cache\installer-frontend.sha256'
        $inputs = @('src', 'public', 'index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts')
        $distIndex = Join-Path $InstallerProject 'dist\index.html'
        $needsFrontend = -not (Test-Path -LiteralPath $distIndex)
        if (-not $needsFrontend) {
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            $state = & node $cacheScript check $stamp $InstallerProject @inputs
            $cacheCode = $LASTEXITCODE
            $ErrorActionPreference = $prevEap
            if ($cacheCode -ne 0) { throw 'installer frontend cache check failed' }
            $needsFrontend = ((($state -join "`n").Trim()) -ne 'HIT')
        }
        if ($needsFrontend) {
            Invoke-NodeCommand $InstallerProject (Join-Path $Root 'scripts\sync-version.mjs') @('--check')
            Invoke-NodeCommand $InstallerProject (Join-Path $InstallerProject 'node_modules\vite\bin\vite.js') @('build')
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            $written = & node $cacheScript write $stamp $InstallerProject @inputs
            $cacheCode = $LASTEXITCODE
            $ErrorActionPreference = $prevEap
            if ($cacheCode -ne 0 -or (($written -join "`n").Trim()) -ne 'WRITTEN') {
                throw 'installer frontend cache write failed'
            }
        } else {
            Write-Host '[cache] 安装器前端未变化，跳过 Vite 构建'
        }

        # 直接调用本地 Tauri CLI；避免 npm 11 把 --no-bundle 当成 npm 配置吞掉。
        $tauriCli = Join-Path $InstallerProject 'node_modules\@tauri-apps\cli\tauri.js'
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            & node $tauriCli build --no-bundle --ci --ignore-version-mismatches 2>&1 | ForEach-Object { Write-Host $_ }
        } finally {
            $ErrorActionPreference = $prevEap
        }
        if ($LASTEXITCODE -ne 0) { throw ("Installer Rust build failed, exit=" + $LASTEXITCODE) }
    } finally {
        Pop-Location
    }
}

# 安装器独立 target，不与主程序/卸载器共享指纹。
$TargetDir = if ($env:CARGO_TARGET_DIR) { [System.IO.Path]::GetFullPath($env:CARGO_TARGET_DIR) } else { "$InstallerProject\src-tauri\target" }
$builtExe = Join-Path $TargetDir "release\lunathbox-installer.exe"
if (-not (Test-Path -LiteralPath $builtExe)) { throw "未找到构建产物: $builtExe" }

# 载荷只在链接完成后按字节追加，不进入 rustc/LLVM；换了 payload 不需要重编安装器。
$packagedExe = Join-Path $TargetDir "release\lunathbox-installer-packaged.exe"
$appendTool = Join-Path $PSScriptRoot "tools\append-payload.mjs"
if (-not (Test-Path -LiteralPath $appendTool)) { throw "缺少载荷追加工具: $appendTool" }
$appendOut = & node $appendTool $builtExe $payloadZip $packagedExe
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $packagedExe)) {
    throw "载荷追加失败: $($appendOut -join ' ')"
}
Write-Host ("Payload appended: " + (($appendOut | Select-Object -Last 1))) -ForegroundColor DarkGray

# 验收前置检查: 图标组 + requireAdministrator 清单 + 版本号
$verifyOut = & "$PSScriptRoot\tools\Get-ExeResources.ps1" -Path $packagedExe
$verifyOut | ForEach-Object { Write-Output $_ }
$joined = $verifyOut -join [string][char]10
if ($joined -notmatch 'ICON_VERDICT\s*:\s*OK') { throw "安装器 exe 没有图标组(资源管理器里会显示白图标/NSIS 默认图标)，先检查 bundle.icon" }
if ($joined -notmatch 'MANIFEST LEVEL : requireAdministrator') { throw "安装器不是 requireAdministrator，装不进 Program Files、也写不了 HKLM 卸载项" }

$actualVersion = (Get-Item -LiteralPath $packagedExe).VersionInfo.FileVersion
if ($actualVersion -ne $ClientVersion) { throw "安装器版本资源=$actualVersion，期望 $ClientVersion" }

$outputName = "Lunath_Box_$ClientVersion.exe"
$outputPath = Join-Path $ReleaseDir $outputName
Copy-Item -LiteralPath $packagedExe -Destination $outputPath -Force

# §3.3 交付只保留安装程序: 历史上手工拷进 发行版 的免安装 exe 一律清掉(进回收站, 可还原)。
# pack-payload.ps1 仍然需要主程序 exe 当载荷, 所以只清交付目录, 不动构建中间产物。
$staleMain = @(Get-ChildItem -LiteralPath $ReleaseDir -Filter '*_主程序.exe' -File -ErrorAction SilentlyContinue)
foreach ($stale in $staleMain) {
    Add-Type -AssemblyName Microsoft.VisualBasic
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($stale.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin')
    Write-Host ("已移除非交付物(进回收站): " + $stale.Name) -ForegroundColor Yellow
}

$hash = (Get-FileHash -LiteralPath $outputPath -Algorithm SHA256).Hash
$hashLower = $hash.ToLowerInvariant()
$size = (Get-Item -LiteralPath $outputPath).Length
$nl = [Environment]::NewLine
$shaText = "文件: $outputName" + $nl + "SHA256: $hash" + $nl + "大小: $size bytes" + $nl + "生成时间: " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
Set-Content -LiteralPath (Join-Path $ReleaseDir "SHA256值.txt") -Value $shaText -Encoding UTF8
$hashFileText = $hashLower + "  " + $outputName + "`n"
[System.IO.File]::WriteAllText(
    (Join-Path $ReleaseDir ($outputName + ".sha256")),
    $hashFileText,
    (New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false)
)

Write-Host ""
Write-Host "=== SUCCESS ===" -ForegroundColor Green
Write-Host "Output: $outputPath" -ForegroundColor Green
Write-Host ("Size  : {0:N1} MB ({1} bytes)" -f ($size / 1MB), $size) -ForegroundColor Green
Write-Host "SHA256: $hash" -ForegroundColor Green
