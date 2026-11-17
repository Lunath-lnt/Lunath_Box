$ErrorActionPreference='SilentlyContinue'
$id='edmkffcbijnhfjanpnnpifdgfkfgbini'
$u='https://lunath.top:8445/extension.xml'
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
$roots=@(@('Edge','Software\Policies\Microsoft\Edge'),@('Chrome','Software\Policies\Google\Chrome'),@('Brave','Software\Policies\BraveSoftware\Brave'),@('Vivaldi','Software\Policies\Vivaldi'))
foreach($b in $roots){
  $proot='HKCU:\'+$b[1]
  $r1=Put ($proot+'\ExtensionInstallAllowlist') $id $id
  $r2=Put ($proot+'\ExtensionInstallForcelist') ($id+';'+$u) $id
  Write-Host ('['+$b[0]+'] 白名单 '+$r1+' ｜ 强制安装 '+$r2)
}
Write-Host ''
Write-Host '完成：企业策略 ExtensionInstallForcelist 已注册（HKCU 用户级，无需管理员）。'
Write-Host '请完全关闭并重新打开 Edge/Chrome，扩展会自动静默安装并强制启用，后续更新同源自动下发。'
$edge='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if(-not (Test-Path $edge)){ $edge='C:\Program Files\Microsoft\Edge\Application\msedge.exe' }
if(Test-Path $edge){ Start-Process $edge 'edge://extensions' } else {
  $chrome='C:\Program Files\Google\Chrome\Application\chrome.exe'
  if(Test-Path $chrome){ Start-Process $chrome 'chrome://extensions' } else { Write-Host '未找到 Edge/Chrome，请手动打开浏览器扩展页。' }
}
Read-Host '按回车退出'