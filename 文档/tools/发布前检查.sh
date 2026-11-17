#!/usr/bin/env bash
# 发布端检查：只扫工作树(待发布文件)。
# 范围口径(2026-11-17)：凭据/二进制=全树零容忍；AI痕迹/绝对路径/IP=只管随包发布内容——archive\ 为开发历史、不随包发布，整目录排除。
# 阻断级(退纯)=凭据形态/AI协作痕迹/失效路径；警告级=需人工逐条确认。
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR/.."

echo "== 待发布文件 $(git ls-files | wc -l) 个，其中文本 $(git ls-files | grep -Ei '\.(txt|md|json|js|ts|tsx|rs|toml|html|css|ps1|sh|ini|cfg|yml|yaml|lock|cjs|mjs)$' | wc -l) 个  (仓库: $(pwd))"

BLOCK=0
WARN=0

# ── 阻断级：凭据形态 ──────────────────────────────────────────
PAT_CRED=$'(password|passwd|secret|access[_-]?key|api[_-]?key|token)[[:space:]]*[=:][[:space:]]*[\"\'][^\"\']{6,}|[Bb]EGIN (OPENSSH |RSA |EC )?PRIVATE KEY|ssh-(ed25519|rsa) [A-Za-z0-9+/]{40,}'
echo "-- 阻断级: 凭据形态 --"
HITS=$(git grep -nIE "$PAT_CRED" -- . 2>/dev/null | grep -viE 'proxy_config\.rs|security_host\.html|placeholder|your[_-]?key|<[^>]*>' | head -30)
if [ -n "$HITS" ]; then echo "$HITS" | sed 's/^/[阻断] /'; BLOCK=$((BLOCK+1)); else echo "   无命中"; fi

# ── 阻断级：AI 协作痕迹 ──────────────────────────────────────
PAT_AI='(ZCode|OpenCode|Qoder_CN|Qoder|CodeBuddy|Trae|Claude ?Code|WorkBuddy|Lunath_AI)'
echo "-- 阻断级: AI 协作痕迹 --"
HITS=$(git grep -nIE "$PAT_AI" -- . ':(exclude)archive' ':(exclude)tools/发布前检查.sh' 2>/dev/null | head -30)
if [ -n "$HITS" ]; then echo "$HITS" | sed 's/^/[阻断] /'; BLOCK=$((BLOCK+1)); else echo "   无命中"; fi

# ── 阻断级：本机绝对路径（暴露用户名与工作区结构，换机器即失效）──
# 白名单：代码里合法的系统目录（C:\Users\Public、%AppData% 之类）与文档里的通配示例。
PAT_LOCAL='[A-Za-z]:[\\/]{1,2}(Users[\\/]+[A-Za-z0-9._-]+|Lunath_AI|WorkBuddy|Qoder)'
echo "-- 阻断级: 本机绝对路径 --"
HITS=$(git grep -nIE "$PAT_LOCAL" -- . ':(exclude)archive' 2>/dev/null \
  | grep -vE 'Users[\\/]+(Public|Default|All Users|\*|%|[A-Za-z0-9._-]*\*)' | head -30)
if [ -n "$HITS" ]; then echo "$HITS" | sed 's/^/[阻断] /'; BLOCK=$((BLOCK+1)); else echo "   无命中"; fi

# ── 阻断级：第三方专有二进制（禁止公开分发）─────────────────
# 见 前端源码/客户端/OPEN_SOURCE_NOTICES.md：汽水签名依赖 bdms.node / metasecml.dll / node.exe
# 与 fxvad 驱动本体 fxvad.sys/.inf/.cat 均无再分发授权，仅允许本地打包时补齐，不得入仓。
PAT_BIN='(bdms\.node|metasecml\.dll|fxvad\.sys|fxvad\.inf|fxvadntamd64\.cat|PawnIO_setup\.exe|qishui-auth/node\.exe)'
echo "-- 阻断级: 第三方专有二进制 --"
HITS=$(git ls-files | grep -E "$PAT_BIN" | head -30)
if [ -n "$HITS" ]; then echo "$HITS" | sed 's/^/[阻断] /'; BLOCK=$((BLOCK+1)); else echo "   无命中"; fi

# ── 警告级：形似公网 IPv4 ────────────────────────────────────
echo "-- 警告级: 形似公网 IPv4 的字符串(版本号/哨兵值常见误报) --"
HITS=$(git grep -nIE '\b(0?[1-9]|1[0-9]?[0-9]|2[0-4][0-9]|25[0-5])\.(0?[0-9]|1[0-9]?[0-9]|2[0-4][0-9]|25[0-5])\.[0-9]{1,3}\.[0-9]{1,3}\b' -- . ':(exclude)archive' 2>/dev/null \
  | grep -vE '0\.0\.0\.|127\.0\.0|10\.0\.0\.1|192\.168\.|255\.255|6\.0\.0\.0|223\.5\.5\.5|119\.29\.29\.29|114\.114\.114\.114|1\.0\.0\.3|9\.9\.3|10\.4\.0|0\.0\.0\.1' | head -12)
if [ -n "$HITS" ]; then echo "$HITS" | sed 's/^/[警告] /'; WARN=$((WARN+1)); else echo "   无命中"; fi

# ── 警告级：产品功能里合法出现的 AI 名词(清理规则库等) ────────
echo "-- 警告级: AI 名词(winapp2.ini 清理规则库等合法场景) --"
HITS=$(git grep -nIE 'Claude|Copilot|ChatGPT|Gemini|DeepSeek' -- '*.ini' 2>/dev/null | head -12)
if [ -n "$HITS" ]; then echo "$HITS" | sed 's/^/[警告] /'; WARN=$((WARN+1)); else echo "   无命中"; fi

echo "----------------------------------------------------------------"
if [ "$BLOCK" -gt 0 ]; then
  echo "结论: 有 ${BLOCK} 类阻断级命中，禁止发布。警告 ${WARN} 类需逐条确认。"
  exit 1
fi
echo "结论: 未发现凭据或协作痕迹泄露。${WARN} 项警告不阻断，发布端自行确认。"
exit 0
