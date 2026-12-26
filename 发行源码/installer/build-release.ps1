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
#   installer   -> 自解压安装器 -> 发行版\Lunath_Box_<version>.exe (+SHA256)
#   verify      -> installer\tools\verify-package.ps1 验收 (图标/清单/自解压/载荷版本)
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File build-release.ps1
#       powershell -NoProfile -ExecutionPolicy Bypass -File build-release.ps1 -Stage payload,installer,verify
$ErrorActionPreference = 'Stop'

$ClientRoot = $Root
$UninstallerProject = Join-Path $Root 'uninstaller'
$InstallerProject = Join-Path $Root 'installer'
$RootParent = (Resolve-Path (Split-Path $Root)).Path
$GrandParent = Split-Path $RootParent -Parent
$DefaultReleaseDir = if ((Split-Path $RootParent -Leaf) -eq '源码' -and (Test-Path -LiteralPath (Join-Path $GrandParent '文档\公开'))) {
    Join-Path $GrandParent '发行包'
} else {
    Join-Path $RootParent '发行版'
}
$ReleaseDir = if ($env:LUNATHBOX_RELEASE_DIR) { $env:LUNATHBOX_RELEASE_DIR } else { $DefaultReleaseDir }
$Version = (Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json).version
$All = $Stage -contains 'all'
$ExternalCargoTarget = if ($env:CARGO_TARGET_DIR) { [System.IO.Path]::GetFullPath($env:CARGO_TARGET_DIR) } else { $null }
$PackageManager = if (Get-Command pnpm -ErrorAction SilentlyContinue) {
    'pnpm'
} elseif (Get-Command npm -ErrorAction SilentlyContinue) {
    'npm'
} else {
    $null
}

foreach ($cmd in @('node', 'cargo')) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        Write-Warning ($cmd + ' 不在 PATH 里, 构建可能失败 (请确认 Node.js 与 Cargo 已加入 PATH)')
    }
}
if (-not $PackageManager) {
    Write-Warning 'pnpm/npm 都不在 PATH 里, 缺少 node_modules 时无法安装依赖、前端构建也会失败'
} else {
    Write-Host ('前端包管理器: ' + $PackageManager)
}

function Import-MsvcEnv {
    $vcvars = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat'
    if (Test-Path -LiteralPath $vcvars) {
        Write-Host '检测到 MSVC 工具链，Cargo 使用默认已注册工具链构建'
    } else {
        Write-Warning 'vcvars64.bat 不存在, 依赖当前 shell 已有的 MSVC 环境'
    }
}

function Ensure-NodeModules([string]$Dir) {
    if (Test-Path -LiteralPath (Join-Path $Dir 'node_modules')) { return }
    if (-not $PackageManager) {
        throw ('node_modules 缺失且找不到 pnpm/npm: ' + $Dir)
    }
    Write-Host ('node_modules 缺失, 先由 ' + $PackageManager + ' 安装依赖: ' + $Dir)
    Push-Location $Dir
    try {
        if ($PackageManager -eq 'pnpm' -and (Test-Path -LiteralPath (Join-Path $Dir 'pnpm-lock.yaml'))) {
            # pnpm 11 默认把未批准的依赖 build script 当失败；这里只安装 lockfile
            # 已固定的包，esbuild 等平台二进制由可选依赖提供，不执行任意 postinstall。
            Invoke-PackageManager $Dir @('install', '--frozen-lockfile', '--reporter=append-only', '--config.strict-dep-builds=false')
        } elseif ($PackageManager -eq 'npm') {
            # npm 11 会把 peerOptional 的 React/framer-motion 约束当成硬冲突；
            # legacy-peer-deps 仍严格按 package-lock.json 安装版本，只放宽 peer 校验。
            Invoke-PackageManager $Dir @('ci', '--no-audit', '--no-fund', '--legacy-peer-deps')
        } else {
            Invoke-PackageManager $Dir @('install', '--frozen-lockfile')
        }
    } finally { Pop-Location }
}

# PS 5.1 的坑: 包管理器往 stderr 写 warn 时, 在 $ErrorActionPreference='Stop' 下会被当成
# 终止性错误把脚本打断。统一在这里并回 stdout 并只看退出码。
function Invoke-PackageManager([string]$Dir, [string[]]$ArgList) {
    if (-not $PackageManager) { throw '找不到 pnpm/npm，无法执行前端命令' }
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
    if ($code -ne 0) { throw ($PackageManager + ' ' + ($ArgList -join ' ') + ' 失败, exit=' + $code + ' (' + $Dir + ')') }
}

function Invoke-Stage([string]$Name, [scriptblock]$Body) {
    Write-Host ''
    Write-Host ('=== [' + $Name + '] ===') -ForegroundColor Cyan
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $Body
    Write-Host ('--- [' + $Name + '] OK, ' + $sw.Elapsed.TotalMinutes.ToString('0.0') + ' min') -ForegroundColor Green
}

function Invoke-LocalTauriBuild([string]$Dir) {
    $cli = Join-Path $Dir 'node_modules\@tauri-apps\cli\tauri.js'
    if (-not (Test-Path -LiteralPath $cli)) { throw ('缺少本地 Tauri CLI: ' + $cli) }

    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    Push-Location $Dir
    try {
        & node $cli build --no-bundle --ci --ignore-version-mismatches 2>&1 | ForEach-Object { Write-Host $_ }
        $code = $LASTEXITCODE
    } finally {
        Pop-Location
        $ErrorActionPreference = $prevEap
    }
    if ($code -ne 0) { throw ('tauri build 失败, exit=' + $code + ' (' + $Dir + ')') }
}

function Invoke-NodeChecked([string]$Dir, [string]$Script, [string[]]$ArgList) {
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
    if ($code -ne 0) { throw ('node ' + $Script + ' 失败, exit=' + $code + ' (' + $Dir + ')') }
}

function Invoke-FrontendBuildDirect([string]$Dir, [string]$Name) {
    $sync = Join-Path $ClientRoot 'scripts\sync-version.mjs'
    Invoke-NodeChecked $Dir $sync @('--check')
    if ($Name -eq 'main-frontend') {
        Invoke-NodeChecked $Dir (Join-Path $Dir 'node_modules\typescript\bin\tsc') @()
    }
    Invoke-NodeChecked $Dir (Join-Path $Dir 'node_modules\vite\bin\vite.js') @('build')
}

function Invoke-FrontendBuildIfChanged([string]$Dir, [string]$Name, [string[]]$Inputs) {
    $cacheScript = Join-Path $ClientRoot 'scripts\build-cache.mjs'
    $stamp = Join-Path $Dir ('.build-cache\' + $Name + '.sha256')
    $distIndex = Join-Path $Dir 'dist\index.html'
    if (-not (Test-Path -LiteralPath $distIndex)) {
        $forceMiss = $true
    } else {
        $forceMiss = $false
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $state = & node $cacheScript check $stamp $Dir @Inputs
        $code = $LASTEXITCODE
        $ErrorActionPreference = $prevEap
        if ($code -ne 0) { throw ('前端指纹检查失败: ' + $Name) }
        if ((($state -join "`n").Trim()) -eq 'HIT') {
            Write-Host ('[cache] 前端未变化，跳过 Vite 构建: ' + $Name)
            return
        }
    }

    # 直接调用 lockfile 已安装的本地 CLI，避免 pnpm 11 的 run 自检再次触发
    # strict-dep-builds；流程等价于 prebuild -> [tsc] -> vite build。
    Invoke-FrontendBuildDirect $Dir $Name
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $written = & node $cacheScript write $stamp $Dir @Inputs
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($code -ne 0 -or (($written -join "`n").Trim()) -ne 'WRITTEN') {
        throw ('写入前端构建指纹失败: ' + $Name)
    }
}

Write-Host ('Lunath Box 交付流水线, version=' + $Version + ', stages=' + ($Stage -join ',')) -ForegroundColor Cyan
Import-MsvcEnv

if ($All -or ($Stage -contains 'client')) {
    Invoke-Stage 'client dist' {
        Ensure-NodeModules $ClientRoot
        Invoke-FrontendBuildIfChanged $ClientRoot 'main-frontend' @(
            'src', 'public', 'index.html', 'package.json', 'package-lock.json',
            'tsconfig.json', 'vite.config.ts', '.env.demo'
        )
    }
}

if ($All -or ($Stage -contains 'main')) {
    Invoke-Stage 'main app release' {
        Ensure-NodeModules $ClientRoot
        Invoke-FrontendBuildIfChanged $ClientRoot 'main-frontend' @(
            'src', 'public', 'index.html', 'package.json', 'package-lock.json',
            'tsconfig.json', 'vite.config.ts', '.env.demo'
        )
        Invoke-LocalTauriBuild $ClientRoot
        # 每个 workspace 使用自己的 Cargo target，避免跨项目构建指纹互相污染。
        $mainTargetDir = if ($ExternalCargoTarget) { $ExternalCargoTarget } else { Join-Path $Root 'src-tauri\target' }
        $mainExe = Join-Path $mainTargetDir 'release\lunathbox.exe'
        if (-not (Test-Path -LiteralPath $mainExe)) { throw ('主程序产物缺失: ' + $mainExe) }
        Write-Host ('主程序: ' + $mainExe + ' FileVersion=' + (Get-Item -LiteralPath $mainExe).VersionInfo.FileVersion)
    }
}

if ($All -or ($Stage -contains 'uninstaller')) {
    Invoke-Stage 'uninstaller release' {
        Ensure-NodeModules $UninstallerProject
        Invoke-FrontendBuildIfChanged $UninstallerProject 'uninstaller-frontend' @(
            'src', 'public', 'index.html', 'package.json', 'package-lock.json',
            'tsconfig.json', 'vite.config.ts'
        )
        Invoke-LocalTauriBuild $UninstallerProject
        $uninstTargetDir = if ($ExternalCargoTarget) { $ExternalCargoTarget } else { Join-Path $UninstallerProject 'src-tauri\target' }
        $uninstExe = Join-Path $uninstTargetDir 'release\uninstlunathbox.exe'
        if (-not (Test-Path -LiteralPath $uninstExe)) { throw ('卸载器产物缺失: ' + $uninstExe) }
        Write-Host ('卸载器: ' + $uninstExe + ' FileVersion=' + (Get-Item -LiteralPath $uninstExe).VersionInfo.FileVersion)
    }
}

if ($All -or ($Stage -contains 'payload')) {
    Invoke-Stage 'payload.zip' {
        & (Join-Path $InstallerProject 'pack-payload.ps1') -Root $Root
    }
}

if ($All -or ($Stage -contains 'installer')) {
    Invoke-Stage 'installer exe' {
        & (Join-Path $InstallerProject 'build-installer.ps1') -Root $Root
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
