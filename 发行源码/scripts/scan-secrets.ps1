param(
    [Parameter(Mandatory = $true)][string]$Path,
    [switch]$ShowAll,
    [int]$MaxFileSizeKB = 2048
)

# 开源交付密钥门禁: 扫描目录里的明文凭据, 命中即 exit 1。
# 由 scripts\package-opensource.ps1 在"替换桩"之后调用; 也可以单独对整个源码树跑:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\scan-secrets.ps1 -Path src-tauri\src
# 规则覆盖任务要求: CLIENT_SECRET / client_secret / token / password / ssh / root@ / 高熵串 / 私钥块。
# 白名单见 scripts\secret-scan-allowlist.txt (只放协议公开常量与测试假样本, 每条写明理由)。
$ErrorActionPreference = 'Continue'

$rules = [ordered]@{
    'private-key'     = '-----BEGIN [A-Z ]*PRIVATE KEY-----'
    'token-prefix'    = '(?:(?:ghp_|gho_|ghs_|ghr_)[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_\-]{20,}|sk-[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9\-]{10,}|AKIA[0-9A-Z]{12,})'
    'ssh-connection'  = '(?i)(?:ssh\s+-i\s+\S+|ssh\s+[A-Za-z0-9_.\-]+@\S+|root@\d{1,3}(?:\.\d{1,3}){3})'
    'password-assign' = '(?i)(?:password|passwd|pwd)\s*[:=]\s*["''][^"''\s]{6,}["'']'
    'secret-assign'   = '(?i)(?:client[_-]?secret|app[_-]?secret|api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token)\s*[:=]\s*["''][^"''\s]{8,}["'']'
    'hex-secret'      = '(?i)(?:client[_-]?id|client[_-]?secret|token|secret|api[_-]?key)[^=]{0,24}[=:]\s*["''][0-9a-f]{24,}["'']'
    'entropy-hex32'   = '[:=]\s*["''][0-9a-fA-F]{32,}["'']'
    'entropy-b64-40'  = '[:=]\s*["''][A-Za-z0-9+/]{40,}={0,2}["'']'
}

# 免扫描的已知噪声: 锁文件里的 integrity 哈希、sourcemap、压缩产物目录
$skipFileNames = @('package-lock.json', 'Cargo.lock', 'pnpm-lock.yaml', 'yarn.lock', 'npm-shrinkwrap.json')
$skipDirNames = @('node_modules', 'target', 'dist', 'dist-demo', 'build', 'gen', '__pycache__', '.cache', '.venv', 'venv', '.gradle', '.idea', '.vs', 'bin', 'obj', '.git', '管理平台源码/管理端源码', '管理平台源码/管理端网页源码', '发行版')
$skipPathPatterns = @('\\用户网页源码\\demo\\assets\\')
$exts = @('.rs', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.ps1', '.psm1', '.toml', '.yml', '.yaml', '.env', '.md', '.txt', '.config', '.ini', '.sh', '.bat', '.cmd', '.html', '.css', '.py', '.java', '.cs', '.go', '.sql', '.xml', '.properties', '.conf')
$bareNames = @('.env', '.npmrc', '.gitignore', '.gitattributes', 'Dockerfile', 'Makefile')

$root = (Resolve-Path -LiteralPath $Path).Path
Write-Host ('扫描目录: ' + $root)

$skipDirPattern = ('\\(' + (($skipDirNames | ForEach-Object { [regex]::Escape($_) }) -join '|') + ')(\\|$)')
$skipPathPattern = ($skipPathPatterns -join '|')
$fileList = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue |
    Where-Object {
        $_.DirectoryName -notmatch $skipDirPattern -and
        $_.FullName -notmatch $skipPathPattern -and
        ($skipFileNames -notcontains $_.Name) -and
        ($_.Length -le ($MaxFileSizeKB * 1024)) -and
        (($exts -contains $_.Extension.ToLower()) -or ($bareNames -contains $_.Name))
    })
Write-Host ('待扫文件: ' + $fileList.Count + ' 个; 规则: ' + $rules.Count + ' 条')

if ($fileList.Count -eq 0) {
    Write-Host '没有可扫描的文本文件'
    exit 0
}

# 合并成一条 alternation, 命名捕获组回填规则名, 每个文件只读一遍
$pattern = ($rules.GetEnumerator() | ForEach-Object { '(?<' + $_.Key.Replace('-', '_') + '>' + $_.Value + ')' }) -join '|'
$hits = @()
$sw = [Diagnostics.Stopwatch]::StartNew()
foreach ($m in ($fileList | Select-String -Pattern $pattern -AllMatches -ErrorAction SilentlyContinue)) {
    foreach ($mm in $m.Matches) {
        $ruleName = ''
        foreach ($name in $rules.Keys) {
            $g = $mm.Groups[$name.Replace('-', '_')]
            if ($g -and $g.Success) { $ruleName = $name; break }
        }
        $hits += [pscustomobject]@{ Path = $m.Path; LineNumber = $m.LineNumber; Rule = $ruleName }
    }
}
Write-Host ('扫描耗时: ' + $sw.Elapsed.TotalSeconds.ToString('0.0') + 's')

$rel = $root.TrimEnd('\') + '\'
$allowFile = Join-Path $PSScriptRoot 'secret-scan-allowlist.txt'
$allow = @()
if (Test-Path -LiteralPath $allowFile) {
    foreach ($line in (Get-Content -LiteralPath $allowFile)) {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith('#')) { continue }
        $parts = $t.Split('|')
        if ($parts.Count -ge 3) {
            $allow += [pscustomobject]@{ Path = $parts[0].Trim(); Rule = $parts[1].Trim(); Reason = $parts[2].Trim() }
        }
    }
}

$real = @()
$ignored = @()
foreach ($h in ($hits | Sort-Object Path, LineNumber -Unique)) {
    $p = $h.Path
    if ($p.StartsWith($rel)) { $p = $p.Substring($rel.Length) }
    $hit = [pscustomobject]@{ Rel = ($p -replace '\\', '/'); LineNumber = $h.LineNumber; Rule = $h.Rule }
    $ok = $false
    foreach ($a in $allow) {
        if ($a.Rule -ne '*' -and $a.Rule -ne $hit.Rule) { continue }
        if ($hit.Rel -like ('*' + ($a.Path -replace '\\', '/') + '*')) { $ok = $true; break }
    }
    if ($ok) { $ignored += $hit } else { $real += $hit }
}

if ($ignored.Count -gt 0) {
    Write-Host ('白名单忽略 ' + $ignored.Count + ' 处 (协议公开常量/测试假样本, 见 scripts\secret-scan-allowlist.txt):')
    foreach ($h in $ignored) { Write-Host ('  - ' + $h.Rel + ':' + $h.LineNumber + ' [' + $h.Rule + ']') }
}

if ($real.Count -eq 0) {
    Write-Host 'OK 未发现明文凭据 (CLIENT_SECRET / token / password / ssh / root@ / 高熵串 / 私钥块)' -ForegroundColor Green
    exit 0
}

Write-Host ('!! 命中 ' + $real.Count + ' 处疑似明文凭据:') -ForegroundColor Red
foreach ($h in ($real | Select-Object -First 200)) {
    Write-Host ('  ' + $h.Rel + ':' + $h.LineNumber + '  [' + $h.Rule + ']')
}
if ($real.Count -gt 200) { Write-Host ('  ... 其余 ' + ($real.Count - 200) + ' 处省略') }
Write-Host '门禁结论: FAIL(命中即 exit 1)' -ForegroundColor Red
exit 1
