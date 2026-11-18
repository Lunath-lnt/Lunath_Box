param([string]$Root = (Split-Path $PSScriptRoot))

$ErrorActionPreference = "Stop"
$MainProject = $Root
$InstallerProject = "$Root\installer"
$UninstallerProject = "$Root\uninstaller"
$PayloadZip = "$InstallerProject\src-tauri\payload.zip"
$TempDir = "$env:TEMP\lunathbox-payload"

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

# Clean temp directory
if (Test-Path $TempDir) {
    Remove-Item "$TempDir\*" -Recurse -Force -ErrorAction SilentlyContinue
}
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

# 1. Main exe
$MainTargetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "$MainProject\src-tauri\target" }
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

# 10. 浏览器扩展 CRX（14：安装包内置扩展，装完即可在应用内一键启用）
$crxSrc = Get-ChildItem "$Root\浏览器扩展\LunathBox-Extension-*.crx" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($crxSrc) {
    New-Item -ItemType Directory -Path "$TempDir\resources\extension" -Force | Out-Null
    Copy-Item $crxSrc.FullName "$TempDir\resources\extension\LunathBox-Extension.crx" -Force
    Write-Host ("  [OK] extension crx = " + $crxSrc.Name)
} else {
    Write-Warning "  [WARN] 浏览器扩展目录里没有 CRX，安装包将不含扩展（应用内仍可云端下载）"
}

# 11. 傻瓜安装包（共享扩展 Lunath_Download_Expand 手动添加套件：图文教程＋演示图＋
#     解压好的扩展＋一键脚本；商店审核期的过渡安装方案，装完在安装目录即可找到）
$foolSrc = Join-Path (Split-Path $Root) "浏览器扩展\傻瓜安装包"
if (Test-Path $foolSrc) {
    New-Item -ItemType Directory -Path "$TempDir\傻瓜安装包" -Force | Out-Null
    Copy-Item "$foolSrc\*" "$TempDir\傻瓜安装包\" -Recurse -Force
    Write-Host "  [OK] 傻瓜安装包/*"
} else {
    Write-Warning "  [WARN] 未找到 傻瓜安装包（$foolSrc），安装包将不含手动添加套件"
}

# 7. Flat root files
$rootFiles = @(
    "nvidiaProfileInspector.exe",
    "nvidiaProfileInspector.exe.config",
    "Reference.xml",
    "LICENSE",
    "OPEN_SOURCE_NOTICES.md"
)
foreach ($file in $rootFiles) {
    $src = "$MainProject\$file"
    if (Test-Path $src) {
        Copy-Item $src $TempDir\
        Write-Host "  [OK] $file"
    } else {
        Write-Warning "  [WARN] $file not found (skipping)"
    }
}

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
$UninstTargetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "$UninstallerProject\src-tauri\target" }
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
[System.IO.Compression.ZipFile]::CreateFromDirectory($TempDir, $PayloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

$zipSize = (Get-ChildItem $PayloadZip).Length
$fileCount = (Get-ChildItem $TempDir -Recurse -File | Measure-Object).Count
Write-Host "  [DONE] $fileCount files -> payload.zip, $('{0:N1}' -f ($zipSize / 1MB)) MB" -ForegroundColor Green

# 11. 自检: 载荷里必须真有主程序 / 卸载器 / 传感器桥接，缺一个装完就是残缺安装
$zip = [System.IO.Compression.ZipFile]::OpenRead($PayloadZip)
# 注意: .NET Framework 的 ZipFile 写条目名用反斜杠，Rust 侧按 Windows 路径拼接，
# 这里统一成反斜杠再比对，避免把 monitor\LunathBoxMonitor.exe 误判成缺失。
$entryNames = @($zip.Entries | ForEach-Object { $_.FullName -replace '/', '\' })
foreach ($need in @("lunathbox.exe", "uninstlunathbox.exe", "monitor\LunathBoxMonitor.exe")) {
    if ($entryNames -notcontains $need) {
        $zip.Dispose()
        throw "payload.zip 缺少 $need，安装包装出来不完整"
    }
}
$zip.Dispose()
Write-Host "  [OK] payload.zip 自检通过 (lunathbox.exe / uninstlunathbox.exe / monitor\LunathBoxMonitor.exe)" -ForegroundColor Green

# Cleanup temp
Remove-Item $TempDir -Recurse -Force -ErrorAction SilentlyContinue
