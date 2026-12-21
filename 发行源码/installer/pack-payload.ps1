param([string]$Root = (Split-Path $PSScriptRoot))

$ErrorActionPreference = "Stop"
$MainProject = $Root
$InstallerProject = "$Root\installer"
$UninstallerProject = "$Root\uninstaller"
$PayloadZip = "$InstallerProject\src-tauri\payload.zip"
$TempDir = Join-Path $env:TEMP ("lunathbox-payload-" + [Guid]::NewGuid().ToString("N"))

Write-Host "=== Creating payload archive ===" -ForegroundColor Cyan

# 版本真值: 客户端 package.json（Cargo.toml 由 scripts\sync-version.mjs 保持同步）。
# 这里当场断言载荷里的主程序/卸载器版本，避免再把旧版 exe 打进新版安装器：
# 上一轮 12.8.0 交付装完还是 12.7.0，根因就是 payload.zip 用的还是 12.7.0 的旧载荷。
$PackageJson = Get-Content "$Root\package.json" -Raw | ConvertFrom-Json
$ClientVersion = $PackageJson.version
$CargoVersion = (Select-String -Path "$Root\src-tauri\Cargo.toml" -Pattern '^version\s*=\s*"(.+)"').Matches[0].Groups[1].Value
if ($ClientVersion -ne $CargoVersion) {
    throw "版本不一致: package.json=$ClientVersion 而 src-tauri\Cargo.toml=$CargoVersion；先跑 node scripts\sync-version.mjs"
}
Write-Host "Target version: $ClientVersion" -ForegroundColor Cyan

function Assert-ExeVersion([string]$ExePath, [string]$Expected, [string]$Label) {
    $ver = (Get-Item -LiteralPath $ExePath).VersionInfo.FileVersion
    if ($ver -ne $Expected) {
        throw "$Label 版本不对: $ExePath 的 FileVersion=$ver，应为 $Expected。请先重新构建再打包载荷。"
    }
    Write-Host "  [VER] $Label = $ver" -ForegroundColor Green
}

# 每次使用独立空目录，避免清理固定目录时误伤同机其他任务。
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

# 1. Main exe
$MainTargetDir = if ($env:CARGO_TARGET_DIR) { [System.IO.Path]::GetFullPath($env:CARGO_TARGET_DIR) } else { "$MainProject\src-tauri\target" }
$mainExe = Join-Path $MainTargetDir "release\lunathbox.exe"
if (Test-Path $mainExe) {
    Assert-ExeVersion $mainExe $ClientVersion "lunathbox.exe"
    Copy-Item $mainExe $TempDir\
    Write-Host "  [OK] lunathbox.exe"
} else {
    throw "lunathbox.exe not found; build the main app before packaging the installer"
}

# 2. Tauri runtime resources
$appResources = "$MainProject\src-tauri\resources"
if (Test-Path $appResources) {
    New-Item -ItemType Directory -Path "$TempDir\resources" -Force | Out-Null
    Copy-Item "$appResources\*" "$TempDir\resources\" -Recurse -Force
    Write-Host "  [OK] resources/*"
}

# 3. Power plans
$powerPlans = "$MainProject\power-plans"
if (Test-Path $powerPlans) {
    New-Item -ItemType Directory -Path "$TempDir\power-plans" -Force | Out-Null
    Copy-Item "$powerPlans\*" "$TempDir\power-plans\" -Recurse -Force
    Write-Host "  [OK] power-plans/*"
}

# 4. Monitor files (传感器桥接程序，Rust 侧按 monitor\LunathBoxMonitor.exe 查找)
$monitorDir = "$MainProject\monitor\bin\Release\net48"
$monitorExe = Join-Path $monitorDir "LunathBoxMonitor.exe"
if (-not (Test-Path $monitorExe)) {
    throw "缺少 monitor\LunathBoxMonitor.exe（在 $monitorDir）。先用 MSBuild/dotnet 构建 monitor\LunathBoxMonitor.csproj 再打包；bin 目录里残留的旧名 NexBoxMonitor.exe 不算，Rust 侧找不到它，装完就是传感器全瞎。"
}
if (Test-Path "$monitorDir\NexBoxMonitor.exe") {
    Remove-Item "$monitorDir\NexBoxMonitor.exe" -Force
    Write-Warning "  [WARN] 已剔除 bin 目录里的旧名残留 NexBoxMonitor.exe"
}
if (Test-Path $monitorDir) {
    New-Item -ItemType Directory -Path "$TempDir\monitor" -Force | Out-Null
    Copy-Item "$monitorDir\*" "$TempDir\monitor\" -Recurse -Force
    Write-Host "  [OK] monitor/*"
}

# 5. AQ registry tweak files (apply)
$aqRegistry = "$MainProject\aq_registry"
if (Test-Path $aqRegistry) {
    New-Item -ItemType Directory -Path "$TempDir\aq_registry" -Force | Out-Null
    Copy-Item "$aqRegistry\*" "$TempDir\aq_registry\" -Recurse -Force
    Write-Host "  [OK] aq_registry/*"
}

# 6. AQ registry tweak files (restore)
$aqRegistryRestore = "$MainProject\aq_registry_restore"
if (Test-Path $aqRegistryRestore) {
    New-Item -ItemType Directory -Path "$TempDir\aq_registry_restore" -Force | Out-Null
    Copy-Item "$aqRegistryRestore\*" "$TempDir\aq_registry_restore\" -Recurse -Force
    Write-Host "  [OK] aq_registry_restore/*"
}

# 10. 浏览器扩展安装教程（共享扩展 Lunath_Download_Expand：图文页＋截图＋
#     解压好的扩展＋一键准备/扩展页/复制路径脚本）。源目录已按交付规范改名为
#     扩展源码，旧脚本却指向不存在的 浏览器扩展，导致教程静默漏包；这里必须失败。
$foolSrc = Join-Path (Split-Path $Root) "扩展源码\傻瓜安装包"
if (-not (Test-Path -LiteralPath $foolSrc)) {
    $categorizedFoolSrc = Join-Path (Split-Path $Root) "源码类\扩展源码\傻瓜安装包"
    if (Test-Path -LiteralPath $categorizedFoolSrc) { $foolSrc = $categorizedFoolSrc }
}
$foolDest = "$TempDir\浏览器扩展安装教程"
if (-not (Test-Path -LiteralPath "$foolSrc\图文教程.html")) {
    throw "缺少浏览器扩展图文教程：$foolSrc"
}
$manifestPath = Join-Path $foolSrc "扩展\Lunath_Download_Expand\manifest.json"
$manifest = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.version -ne "1.2.2") {
    throw "共享扩展版本不是 1.2.2：$manifestPath"
}
New-Item -ItemType Directory -Path $foolDest -Force | Out-Null
Copy-Item "$foolSrc\*" "$foolDest\" -Recurse -Force
Write-Host "  [OK] 浏览器扩展安装教程/*"

# 7. Flat root files
$rootFiles = @(
    "nvidiaProfileInspector.exe",
    "nvidiaProfileInspector.exe.config",
    "Reference.xml",
    "OPEN_SOURCE_NOTICES.md"
)
foreach ($file in $rootFiles) {
    $src = "$MainProject\$file"
    if (-not (Test-Path $src)) { throw "$file not found" }
    Copy-Item $src $TempDir\
    Write-Host "  [OK] $file"
}
$licenseCandidates = @(
    (Join-Path (Split-Path $Root) "文档\协议\LICENSE.md"),
    (Join-Path (Split-Path (Split-Path $Root)) "文档\公开\LICENSE.md")
)
$licenseSrc = $licenseCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $licenseSrc) { $licenseSrc = $licenseCandidates[0] }
if (-not (Test-Path $licenseSrc)) { throw "缺少 LICENSE.md：$licenseSrc" }
Copy-Item $licenseSrc "$TempDir\LICENSE.md"
Write-Host "  [OK] LICENSE.md"

# 8. NVAPI lib
$nvapiDir = "$TempDir\R560-developer\amd64"
New-Item -ItemType Directory -Path $nvapiDir -Force | Out-Null
$nvapiLib = "$MainProject\R560-developer\amd64\nvapi64.lib"
if (Test-Path $nvapiLib) {
    Copy-Item $nvapiLib $nvapiDir\
    Write-Host "  [OK] R560-developer/amd64/nvapi64.lib"
} else {
    Write-Warning "  [WARN] nvapi64.lib not found (skipping)"
}

# 9. Uninstaller
$UninstTargetDir = if ($env:CARGO_TARGET_DIR) { [System.IO.Path]::GetFullPath($env:CARGO_TARGET_DIR) } else { "$UninstallerProject\src-tauri\target" }
$uninstExe = Join-Path $UninstTargetDir "release\uninstlunathbox.exe"
if (Test-Path $uninstExe) {
    Assert-ExeVersion $uninstExe $ClientVersion "uninstlunathbox.exe"
    Copy-Item $uninstExe $TempDir\
    Write-Host "  [OK] Uninstlunathbox.exe"
} else {
    throw "uninstlunathbox.exe not found; build the uninstaller before packaging the installer"
}

# 10. Create ZIP
Write-Host "`nCompressing payload..." -ForegroundColor Cyan
if (Test-Path $PayloadZip) {
    Remove-Item $PayloadZip -Force
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
# SmallestSize 只多花约十几秒打包时间，却能把安装器体积压小数千万字节；
# 解压仍是流式，不会改变载荷文件内容或安装后的功能。
$zipLevel = [System.IO.Compression.CompressionLevel]::SmallestSize
$fourArgOverload = [System.IO.Compression.ZipFile].GetMethods() | Where-Object {
    $_.Name -eq 'CreateFromDirectory' -and $_.GetParameters().Count -eq 4
} | Select-Object -First 1
if ($fourArgOverload) {
    # .NET Core/5+ 支持 includeBaseDirectory；Windows PowerShell 5.1 / .NET Framework 只暴露三参数重载。
    [System.IO.Compression.ZipFile]::CreateFromDirectory($TempDir, $PayloadZip, $zipLevel, $false)
} else {
    [System.IO.Compression.ZipFile]::CreateFromDirectory($TempDir, $PayloadZip, $zipLevel)
}

$zipSize = (Get-ChildItem $PayloadZip).Length
$fileCount = (Get-ChildItem $TempDir -Recurse -File | Measure-Object).Count
Write-Host "  [DONE] $fileCount files -> payload.zip, $('{0:N1}' -f ($zipSize / 1MB)) MB" -ForegroundColor Green

# 11. 自检: 载荷里必须真有主程序 / 卸载器 / 传感器桥接，缺一个装完就是残缺安装
$zip = [System.IO.Compression.ZipFile]::OpenRead($PayloadZip)
# 注意: .NET Framework 的 ZipFile 写条目名用反斜杠，Rust 侧按 Windows 路径拼接，
# 这里统一成反斜杠再比对，避免把 monitor\LunathBoxMonitor.exe 误判成缺失。
$entryNames = @($zip.Entries | ForEach-Object { $_.FullName -replace '/', '\' })
foreach ($need in @(
    "lunathbox.exe",
    "uninstlunathbox.exe",
    "monitor\LunathBoxMonitor.exe",
    "浏览器扩展安装教程\图文教程.html",
    "浏览器扩展安装教程\使用说明.txt",
    "浏览器扩展安装教程\安装扩展.cmd",
    "浏览器扩展安装教程\install.ps1",
    "浏览器扩展安装教程\images\01-address.png",
    "浏览器扩展安装教程\images\02-load-unpacked.png",
    "浏览器扩展安装教程\images\03-select-folder.png",
    "浏览器扩展安装教程\扩展\Lunath_Download_Expand\manifest.json",
    "resources\binaries\ffmpeg\ffmpeg.exe",
    "resources\binaries\ffmpeg\ffprobe.exe",
    "resources\binaries\ffmpeg\LICENSE",
    "LICENSE.md",
    "OPEN_SOURCE_NOTICES.md"
)) {
    if ($entryNames -notcontains $need) {
        $zip.Dispose()
        throw "payload.zip 缺少 $need，安装包装出来不完整"
    }
}
$zip.Dispose()
Write-Host "  [OK] payload.zip 自检通过（主程序/卸载器/传感器/共享扩展教程/媒体许可）" -ForegroundColor Green

# Cleanup temp：本轮生成的载荷副本默认移入回收站，不直接永久删除。
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(
    $TempDir,
    'OnlyErrorDialogs',
    'SendToRecycleBin'
)
