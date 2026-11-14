#!/usr/bin/env bash
# 演示站(dist-demo)原子发布脚本 —— 在服务器上执行
#
# 背景（TASK-3 查清的事实）：
#   https://lunath.top:8445/demo/ 并不是由后端进程提供，而是 nginx 直接读静态目录：
#       /etc/nginx/sites-available/lunath.top.conf
#       location /demo/ { root /opt/box-backend/public; try_files $uri $uri/ /demo/index.html; }
#   即线上目录 = /opt/box-backend/public/demo/
#   注意 try_files 的回退是 /demo/index.html：**缺失的 chunk 会返回 200 + HTML**，
#   浏览器把它当 JS 解析会报语法错，而不是 404 —— 所以发布必须整体、原子替换，
#   不能逐个文件覆盖（历史上多次并发/半途发布就是这样打出 ERR_CONNECTION_CLOSED 与解析错误的）。
#
# 用法（本地先把构建产物打成一个 tar.gz 上传）：
#   本地: tar -czf dist-demo.tar.gz -C 前端源码/客户端/dist-demo .      # 注意 -C ... . 让包内是顶层文件
#   本地: scp -P 22 dist-demo.tar.gz root@154.36.163.225:/tmp/
#   远端: bash /opt/box-backend/deploy-demo.sh
set -euo pipefail

PUBLIC=/opt/box-backend/public
DEMO=$PUBLIC/demo
TARBALL=${1:-/tmp/dist-demo.tar.gz}
STAMP=$(date +%Y%m%d-%H%M%S)
STAGE=$PUBLIC/.demo-stage-$STAMP
BK=/root/backups/demo-$STAMP

[ -f "$TARBALL" ] || { echo "找不到构建包: $TARBALL"; exit 1; }

echo "[1/6] 解包到暂存目录 $STAGE"
rm -rf "$STAGE"; mkdir -p "$STAGE"
tar -xzf "$TARBALL" -C "$STAGE"

# 兼容两种打包方式：包内是顶层文件，或包内多一层 dist-demo/
if [ ! -f "$STAGE/index.html" ]; then
  if [ -d "$STAGE/dist-demo" ] && [ -f "$STAGE/dist-demo/index.html" ]; then
    mv "$STAGE/dist-demo" "$STAGE/.inner"; mv "$STAGE/.inner"/* "$STAGE/"; rmdir "$STAGE/.inner" 2>/dev/null || true
  fi
fi
[ -f "$STAGE/index.html" ] || { echo "构建包里没有 index.html，终止（线上未改动）"; rm -rf "$STAGE"; exit 1; }

# 引用完整性自检：index.html 里引用的 assets 必须在本次产物内，否则一等发布就是坏的
echo "[2/6] 引用完整性自检"
MISSING=0
for f in $(grep -oE '(src|href)="[^"]+"' "$STAGE/index.html" | sed -E 's/.*="([^"]+)"/\1/' | grep -vE '^(https?:|//|#|data:)' | sed 's|^/demo/||; s|^\./||; s|^/||' | sort -u || true); do
  case "$f" in
    *.js|*.css) [ -e "$STAGE/$f" ] || { echo "  缺失: $f"; MISSING=1; } ;;
  esac
done
[ "$MISSING" = "0" ] || { echo "产物自检失败，终止（线上未改动）"; rm -rf "$STAGE"; exit 1; }
echo "  引用完整"

# 备份当前线上目录（只保留最近 2 份，避免撑爆磁盘）
echo "[3/6] 备份 $DEMO -> $BK"
mkdir -p /root/backups
if [ -d "$DEMO" ]; then cp -a "$DEMO" "$BK"; chmod -R a+rX "$BK" 2>/dev/null || true; fi
# 注意 set -e + pipefail：没有任何备份时 ls 返回非 0，必须 || true，否则首次发布会在这一步中断
ls -1dt /root/backups/demo-* 2>/dev/null | tail -n +3 | xargs -r rm -rf || true

# 权限：nginx worker(www-data) 必须能读
echo "[4/6] 设置权限"
chmod -R a+rX "$STAGE"

echo "[5/6] 原子替换（两次 rename，间隙为微秒级；旧目录留作回滚）"
OLD=$PUBLIC/.demo-old-$STAMP
if [ -d "$DEMO" ]; then mv "$DEMO" "$OLD"; fi
mv "$STAGE" "$DEMO"
echo "  旧版本: $OLD   （回滚: rm -rf $DEMO && mv $OLD $DEMO）"

echo "[6/6] 线上校验"
for u in /demo/ /demo/index.html; do
  curl -sk -o /dev/null -w "  https://lunath.top:8445$u -> %{http_code} %{content_type}\n" --resolve lunath.top:8445:127.0.0.1 "https://lunath.top:8445$u"
done
ENTRY=$(grep -oE 'src="/demo/assets/[^"]+"' "$DEMO/index.html" | head -1 | sed -E 's/.*="([^"]+)"/\1/' || true)
if [ -n "$ENTRY" ]; then
  curl -sk -o /dev/null -w "  $ENTRY -> %{http_code} %{content_type} %{size_download}B\n" --resolve lunath.top:8445:127.0.0.1 "https://lunath.top:8445$ENTRY"
fi
echo "DEMO_DEPLOY_DONE  $DEMO  (backup: $BK)"
