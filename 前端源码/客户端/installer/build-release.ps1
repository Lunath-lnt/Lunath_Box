param(
    [string]$Root = (Split-Path $PSScriptRoot),
    [ValidateSet('all', 'client', 'main', 'uninstaller', 'payload', 'installer', 'verify')]
    [string[]]$Stage = @('all')
)

# 交付安装器全链路 (TASK-4 入口):
#   client      -> 前端 dist (tsc && vite build)
#   main        -> 主程序 release exe (tauri build --no-bundle) 仅作 payload 载荷, 不作为交付物
#   uninstaller -> 卸载器 release exe (tauri build --no-bundle)  <== 上一轮漏掉这一步,
#                  pack-payload 找不到 uninstlunathbox.exe, 只能沿用旧 payload, 于是
#                  12.8.0 安装包里装的还是 12.7.0。这里把它固定成流水线的一环。
#   payload     -> payload.zip (installer\pack-payload.ps1, 带版本断言)
#   installer   -> 自解压安装器 -> 发布版\Lunath_Box_<version>.exe (+SHA256)
#   verify      -> installer\tools\verify-package.ps1 验收 (图标/清单/自解压/载荷版本)
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File build-release.ps1
#       powershell -NoProfile -ExecutionPolicy Bypass -File build-release.ps1 -Stage payload,installer,verify
$ErrorActionPreference = 'Stop'

$ClientRoot = $Root
$UninstallerProject = Join-Path $Root 'uninstaller'
$InstallerProject = Join-Path $Root 'installer'
$ReleaseDir = Join-Path (Resolve-Path "$Root\..\..").Path '发布版'
$Version = (Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json).version
$All = $Stage -contains 'all'

foreach ($cmd in @('node', 'npm', 'cargo')) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        Write-Warning ($cmd + ' 不在 PATH 里, 构建可能失败 (nodejs: C:\Program Files\nodejs, cargo: C:\Users\Lunath\.cargo\bin)')
    }
}

function Import-MsvcEnv {
    $vcvars = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat'
    if (-not (Test-Path -LiteralPath $vcvars)) {
        Write-Warning 'vcvars64.bat 不存在, 依赖当前 shell 已有的 MSVC 环境'
        return
    }
    $vars = cmd /c ('"' + $vcvars + '" >nul 2>&1 && set')
    foreach ($line in $vars) {
        if ($line -match '^([^=]+)=(.*)$') { Set-Item -Path ('env:' + $matches[1]) -Value $matches[2] }
    }
    Write-Host 'MSVC (vcvars64) 环境已导入'
}

function Ensure-NodeModules([string]$Dir) {
    if (Test-Path -LiteralPath (Join-Path $Dir 'node_modules')) { return }
    Write-Host ('node_modules 缺失, 先 npm ci: ' + $Dir)
    Push-Location $Dir
    try {
        Invoke-Npm $Dir @('ci', '--no-audit', '--no-fund')
    } finally { Pop-Location }
}

# PS 5.1 的坑: npm 往 stderr 写 warn 时, 在 $ErrorActionPreference='Stop' 下会被当成
# 终止性错误把脚本打断。统一在这里并回 stdout 并只看退出码。
function Invoke-Npm([string]$Dir, [string[]]$ArgList) {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    Push-Location $Dir
    try {
        & npm @ArgList 2>&1 | ForEach-Object { Write-Host $_ }
        $code = $LASTEXITCODE
    } finally {
        Pop-Location
        $ErrorActionPreference = $prevEap
    }
    if ($code -ne 0) { throw ('npm ' + ($ArgList -join ' ') + ' 失败, exit=' + $code + ' (' + $Dir + ')') }
}

function Invoke-Stage([string]$Name, [scriptblock]$Body) {
    Write-Host ''
    Write-Host ('=== [' + $Name + '] ===') -ForegroundColor Cyan
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $Body
    Write-Host ('--- [' + $Name + '] OK, ' + $sw.Elapsed.TotalMinutes.ToString('0.0') + ' min') -ForegroundColor Green
}

Write-Host ('Lunath Box 交付流水线, version=' + $Version + ', stages=' + ($Stage -join ',')) -ForegroundColor Cyan
Import-MsvcEnv

if ($All -or ($Stage -contains 'client')) {
    Invoke-Stage 'client dist' {
        Ensure-NodeModules $ClientRoot
        Invoke-Npm $ClientRoot @('run', 'build')
    }
}

if ($All -or ($Stage -contains 'main')) {
    Invoke-Stage 'main app release' {
        Ensure-NodeModules $ClientRoot
        Invoke-Npm $ClientRoot @('run', 'tauri:build', '--', '--no-bundle')
        # 与 pack-payload / build-installer 一致: 设了 CARGO_TARGET_DIR 时产物在共享目标目录里
        $mainTargetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $Root 'src-tauri\target' }
        $mainExe = Join-Path $mainTargetDir 'release\lunathbox.exe'
        if (-not (Test-Path -LiteralPath $mainExe)) { throw ('主程序产物缺失: ' + $mainExe) }
        Write-Host ('主程序: ' + $mainExe + ' FileVersion=' + (Get-Item -LiteralPath $mainExe).VersionInfo.FileVersion)
    }
}

if ($All -or ($Stage -contains 'uninstaller')) {
    Invoke-Stage 'uninstaller release' {
        Ensure-NodeModules $UninstallerProject
        Invoke-Npm $UninstallerProject @('run', 'tauri:build', '--', '--no-bundle')
        $uninstTargetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $UninstallerProject 'src-tauri\target' }
        $uninstExe = Join-Path $uninstTargetDir 'release\uninstlunathbox.exe'
        if (-not (Test-Path -LiteralPath $uninstExe)) { throw ('卸载器产物缺失: ' + $uninstExe) }
        Write-Host ('卸载器: ' + $uninstExe + ' FileVersion=' + (Get-Item -LiteralPath $uninstExe).VersionInfo.FileVersion)
    }
}

if ($All -or ($Stage -contains 'payload')) {
    Invoke-Stage 'payload.zip' {
        & (Join-Path $InstallerProject 'pack-payload.ps1') -Root $Root
        if ($LASTEXITCODE -ne 0) { throw 'pack-payload.ps1 失败' }
    }
}

if ($All -or ($Stage -contains 'installer')) {
    Invoke-Stage 'installer exe' {
        & (Join-Path $InstallerProject 'build-installer.ps1') -Root $Root
        if ($LASTEXITCODE -ne 0) { throw 'build-installer.ps1 失败' }
    }
}

if ($All -or ($Stage -contains 'verify')) {
    Invoke-Stage 'verify package' {
        $exe = Join-Path $ReleaseDir ('Lunath_Box_' + $Version + '.exe')
        & (Join-Path $InstallerProject 'tools\verify-package.ps1') -InstallerExe $exe -ExpectedVersion $Version
        if ($LASTEXITCODE -ne 0) { throw 'verify-package.ps1 失败' }
    }
}

Write-Host ''
Write-Host '=== 流水线完成 ===' -ForegroundColor Green
$out = Join-Path $ReleaseDir ('Lunath_Box_' + $Version + '.exe')
if (Test-Path -LiteralPath $out) {
    $item = Get-Item -LiteralPath $out
    Write-Host ('产物: ' + $out)
    Write-Host ('大小: ' + $item.Length + ' bytes (' + ('{0:N1}' -f ($item.Length / 1MB)) + ' MB)')
    Write-Host ('SHA256: ' + (Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash)
}
