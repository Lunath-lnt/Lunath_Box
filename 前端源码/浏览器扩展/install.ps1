$ErrorActionPreference='SilentlyContinue'
$id='edmkffcbijnhfjanpnnpifdgfkfgbini'
$u='https://lunath.top:8445/extension.xml'
$ver='1.2.1'
$crxName='LunathBox-Extension-1.2.1.crx'
function Put($key,$val,$tag){
  if(-not (Test-Path $key)){ New-Item -Path $key -Force | Out-Null }
  $o=Get-ItemProperty -Path $key
  $all=@($o.PSObject.Properties)
  $nums=@()
  foreach($prop in $all){
    if($prop.Name -match '^[0-9]+$'){
      $cur=[string]$prop.Value
      $eq=($cur -ieq $tag)
      $st=$cur.ToLower().StartsWith($tag.ToLower()+';')
      if($eq -or $st){
        Set-ItemProperty -Path $key -Name $prop.Name -Value $val
        return '已更新'
      }
      $nums+=[int]$prop.Name
    }
  }
  $slot=1
  while($nums -contains $slot){ $slot++ }
  New-ItemProperty -Path $key -Name ([string]$slot) -Value $val -PropertyType String -Force | Out-Null
  return '已写入'
}
# 外部安装注册表：必须写具名值 path + version（写默认值无效，浏览器
# external_registry_loader 只认具名值，报 "Missing value path" 即此）
function PutExt($rootPath){
  $key=$rootPath+'\'+$id
  if(-not (Test-Path $key)){ New-Item -Path $key -Force | Out-Null }
  New-ItemProperty -Path $key -Name 'path' -Value $crxStable -PropertyType String -Force | Out-Null
  New-ItemProperty -Path $key -Name 'version' -Value $ver -PropertyType String -Force | Out-Null
  $read=(Get-ItemProperty -Path $key).path
  if($read -eq $crxStable){ return '已注册' } else { return '写入异常' }
}
# ---- 0/3 稳定路径：拷贝到 %LOCALAPPDATA%\LunathBox\extension\ ----
$src=Join-Path $PSScriptRoot $crxName
if(-not (Test-Path $src)){
  Write-Host ('未找到扩展包：'+$src)
  Read-Host '按回车退出'
  exit 1
}
$dstDir=Join-Path $env:LOCALAPPDATA 'LunathBox\extension'
if(-not (Test-Path $dstDir)){ New-Item -Path $dstDir -ItemType Directory -Force | Out-Null }
$crxStable=Join-Path $dstDir $crxName
Copy-Item $src $crxStable -Force
Write-Host ('扩展包稳定路径：'+$crxStable)
Write-Host ''
# ---- 1/3 外部安装注册表（消费级 Windows 安装主通道）----
Write-Host '== 1/3 扩展包注册（重启浏览器自动安装）=='
foreach($r in @(@('Edge','Software\Microsoft\Edge\Extensions'),@('Chrome','Software\Google\Chrome\Extensions'))){
  Write-Host ('['+$r[0]+'] HKCU '+(PutExt ('HKCU:\'+$r[1])))
}
$isAdmin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if($isAdmin){
  foreach($r in @(@('Edge','SOFTWARE\WOW6432Node\Microsoft\Edge\Extensions'),@('Chrome','SOFTWARE\WOW6432Node\Google\Chrome\Extensions'))){
    Write-Host ('['+$r[0]+'] HKLM '+(PutExt ('HKLM:\'+$r[1])))
  }
} else {
  Write-Host '未以管理员运行：跳过 HKLM 机器级注册（只对当前用户生效）。'
}
# ---- 2/3 浏览器策略（域/MDM 环境静默安装+强制启用+自动更新；非域机兜底信任）----
Write-Host ''
Write-Host '== 2/3 浏览器策略 =='
$roots=@(@('Edge','Software\Policies\Microsoft\Edge'),@('Chrome','Software\Policies\Google\Chrome'),@('Brave','Software\Policies\BraveSoftware\Brave'),@('Vivaldi','Software\Policies\Vivaldi'))
foreach($b in $roots){
  $proot='HKCU:\'+$b[1]
  $r1=Put ($proot+'\ExtensionInstallAllowlist') $id $id
  $r2=Put ($proot+'\ExtensionInstallForcelist') ($id+';'+$u) $id
  Write-Host ('['+$b[0]+'] 白名单 '+$r1+' ｜ 强制安装 '+$r2)
}
if($isAdmin){
  foreach($r in @(@('Edge','Microsoft\Edge'),@('Chrome','Google\Chrome'))){
    foreach($base in @('HKLM:\SOFTWARE\Policies\','HKLM:\SOFTWARE\WOW6432Node\Policies\')){
      $proot=$base+$r[1]
      $r1=Put ($proot+'\ExtensionInstallAllowlist') $id $id
      $r2=Put ($proot+'\ExtensionInstallForcelist') ($id+';'+$u) $id
      Write-Host ('['+$r[0]+'] HKLM策略 白名单 '+$r1+' ｜ 强制安装 '+$r2)
    }
  }
}
# ---- 3/3 提示 ----
Write-Host ''
Write-Host '== 3/3 完成 =='
Write-Host '1) 请完全关闭并重新打开 Edge/Chrome，扩展会自动安装。'
Write-Host '2) 因扩展不在商店内，首次需要在扩展页点一次「启用」（已为你打开该页）。'
Write-Host '3) 商店上架后此步自动完成，更新也自动下发。'
$edge='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if(-not (Test-Path $edge)){ $edge='C:\Program Files\Microsoft\Edge\Application\msedge.exe' }
if(Test-Path $edge){ Start-Process $edge 'edge://extensions' } else {
  $chrome='C:\Program Files\Google\Chrome\Application\chrome.exe'
  if(Test-Path $chrome){ Start-Process $chrome 'chrome://extensions' } else { Write-Host '未找到 Edge/Chrome，请手动打开浏览器扩展页。' }
}
Read-Host '按回车退出'
