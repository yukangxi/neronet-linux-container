#!/bin/sh
# 启动顺序：先在后台拉起网页服务，再把主进程交给 NeroNet 原有的入口，
# 这样 QQ 与 NeroNet 的启动流程完全不变，网页只是多监听一个端口。
set -u

NODE_BIN=""
for c in "${QQ_NODE:-}" /opt/neronet/NeroNet/node /usr/local/bin/node /usr/bin/node; do
  if [ -n "$c" ] && [ -x "$c" ]; then NODE_BIN="$c"; break; fi
done

if [ -n "$NODE_BIN" ]; then
  # /data 是持久卷，日志放在卷里方便排查；起不来也不阻塞 QQ 启动
  LOG="${QQ_DATA:-/data}/qq-web.log"
  # 同时写容器标准输出和日志文件：这样面板的容器日志里能看到访问密码与访问地址
  "$NODE_BIN" /opt/neronet-web/server.mjs 2>&1 | tee -a "$LOG" &
  echo "[qq-web] 网页服务启动中，端口 ${QQ_WEB_PORT:-8080}"
  echo "[qq-web] 初始密码见下面的日志行，也会写到 ${QQ_DATA:-/data}/webui-initial-password.txt（改密后自动删除）"
else
  echo "[qq-web] 未找到 node，跳过网页服务（QQ 与 NeroNet 不受影响）"
fi

exec /usr/local/bin/neronet-entrypoint "$@"
