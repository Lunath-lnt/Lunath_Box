param(
    [Parameter(Mandatory = $true)][string]$InstallerExe,
    [string]$ExpectedVersion = '',
    [string]$BackupDir = (Join-Path $env:LOCALAPPDATA 'Temp\lunath-old-install-backup\ProgramFiles-LunathBox'),
    [string]$TargetDir = (Join-Path $env:ProgramFiles 'LunathBox'),
    [string]$StrayDir = (Join-Path $env:LOCALAPPDATA 'Lunath Box'),
    [switch]$SkipSetup,
    [switch]$KeepInstalled,
    [switch]$SilentFeatureBuild
)

# "就地覆盖旧版"回归测试:
#   需要先用 --features silent-install 构建无人值守版，并显式传入 -SilentFeatureBuild；
#   默认正式构建不包含 /S 静默分支。
#   A) 把旧 12.7.0 的 Program Files 安装备份摆回去, 重建 HKLM 卸载项 + 两处快捷方式;
#      再造一份"误交付的 per-user NSIS 副本"(%LOCALAPPDATA%\Lunath Box + HKCU 卸载项 + 用户开始菜单快捷方式)。
#   B) 静默跑新安装器 (requireAdministrator, 当前会话已是管理员, 不会弹 UAC)。
#   C) 断言: 目标目录 exe/卸载器版本 = 期望版本、注册表 DisplayVersion = 期望版本、
#      快捷方式指向新安装、HKCU 旧副本注册表项与目录都被清掉(不留双份)。
#   D) 除非 -KeepInstalled, 收尾把机器恢复成"没装过"的状态。
if (-not $SilentFeatureBuild) {
    throw 'test-upgrade.ps1 使用 /S 静默安装，只适用于启用 silent-install feature 的无人值守构建；默认正式构建不识别 /S。请先构建 --features silent-install 版本，再显式传入 -SilentFeatureBuild。'
}

$ErrorActionPreference = 'Stop'
$nl = [Environment]::NewLine
$fail = @()
$HKLM_KEY = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LunathBox'
$HKCU_KEY = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Lunath Box'
$UserDesktop = [Environment]::GetFolderPath('Desktop')
$PublicDesktop = Join-Path $env:PUBLIC 'Desktop'
$CommonPrograms = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'
$UserPrograms = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$LnkName = 'Lunath Box.lnk'

function New-Lnk([string]$LnkPath, [string]$Target) {
    $dir = Split-Path $LnkPath -Parent
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $sh = New-Object -ComObject WScript.Shell
    $s = $sh.CreateShortcut($LnkPath)
    $s.TargetPath = $Target
    $s.WorkingDirectory = (Split-Path $Target -Parent)
    $s.Save()
}

function Get-LnkTarget([string]$LnkPath) {
    if (-not (Test-Path -LiteralPath $LnkPath)) { return '' }
    $sh = New-Object -ComObject WScript.Shell
    return $sh.CreateShortcut($LnkPath).TargetPath
}

if (-not $SkipSetup) {
    Write-Output '== [A] 布置旧 12.7.0 安装 + 误交付的 per-user 副本 =='
    if (-not (Test-Path -LiteralPath $BackupDir)) { throw "旧版备份不存在: $BackupDir" }
    if (Test-Path -LiteralPath $TargetDir) { Remove-Item -LiteralPath $TargetDir -Recurse -Force }
    Copy-Item -LiteralPath $BackupDir -Destination $TargetDir -Recurse -Force
    $oldExe = Join-Path $TargetDir 'lunathbox.exe'
    Write-Output ('   旧安装: ' + $oldExe + ' FileVersion=' + (Get-Item -LiteralPath $oldExe).VersionInfo.FileVersion)

    New-Item -Path $HKLM_KEY -Force | Out-Null
    Set-ItemProperty -Path $HKLM_KEY -Name DisplayName -Value 'Lunath Box'
    Set-ItemProperty -Path $HKLM_KEY -Name DisplayVersion -Value '12.7.0'
    Set-ItemProperty -Path $HKLM_KEY -Name InstallLocation -Value $TargetDir
    Set-ItemProperty -Path $HKLM_KEY -Name DisplayIcon -Value $oldExe
    Set-ItemProperty -Path $HKLM_KEY -Name UninstallString -Value ('"' + (Join-Path $TargetDir 'Uninstlunathbox.exe') + '"')
    Set-ItemProperty -Path $HKLM_KEY -Name Publisher -Value 'Lunath'
    Set-ItemProperty -Path $HKLM_KEY -Name EstimatedSize -Value 124456 -Type DWord
    Write-Output ('   HKLM 卸载项: 12.7.0 -> ' + $TargetDir)

    New-Lnk (Join-Path $UserDesktop $LnkName) $oldExe
    New-Lnk (Join-Path $CommonPrograms $LnkName) $oldExe
    Write-Output '   快捷方式: 用户桌面 + ProgramData 开始菜单 -> 旧安装'

    if (Test-Path -LiteralPath $StrayDir) { Remove-Item -LiteralPath $StrayDir -Recurse -Force }
    New-Item -ItemType Directory -Path $StrayDir -Force | Out-Null
    Copy-Item -LiteralPath $oldExe -Destination (Join-Path $StrayDir 'lunathbox.exe') -Force
    Set-Content -LiteralPath (Join-Path $StrayDir 'uninstall.exe') -Value 'stub' -Encoding ASCII
    New-Item -Path $HKCU_KEY -Force | Out-Null
    Set-ItemProperty -Path $HKCU_KEY -Name DisplayName -Value 'Lunath Box'
    Set-ItemProperty -Path $HKCU_KEY -Name DisplayVersion -Value '12.8.0'
    Set-ItemProperty -Path $HKCU_KEY -Name InstallLocation -Value ('"' + $StrayDir + '"')
    Set-ItemProperty -Path $HKCU_KEY -Name UninstallString -Value ('"' + (Join-Path $StrayDir 'uninstall.exe') + '"')
    New-Lnk (Join-Path $UserPrograms $LnkName) (Join-Path $StrayDir 'lunathbox.exe')
    Write-Output ('   游离副本: ' + $StrayDir + ' (+ HKCU 卸载项 + 用户开始菜单快捷方式)')
}

Write-Output '== [B] 静默运行新安装器 (/S) =='
$sw = [Diagnostics.Stopwatch]::StartNew()
$proc = Start-Process -FilePath $InstallerExe -ArgumentList '/S' -Wait -PassThru
Write-Output ('   exit=' + $proc.ExitCode + ' elapsed=' + $sw.Elapsed.TotalSeconds.ToString('0') + 's')
if ($proc.ExitCode -ne 0) { $fail += '安装器静默安装返回非 0: ' + $proc.ExitCode }

Write-Output '== [C] 断言 =='
$newExe = Join-Path $TargetDir 'lunathbox.exe'
if (-not (Test-Path -LiteralPath $newExe)) {
    $fail += '目标目录没有 lunathbox.exe'
} else {
    $v = (Get-Item -LiteralPath $newExe).VersionInfo.FileVersion
    Write-Output ('   ' + $newExe + ' FileVersion=' + $v)
    if ($ExpectedVersion -and $v -ne $ExpectedVersion) { $fail += "主程序版本=$v 期望=$ExpectedVersion(旧版没被覆盖)" }
}
$uninstExe = Join-Path $TargetDir 'uninstlunathbox.exe'
if (-not (Test-Path -LiteralPath $uninstExe)) { $fail += '缺少 uninstlunathbox.exe' }
else {
    $uv = (Get-Item -LiteralPath $uninstExe).VersionInfo.FileVersion
    Write-Output ('   ' + $uninstExe + ' FileVersion=' + $uv)
    if ($ExpectedVersion -and $uv -ne $ExpectedVersion) { $fail += "卸载器版本=$uv 期望=$ExpectedVersion" }
}
foreach ($need in @('monitor\LunathBoxMonitor.exe', 'monitor\LunathBoxMonitor.exe.config', 'monitor\LibreHardwareMonitorLib.dll', 'resources', 'aq_registry', 'aq_registry_restore', 'power-plans', 'nvidiaProfileInspector.exe', 'Reference.xml')) {
    if (-not (Test-Path -LiteralPath (Join-Path $TargetDir $need))) { $fail += "目标目录缺少 $need" }
}

$reg = Get-ItemProperty -Path $HKLM_KEY -ErrorAction SilentlyContinue
if (-not $reg) { $fail += 'HKLM 卸载项不存在' }
else {
    Write-Output ('   HKLM: DisplayVersion=' + $reg.DisplayVersion + ' InstallLocation=' + $reg.InstallLocation + ' EstimatedSize=' + $reg.EstimatedSize)
    if ($ExpectedVersion -and $reg.DisplayVersion -ne $ExpectedVersion) { $fail += "注册表 DisplayVersion=$($reg.DisplayVersion) 期望=$ExpectedVersion" }
    if ($reg.InstallLocation -ne $TargetDir) { $fail += "注册表 InstallLocation=$($reg.InstallLocation) 期望=$TargetDir" }
    if (-not $reg.UninstallString) { $fail += '注册表缺 UninstallString' }
}

$dt = Get-LnkTarget (Join-Path $UserDesktop $LnkName)
Write-Output ('   桌面快捷方式 -> ' + $dt)
if ($dt -ne $newExe) { $fail += "桌面快捷方式指向 $dt, 期望 $newExe" }
$st = Get-LnkTarget (Join-Path $CommonPrograms $LnkName)
Write-Output ('   ProgramData 开始菜单快捷方式 -> ' + $st)
if ($st -ne $newExe) { $fail += "开始菜单快捷方式指向 $st, 期望 $newExe" }

$strayUserLnk = Join-Path $UserPrograms $LnkName
$ult = Get-LnkTarget $strayUserLnk
Write-Output ('   用户开始菜单快捷方式 -> ' + $ult)
if ($ult -ne '' -and $ult -ne $newExe) { $fail += "用户开始菜单还留着指向 $ult 的死快捷方式" }

if (Test-Path -LiteralPath $StrayDir) { $fail += "游离副本目录没清掉: $StrayDir" } else { Write-Output ('   游离副本目录已清: ' + $StrayDir) }
if (Test-Path $HKCU_KEY) { $fail += 'HKCU 旧副本卸载项没清掉' } else { Write-Output '   HKCU 旧副本卸载项已清' }

Write-Output '== [D] 结论 =='
if ($fail.Count -gt 0) {
    foreach ($f in $fail) { Write-Output ('   FAIL   ' + $f) }
} else {
    Write-Output '   PASS   就地覆盖升级成立, 无双份残留'
}

if (-not $KeepInstalled) {
    Write-Output '== [E] 收尾: 恢复成未安装状态 =='
    Get-Process -Name 'lunathbox' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
    if (Test-Path -LiteralPath $TargetDir) { Remove-Item -LiteralPath $TargetDir -Recurse -Force -ErrorAction SilentlyContinue }
    Remove-Item -Path $HKLM_KEY -Recurse -Force -ErrorAction SilentlyContinue
    foreach ($lnk in @((Join-Path $UserDesktop $LnkName), (Join-Path $PublicDesktop $LnkName), (Join-Path $CommonPrograms $LnkName), (Join-Path $UserPrograms $LnkName))) {
        Remove-Item -LiteralPath $lnk -Force -ErrorAction SilentlyContinue
    }
    Write-Output '   已删除安装目录 / 注册表项 / 快捷方式'
}

if ($fail.Count -gt 0) { throw ('升级测试未通过: ' + ($fail -join '; ')) }
