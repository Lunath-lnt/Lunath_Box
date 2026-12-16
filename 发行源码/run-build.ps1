$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$tmp = if ($env:LUNATHBOX_BUILD_TMP) { $env:LUNATHBOX_BUILD_TMP } else { Join-Path $Root '.build-tmp' }
if (-not (Test-Path -LiteralPath $tmp)) { New-Item -ItemType Directory -Path $tmp | Out-Null }
$env:TMP = $tmp
$env:TEMP = $tmp
$env:CARGO_BUILD_JOBS = '1'
Write-Host ('wrapper root=' + $Root)
Write-Host ('wrapper TMP=' + $env:TMP)
Write-Host ('wrapper JOBS=' + $env:CARGO_BUILD_JOBS)
& (Join-Path $Root 'installer\build-release.ps1')
Write-Host ('wrapper exit=' + $LASTEXITCODE)
