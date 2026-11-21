# Lunath Box 开源打包脚本
# 产出干净的开源文件夹：不含服务器连接板块源码（后端握手/部署/管理端登录）。
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package-opensource.ps1 [-OutDir 路径]
param(
    [string]$OutDir = ""
)
$ErrorActionPreference = "Stop"
$Src = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
if (-not $OutDir) { $OutDir = Join-Path $env:TEMP ("Lunath_Box_opensource_" + (Get-Date -Format "yyyyMMdd-HHmmss")) }

# 服务器连接板块：一律排除（后端握手实现、部署脚本、nginx 配置、systemd 单元、
# 管理后台页面、发布安装包）。按开源协议要求不上传这些实现细节。
$ExcludeDirs = @("管理平台源码/管理端源码","管理平台源码/管理端网页源码","发行版","文档")

Write-Host "源: $Src"
Write-Host "目标: $OutDir"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$skipNames = $ExcludeDirs + @("node_modules","target","dist","dist-demo","build","__pycache__",".cache",".venv","venv",".gradle",".idea",".vs","bin","obj","gen")
# robocopy.exe 参数在复制阶段直接跳过依赖、构建产物与发布目录，避免先复制数十 GB 再清理。
$robocopyArgs = @($Src, $OutDir, "/E", "/XD") + $skipNames + @("/XF", "payload.zip", "Lunath_Box_*.exe", "/NFL", "/NDL", "/NJH", "/NJS", "/NP");
& robocopy.exe @robocopyArgs | Out-Host
$copyCode = $LASTEXITCODE
if ($copyCode -ge 8) { throw ("robocopy 失败, exit=" + $copyCode) }

# 客户端源码里的构建产物/依赖再清一遍（保留锁文件）
$client = Join-Path $OutDir "发行源码"
foreach ($p in @("node_modules","src-tauri/target","src-tauri/gen","dist","dist-demo","monitor/bin","monitor/obj","installer/node_modules","installer/src-tauri/target","installer/src-tauri/gen","uninstaller/node_modules","uninstaller/src-tauri/target","uninstaller/src-tauri/gen")) {
    $full = Join-Path $client $p
    if (Test-Path $full) { Remove-Item -LiteralPath $full -Recurse -Force }
}

# payload.zip 是打安装器时才生成的中间产物（60MB+），不进仓库
$payload = Join-Path $client "installer/src-tauri/payload.zip"
if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload -Force }

# 源码目录里可能残留的历史构建安装包一律不进开源包
Get-ChildItem $OutDir -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Extension -eq ".exe" -and $_.Name -like "Lunath_Box_*" } | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }

# 校验：开源目录内不得出现服务器连接实现
$leak = Get-ChildItem $OutDir -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -in @("server.cjs","deploy.sh") -or $_.Name -like "nginx-box*" -or $_.Name -like "box-backend.service" }
if ($leak) {
    Write-Host "!! 检测到服务器连接板块文件泄露:" -ForegroundColor Red
    $leak | ForEach-Object { Write-Host $_.FullName }
    exit 1
}
# === 密钥治理 1/2: 替换桩 ===
# src-tauri\src\community_tools.rs 里硬编码了 GitCode OAuth 的 CLIENT_ID/CLIENT_SECRET
# (运行期换 token 要用), 但这两个值属于用户私有凭据, 不得进开源包。
# 这里只把两个字面量替换成占位符(文件保留, 删了会编译不过), 使用者自行去 GitCode 控制台
# 注册 OAuth 应用后填回; 主工程源码不受影响, 运行期语义不变。
$oauthFile = Join-Path $OutDir "发行源码/src-tauri/src/community_tools.rs"
if (Test-Path -LiteralPath $oauthFile) {
    $text = [System.IO.File]::ReadAllText($oauthFile)
    $before = $text
    $text = [regex]::Replace($text, 'const\s+CLIENT_ID\s*:\s*&str\s*=\s*"[^"]*"\s*;', 'const CLIENT_ID: &str = "YOUR_GITCODE_CLIENT_ID";')
    $text = [regex]::Replace($text, 'const\s+CLIENT_SECRET\s*:\s*&str\s*=\s*"[^"]*"\s*;', 'const CLIENT_SECRET: &str = "YOUR_GITCODE_CLIENT_SECRET";')
    if ($text -ne $before) {
        [System.IO.File]::WriteAllText($oauthFile, $text, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host "已替换开源包内 GitCode OAuth 凭据为占位符: 发行源码/src-tauri/src/community_tools.rs"
    } else {
        Write-Warning "community_tools.rs 里没找到 CLIENT_ID/CLIENT_SECRET 常量, 请确认是否已改名"
    }
} else {
    Write-Warning "开源包里没有 community_tools.rs, 跳过凭据替换"
}

# === 密钥治理 2/2: 通用密钥门禁 ===
# 同一份门禁覆盖整棵开源输出树(src-tauri/src 全量, 不止 community_tools.rs),
# 命中 CLIENT_SECRET/token/password/ssh/root@/高熵串/私钥块 即 exit 1。
& (Join-Path $PSScriptRoot "scan-secrets.ps1") -Path $OutDir
if ($LASTEXITCODE -ne 0) {
    Write-Host "!! 密钥门禁未通过, 开源包不予产出" -ForegroundColor Red
    exit 1
}

$cnt = (Get-ChildItem $OutDir -Recurse -File -Force | Measure-Object).Count
Write-Host "开源包就绪: $OutDir ($cnt 个文件)"
Write-Host ("已排除: " + ($ExcludeDirs -join ", "))

