# Lunath Box 开源包生成脚本
# 采用白名单复制：只打包可公开的客户端、扩展、官网、图标和公开文档。
# 闭源管理端、cloudlink、部署配置、运行密钥和不可再分发二进制不会进入输出目录。
param(
    [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $OutDir) {
    $OutDir = Join-Path $env:TEMP ("Lunath_Box_opensource_" + (Get-Date -Format "yyyyMMdd-HHmmss"))
}
if (Test-Path -LiteralPath $OutDir) {
    throw "输出目录已存在，为避免覆盖或误删请换一个新目录: $OutDir"
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$excludeDirs = @(
    "node_modules", "target", "dist", "dist-demo", "build", ".build-cache", ".build-tmp",
    "__pycache__", ".cache", ".venv", "venv", ".gradle", ".idea", ".vs", "gen", "bin", "obj", ".git"
)
$excludeFiles = @(
    "payload.zip", "*.exe", "*.dll", "*.sys", "*.node", "*.lib", "*.pdb", "*.cat",
    "*.db", "*.sqlite", "*.sqlite-*", "*.key", "*.pem", "*.pfx", "*.p12",
    ".env", ".env.*", "*.log", "*.tmp", "nvidiaProfileInspector.exe.config",
    "Reference.xml", "fxvad.inf"
)

function Copy-PublicTree {
    param(
        [Parameter(Mandatory = $true)][string]$RelativePath,
        [string[]]$ExtraExcludeDirs = @()
    )
    $src = Join-Path $RepoRoot $RelativePath
    if (-not (Test-Path -LiteralPath $src -PathType Container)) {
        throw "缺少公开目录: $RelativePath"
    }
    $dst = Join-Path $OutDir $RelativePath
    New-Item -ItemType Directory -Force -Path $dst | Out-Null
    $xd = $excludeDirs + $ExtraExcludeDirs
    & robocopy.exe $src $dst /E /XD @xd /XF @excludeFiles /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) {
        throw "复制公开目录失败: $RelativePath (robocopy=$LASTEXITCODE)"
    }
}

Write-Host "仓库根: $RepoRoot"
Write-Host "输出目录: $OutDir"

Copy-PublicTree -RelativePath "发行源码" -ExtraExcludeDirs @("R560-developer")
Copy-PublicTree -RelativePath "扩展源码"
Copy-PublicTree -RelativePath "用户网页源码"
Copy-PublicTree -RelativePath "图标"

# 公开文档只允许白名单内容；内部交接、部署配置、提示词和未发布版本不进入公开包。
$publicFiles = @(
    "README.md",
    ".gitignore",
    "文档/README.md",
    "文档/CHANGELOG.md",
    "文档/Lunath_Box_v13.3.0_更新日志.txt",
    "文档/Lunath_Box_v14.0.0_更新日志.txt",
    "文档/Lunath_Box_v14.4.0_更新日志.txt",
    "文档/工具/RELEASE.md",
    "文档/架构/PROJECT.md",
    "文档/协议/LEGAL.md",
    "文档/协议/LICENSE.md",
    "文档/协议/闭源范围说明.md",
    "文档/协议/云盘直链安全说明.md"
)
foreach ($rel in $publicFiles) {
    $src = Join-Path $RepoRoot $rel
    if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { continue }
    $dst = Join-Path $OutDir $rel
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
    Copy-Item -LiteralPath $src -Destination $dst -Force
}

foreach ($relDir in @("文档/release-notes", "文档/截图")) {
    $src = Join-Path $RepoRoot $relDir
    if (Test-Path -LiteralPath $src -PathType Container) {
        $dst = Join-Path $OutDir $relDir
        New-Item -ItemType Directory -Force -Path $dst | Out-Null
        Copy-Item -Path (Join-Path $src "*") -Destination $dst -Recurse -Force
    }
}

# 旧版若仍把 OAuth 客户端常量写在源码里，公开包统一替换为占位符。
# 当前版本已改为从环境变量读取；此时由下方密钥门禁兜底。
$oauthFile = Join-Path $OutDir "发行源码/src-tauri/src/community_tools.rs"
if (Test-Path -LiteralPath $oauthFile) {
    $text = [System.IO.File]::ReadAllText($oauthFile)
    $before = $text
    $text = [regex]::Replace($text, 'const\s+CLIENT_ID\s*:\s*&str\s*=\s*"[^"]*"\s*;', 'const CLIENT_ID: &str = "YOUR_GITCODE_CLIENT_ID";')
    $text = [regex]::Replace($text, 'const\s+CLIENT_SECRET\s*:\s*&str\s*=\s*"[^"]*"\s*;', 'const CLIENT_SECRET: &str = "YOUR_GITCODE_CLIENT_SECRET";')
    if ($text -ne $before) {
        [System.IO.File]::WriteAllText($oauthFile, $text, (New-Object System.Text.UTF8Encoding($false)))
    }
}

# 禁止闭源服务端与运行秘密进入公开输出。
$forbiddenNames = @(
    "server.cjs", "deploy.sh", "box-backend.service", "cloudlink.env",
    "cloudlink.db", "cloudlink.db-wal", "cloudlink.db-shm", "secret.key", ".adminkey"
)
$leaks = Get-ChildItem -LiteralPath $OutDir -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -in $forbiddenNames -or $_.Name -like "nginx-box*" -or
    $_.FullName -match '\\(管理平台源码|管理端源码|管理端网页源码)\\'
}
if ($leaks) {
    throw ("检测到闭源或运行秘密文件: " + (($leaks | Select-Object -ExpandProperty FullName) -join "; "))
}

$forbiddenBinaries = Get-ChildItem -LiteralPath $OutDir -Recurse -File -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Extension.ToLowerInvariant() -in @(".exe", ".dll", ".sys", ".node", ".lib", ".cat") }
if ($forbiddenBinaries) {
    throw ("公开包中发现不可再分发二进制: " + (($forbiddenBinaries | Select-Object -ExpandProperty FullName) -join "; "))
}

& (Join-Path $PSScriptRoot "scan-secrets.ps1") -Path $OutDir
if ($LASTEXITCODE -ne 0) {
    throw "密钥门禁未通过，公开包不予产出"
}

$files = Get-ChildItem -LiteralPath $OutDir -Recurse -File -Force
$bytes = ($files | Measure-Object Length -Sum).Sum
Write-Host ("开源包就绪: {0} 个文件，{1:N1} MB" -f $files.Count, ($bytes / 1MB))
Write-Host "已排除: 管理平台源码、管理端源码、cloudlink、部署配置、运行秘密、第三方二进制、构建缓存与内部文档"
