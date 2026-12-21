param(
    [Parameter(Mandatory = $true)][string]$InstallerExe,
    [string]$ExpectedVersion = '',
    [string]$WorkDir = '',
    [string]$ExpectedPayloadSha256 = '',
    [string]$PayloadZip = ''
)

# 交付安装器验收: 图标 / requireAdministrator / 自解压结构 / payload 内主程序版本
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File tools\verify-package.ps1 -InstallerExe ..\..\发行版\Lunath_Box_12.8.0.exe -ExpectedVersion 12.8.0
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $InstallerExe)) { throw "文件不存在: $InstallerExe" }
$InstallerExe = (Resolve-Path -LiteralPath $InstallerExe).Path
$tools = $PSScriptRoot
$installerDir = Split-Path $tools -Parent
$clientDir = Split-Path $installerDir -Parent
$payloadZipPath = Join-Path $installerDir 'src-tauri\payload.zip'
$mainTargetDir = if ($env:CARGO_TARGET_DIR) { [System.IO.Path]::GetFullPath($env:CARGO_TARGET_DIR) } else { Join-Path $clientDir 'src-tauri\target' }
$uninstTargetDir = if ($env:CARGO_TARGET_DIR) { [System.IO.Path]::GetFullPath($env:CARGO_TARGET_DIR) } else { Join-Path $clientDir 'uninstaller\src-tauri\target' }
$mainReleaseExe = Join-Path $mainTargetDir 'release\lunathbox.exe'
$uninstReleaseExe = Join-Path $uninstTargetDir 'release\uninstlunathbox.exe'
$monitorSrcDir = Join-Path $clientDir 'monitor\bin\Release\net48'
if (-not $WorkDir) { $WorkDir = Join-Path $env:TEMP ('lunath-verify-' + [Guid]::NewGuid().ToString('N')) }
if (Test-Path -LiteralPath $WorkDir) { Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null

$fail = @()

Write-Output '== [1/4] PE 资源 (图标 / 清单 / 版本) =='
$res = & (Join-Path $tools 'Get-ExeResources.ps1') -Path $InstallerExe
$res | ForEach-Object { Write-Output ('   ' + $_) }
$resText = $res -join [string][char]10
if ($resText -notmatch 'ICON_VERDICT\s*:\s*OK') { $fail += 'exe 没有图标组(资源管理器会显示白图标)' }
if ($resText -notmatch 'MANIFEST LEVEL : requireAdministrator') { $fail += '清单不是 requireAdministrator(装不进 Program Files / 写不了 HKLM)' }
$ver = (Get-Item -LiteralPath $InstallerExe).VersionInfo.FileVersion
if ($ExpectedVersion -and $ver -ne $ExpectedVersion) { $fail += "安装器版本资源=$ver 期望=$ExpectedVersion" }

Write-Output '== [2/4] 自解压结构 (内嵌 payload.zip) =='
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
$zipOut = Join-Path $WorkDir 'payload-embedded.zip'
# node 按 UTF-8 输出 JSON，PS 5.1 默认按控制台代码页(GBK)解码，中文路径会变 mojibake
# 并破坏 JSON 转义序列（ConvertFrom-Json 报"无法识别的转义序列"）。捕获前切 UTF-8。
$prevEnc = [Console]::OutputEncoding
try {
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $raw = & $node (Join-Path $tools 'extract-embedded-payload.mjs') $InstallerExe --out $zipOut
} finally {
    [Console]::OutputEncoding = $prevEnc
}
Write-Output ('   ' + ($raw -join ' '))
$info = $raw | ConvertFrom-Json
if (-not $info.ok) { $fail += 'exe 里没有内嵌 payload.zip(不是自解压安装器)' }
else {
    if ($info.nsisMarker) { $fail += 'exe 带 Nullsoft/NSIS 标记，不是自解压安装器' }
    Write-Output ("   内嵌 zip: offset={0} size={1:N1} MB entries={2}" -f $info.zipOffset, ($info.zipSize / 1MB), $info.entries)

    # 交付纪律: installer exe 里嵌的 payload 必须就是刚生成的那份 payload.zip。
    # 上一轮就是 installer 比 payload 旧(include_bytes 嵌了旧载荷), 结果 12.8.0 安装器装出来还是 12.7.0。
    if (-not $PayloadZip) { $PayloadZip = $payloadZipPath }
    if (Test-Path -LiteralPath $PayloadZip) {
        $localHash = (Get-FileHash -LiteralPath $PayloadZip -Algorithm SHA256).Hash
        Write-Output ('   payload.zip(工作区) SHA256 ' + $localHash)
        if ($localHash -ne $info.sha256) { $fail += 'exe 内嵌 payload 与 installer\src-tauri\payload.zip 不一致(嵌的是旧载荷)' }
        $pzTime = (Get-Item -LiteralPath $PayloadZip).LastWriteTime
        $exeTime = (Get-Item -LiteralPath $InstallerExe).LastWriteTime
        Write-Output ('   payload.zip mtime=' + $pzTime + ' ; installer mtime=' + $exeTime)
        if ($exeTime -lt $pzTime) { $fail += 'installer 比 payload.zip 旧, 嵌的必然是旧载荷' }
    } else {
        Write-Output ('   未找到工作区 payload.zip: ' + $PayloadZip)
    }
    if ($ExpectedPayloadSha256 -and $ExpectedPayloadSha256.ToUpper() -ne $info.sha256) {
        $fail += "内嵌 payload SHA256=$($info.sha256) 期望=$ExpectedPayloadSha256"
    }
}

# 主程序必须嵌的是最新前端: dist 比 release exe 新, 就说明 exe 是旧 dist 编的(必须增量重编)
$distDir = Join-Path $clientDir 'dist'
if ((Test-Path -LiteralPath $distDir) -and (Test-Path -LiteralPath $mainReleaseExe)) {
    $distNewest = (Get-ChildItem -LiteralPath $distDir -Recurse -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
    $exeTime = (Get-Item -LiteralPath $mainReleaseExe).LastWriteTime
    if ($distNewest) {
        Write-Output ('   dist 最新文件 mtime=' + $distNewest.LastWriteTime + ' (' + $distNewest.Name + ') ; lunathbox.exe mtime=' + $exeTime)
        if ($exeTime -lt $distNewest.LastWriteTime) {
            $fail += 'dist 比主程序 release exe 新 —— 主程序没有把最新前端编进去, 先增量重编主程序再打包'
        }
    }
}

Write-Output '== [3/4] payload 内容与内部主程序版本 =='
if ($info.ok -and (Test-Path -LiteralPath $zipOut)) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($zipOut)
    try {
        # .NET Framework 写出来的 zip 条目名用反斜杠, 统一一下再比对
        $names = @($zip.Entries | ForEach-Object { $_.FullName -replace '/', '\' })
        Write-Output ('   payload 条目数: ' + $names.Count)
        foreach ($need in @('lunathbox.exe', 'uninstlunathbox.exe', 'monitor\LunathBoxMonitor.exe', 'monitor\LunathBoxMonitor.exe.config', 'monitor\LibreHardwareMonitorLib.dll')) {
            if ($names -notcontains $need) { $fail += "payload 缺少 $need" }
        }
        foreach ($need in @('lunathbox.exe', 'uninstlunathbox.exe')) {
            $e = $zip.Entries | Where-Object { $_.FullName -eq $need }
            if (-not $e) { continue }
            $dst = Join-Path $WorkDir $need
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $dst, $true)
            $item = Get-Item -LiteralPath $dst
            $iv = $item.VersionInfo
            Write-Output ("   {0}: {1:N1} MB FileVersion={2}" -f $need, ($item.Length / 1MB), $iv.FileVersion)
            if ($ExpectedVersion -and $iv.FileVersion -ne $ExpectedVersion) {
                $fail += "$need 版本=$($iv.FileVersion) 期望=$ExpectedVersion"
            }
        }

        # monitor 依赖组: 少一个文件装完传感器就是瞎的(12.7.0 安装里有 21 个)
        $monitorEntries = @($names | Where-Object { $_ -like 'monitor\*' })
        $monitorSrc = 0
        if (Test-Path -LiteralPath $monitorSrcDir) { $monitorSrc = @(Get-ChildItem -LiteralPath $monitorSrcDir -File).Count }
        Write-Output ('   payload 内 monitor 文件数: ' + $monitorEntries.Count + ' (工作区 monitor\bin\Release\net48: ' + $monitorSrc + ')')
        if ($monitorEntries.Count -eq 0) { $fail += 'payload 里没有 monitor 目录(传感器桥接缺失)' }
        if ($monitorSrc -eq 0) { $fail += '工作区 monitor\bin\Release\net48 是空的, 先构建/补齐监控桥接再打包' }
        elseif ($monitorEntries.Count -ne $monitorSrc) { $fail += "payload 内 monitor 文件数=$($monitorEntries.Count), 工作区是 $monitorSrc" }

        # 载荷必须是本次构建的产物: 与工作区 release exe 逐字节比哈希
        foreach ($pair in @(
            @{ Name = 'lunathbox.exe'; Src = $mainReleaseExe },
            @{ Name = 'uninstlunathbox.exe'; Src = $uninstReleaseExe }
        )) {
            $extracted = Join-Path $WorkDir $pair.Name
            if (-not (Test-Path -LiteralPath $pair.Src)) { Write-Output ('   工作区没有 ' + $pair.Src + ', 跳过哈希比对'); continue }
            if (-not (Test-Path -LiteralPath $extracted)) { continue }
            $h1 = (Get-FileHash -LiteralPath $extracted -Algorithm SHA256).Hash
            $h2 = (Get-FileHash -LiteralPath $pair.Src -Algorithm SHA256).Hash
            Write-Output ('   ' + $pair.Name + ' payload=' + $h1)
            Write-Output ('   ' + $pair.Name + ' 工作区=' + $h2)
            if ($h1 -ne $h2) { $fail += ($pair.Name + ' 载荷内哈希与工作区 release 产物不一致(载荷不是本次构建)') }
        }
    } finally {
        $zip.Dispose()
    }
} else {
    Write-Output '   跳过: 没有切出 payload'
}

Write-Output '== [4/4] 结论 =='
if ($fail.Count -eq 0) {
    Write-Output ('   PASS   ' + $InstallerExe)
    Write-Output ('   大小   ' + (Get-Item -LiteralPath $InstallerExe).Length + ' bytes')
    Write-Output ('   SHA256 ' + (Get-FileHash -LiteralPath $InstallerExe -Algorithm SHA256).Hash)
    Write-Output ('   payload SHA256 ' + $info.sha256)
} else {
    foreach ($f in $fail) { Write-Output ('   FAIL   ' + $f) }
    throw ('校验未通过: ' + ($fail -join '; '))
}
