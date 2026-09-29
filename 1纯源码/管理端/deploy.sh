#!/usr/bin/env bash
# 在服务器 root 执行: bash /opt/box-backend/deploy.sh
#
# 同步范围（重要）
#   应当同步: server.cjs, deploy.sh, nginx-*.conf, box-backend.service, admin/, public/
#   不应同步: data/*.json      —— 心声墙留言、用户反馈是服务器运行时状态，
#             本地副本是旧快照，覆盖上去等于抹掉线上数据；
#             data/config/*.json —— 只有你确认"要以本地版本发布"时才同步，
#             否则线上更新日志/下载配置会被回退到旧版本。
# 本脚本会在改动前把服务器现状整份备份到 /opt/box-backend/_backup/<时间戳>，
# 回滚: cp -a 备份目录里的 data 与 server.cjs 回去，再 systemctl restart box-backend。
set -e
cd /opt/box-backend
NODEBIN="$(command -v node || echo /usr/bin/node)"
echo "[1/7] node 路径: $NODEBIN"

# 0) 部署前整份备份（数据 + 当前后端 + nginx 站点配置）
STAMP="$(date +%Y%m%d-%H%M%S)"
BK=/opt/box-backend/_backup/$STAMP
mkdir -p "$BK"
[ -d data ]        && cp -a data        "$BK/data"
[ -f server.cjs ]  && cp -a server.cjs  "$BK/server.cjs"
[ -f .adminkey ]   && cp -a .adminkey   "$BK/adminkey.copy"
[ -e /etc/nginx/sites-enabled/box.lunath.top.conf ] && cp -a /etc/nginx/sites-enabled/box.lunath.top.conf "$BK/nginx.conf"
echo "部署前快照已保存到 $BK"

# 1) admin key (首次生成, 保留已有)
# 首次部署时随机生成一个 32 位十六进制密钥。密钥只保存在服务器的 .adminkey,
# 不要写进本文件、前端页面或任何公开仓库; 需要更换时直接替换服务器上的 .adminkey。
if [ ! -f .adminkey ]; then
  openssl rand -hex 16 > .adminkey
  echo "[1/7] 已随机生成新的管理密钥"
  echo "      查看(仅本次, 请当场抄到密码管理器): cat /opt/box-backend/.adminkey"
else
  # 以前这里无条件 echo ADMIN_KEY=... ，密钥会进终端历史、屏幕缓冲和任何被截图/粘贴的对话。
  echo "[1/7] 沿用已有密钥，需要时自行查看: cat /opt/box-backend/.adminkey"
fi
chmod 600 .adminkey

# 2) icc-tools.zip 占位(若缺) —— 真实文件后续上传到 /opt/box-backend/downloads/ 替换
#    原脚本在 downloads/ 不存在时直接 `: > downloads/icc-tools.zip` 会失败退出(set -e)
mkdir -p downloads/media downloads/icons
if [ ! -f downloads/icc-tools.zip ]; then
  : > downloads/icc-tools.zip
  echo "icc-tools.zip 占位已生成(空文件, 需上传真实文件替换)"
fi

# 3) systemd 单元
#    后端以 root 运行过(原单元没有 User=)，一旦 server.cjs 被攻破就是整机沦陷；
#    这里保留 root 启动(无需改动 /opt 归属)，但加上内核提权面收敛的沙箱指令。
#    如需进一步降权: useradd -r box && chown -R box:box /opt/box-backend && 增加 User=box
cat > /etc/systemd/system/box-backend.service <<EOF
[Unit]
Description=Lunath Box backend (box.lunath.top)
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/box-backend
ExecStart=$NODEBIN /opt/box-backend/server.cjs
Restart=always
RestartSec=3
Environment=PORT=5216
Environment=HOST=127.0.0.1
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable box-backend
systemctl restart box-backend
sleep 2
systemctl --no-pager status box-backend | head -6 || true

# 4) 本地端口自检
echo "== /api/status =="; curl -s http://127.0.0.1:5216/api/status
echo; echo "== /api/categories =="; curl -s http://127.0.0.1:5216/api/categories | head -c 200
echo
# 后端启动日志里若打印了 .adminkey 缺失告警，说明密钥文件丢了
if curl -s http://127.0.0.1:5216/api/status | grep -q '"ok":true'; then
  echo "[4/7] 后端自检通过"
else
  echo "[4/7] 后端自检失败，查看: journalctl -u box-backend -n 50"
  exit 1
fi

# 5) nginx HTTP-only + 证书
#    原脚本每次都无条件 certbot certonly：证书仍在有效期内重复申请会触发
#    Let's Encrypt 的每域名每周 5 张证书限额，严重时整周无法再签发。
cp /opt/box-backend/nginx-box.http.conf /etc/nginx/sites-enabled/box.lunath.top.conf
mkdir -p /var/www/certbot
nginx -t && systemctl reload nginx
if ! certbot certificates 2>/dev/null | grep -q "box.lunath.top"; then
  certbot certonly --webroot -w /var/www/certbot -d box.lunath.top --non-interactive --agree-tos -m lunath@lunath.top \
    || certbot certonly --webroot -w /var/www/certbot -d box.lunath.top --non-interactive --agree-tos --register-unsafely-without-email
else
  echo "证书已存在，跳过申请（续期由 certbot 的 systemd timer 负责）"
fi

# 6) 完整 nginx(443 反代)
cp /opt/box-backend/nginx-box.lunath.top.conf /etc/nginx/sites-enabled/box.lunath.top.conf
nginx -t && systemctl reload nginx
echo "== 反代自检(需证书已就绪) =="
curl -s -o /dev/null -w "box.lunath.top / -> %{http_code}\n" https://box.lunath.top/ || echo "(本地 curl 域名可能 DNS 未生效, 用 IP+Host 复核)"
curl -s -o /dev/null -w "box.lunath.top /api/status -> %{http_code}\n" https://box.lunath.top/api/status || true

# 7) 部署后校验: 线上版本号与本地发布意图是否一致（防止 data 回退）
LIVE_JSON=$(curl -s https://box.lunath.top/api/releases/latest)
LIVE_TAG=$(echo "$LIVE_JSON" | grep -o '"tag_name":"[^"]*"' | head -1 | cut -d'"' -f4)
ASSET_URL=$(echo "$LIVE_JSON" | grep -o '"browser_download_url":"[^"]*"' | head -1 | cut -d'"' -f4)
LOCAL_TAG=$(grep -o '"version": *"[^"]*"' data/config/changelog.json 2>/dev/null | head -1 | cut -d'"' -f4)
echo "[7/7] 线上最新版本=${LIVE_TAG:-?}  本次待发布=${LOCAL_TAG:-?}"
if [ -n "${LIVE_TAG}" ] && [ -n "${LOCAL_TAG}" ] && [ "${LIVE_TAG}" != "${LOCAL_TAG}" ]; then
  echo "      提示: 两者不一致，说明 data/config/changelog.json 与线上不同。"
  echo "      若本次就是要发这个版本 -> 忽略；若是误用旧副本 -> 从 $BK 恢复 data 后 restart。"
fi
# 安装包可达性: v10.0.10 那次就是日志里写了地址、文件却没上传，全站下载按钮 404 了两天
#   必须用 GET 探活: 后端只注册 GET 路由，HEAD 一律 404，用 curl -I 会永远误报坏链。
#   再校验开头两个字节是 MZ(pe): 防止"任意路径都回同一份内容"的网盘端点被当成下载成功。
if [ -n "$ASSET_URL" ]; then
  CODE=$(curl -s -o /dev/null -m 25 -w "%{http_code}" -r 0-512 "$ASSET_URL")
  MAGIC=$(curl -s -m 25 -r 0-1 "$ASSET_URL" 2>/dev/null | head -c 2)

  if { [ "$CODE" = "200" ] || [ "$CODE" = "206" ]; } && [ "$MAGIC" = "MZ" ]; then
    echo "      最新版安装包可下载: $ASSET_URL"
  else
    echo "      警告: 最新版安装包 HTTP=${CODE} 开头=${MAGIC}(应为 MZ) —— $ASSET_URL"
    echo "      日志里写了地址但文件不在，全站下载按钮都是坏链。请把 exe 上传到该地址后再收尾。"
  fi
else
  echo "      提示: 线上最新版没有 asset 下载链接，下载按钮会隐藏。"
fi
echo "DEPLOY_DONE  备份: $BK"
