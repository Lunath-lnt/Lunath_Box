$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$tmp = Join-Path $Root '.build-tmp'
if (-not (Test-Path -LiteralPath $tmp)) { New-Item -ItemType Directory -Path $tmp | Out-Null }
$env:TMP = $tmp
$env:TEMP = $tmp
$env:CARGO_BUILD_JOBS = '1'
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '1'
$env:CARGO_PROFILE_RELEASE_LTO = 'false'
$env:CARGO_PROFILE_RELEASE_DEBUG = 'false'
$env:CARGO_TARGET_DIR = Join-Path $Root 'src-tauri\target'
Write-Host ('wrapper root=' + $Root)
Write-Host ('wrapper TMP=' + $env:TMP)
Write-Host ('wrapper JOBS=' + $env:CARGO_BUILD_JOBS)
& (Join-Path $Root 'installer\build-release.ps1')
Write-Host ('wrapper exit=' + $LASTEXITCODE)