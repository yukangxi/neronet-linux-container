#!/bin/sh
# 启动顺序：先在后台拉起网页服务，再把主进程交给 NeroNet 原有的入口，
# 这样 QQ 与 NeroNet 的启动流程完全不变，网页只是多监听一个端口。
set -u

NODE_BIN=""
for c in "${QQ_NODE:-}" /opt/neronet/NeroNet/node /usr/local/bin/node /usr/bin/node; do
  if [ -n "$c" ] && [ -x "$c" ]; then NODE_BIN="$c"; break; fi
done

# 上游控制台（5099）首次启动时要初始化一个管理密码。
# 这里先生成一个并交给上游，同时把明文留在数据目录，网页设置在「首次登录」时可查看；
# 上游已经把密码写进 config/webui.json 时（非首次）不再生成，也不留文件。
DATA_DIR="${QQ_DATA:-/data}"
CONSOLE_CFG="$DATA_DIR/bot/config/webui.json"
CONSOLE_PASS="$DATA_DIR/neronet-console-initial-password.txt"
if [ ! -f "$CONSOLE_CFG" ] && [ -z "${NERONET_WEBUI_BOOTSTRAP_PASSWORD:-}" ]; then
  BOOT_PASS=$(head -c 64 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c1-12)
  if [ ${#BOOT_PASS} -ge 8 ]; then
    export NERONET_WEBUI_BOOTSTRAP_PASSWORD="$BOOT_PASS"
    {
      echo 'NeroNet 控制台初始密码（首次登录用，改过密码后本文件自动删除）'
      echo "密码：$BOOT_PASS"
      echo "生成时间：$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    } > "$CONSOLE_PASS" 2>/dev/null && chmod 600 "$CONSOLE_PASS"
    echo "[qq-web] 控制台初始密码已生成：$CONSOLE_PASS"
  fi
fi

if [ -n "$NODE_BIN" ]; then
  # /data 是持久卷，日志放在卷里方便排查；起不来也不阻塞 QQ 启动
  LOG="${QQ_DATA:-/data}/qq-web.log"
  # 同时写容器标准输出和日志文件：面板的容器日志里能看到网页地址与初始密码位置
  "$NODE_BIN" /opt/neronet-web/server.mjs 2>&1 | tee -a "$LOG" &
else
  echo "[qq-web] 未找到 node，跳过网页服务（QQ 与 NeroNet 不受影响）"
fi

exec /usr/local/bin/neronet-entrypoint "$@"
