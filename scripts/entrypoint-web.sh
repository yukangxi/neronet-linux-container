#!/bin/sh
# 启动顺序：先在后台拉起网页服务，再把主进程交给 NeroNet 原有的入口，
# 这样 QQ 与 NeroNet 的启动流程完全不变，网页只是多监听一个端口。
#
# 日志约定：容器标准输出（面板「日志」里看到的那份）不打印任何密码，只提示
# 密码写在数据卷的哪个文件；网页与 NeroNet 的运行日志都写进数据卷。
set -u

NODE_BIN=""
for c in "${QQ_NODE:-}" /opt/neronet/NeroNet/node /usr/local/bin/node /usr/bin/node; do
  if [ -n "$c" ] && [ -x "$c" ]; then NODE_BIN="$c"; break; fi
done

DATA_DIR="${QQ_DATA:-/data}"
AUTH_CFG="$DATA_DIR/qq-web-auth.json"
CONSOLE_CFG="$DATA_DIR/bot/config/webui.json"
CONSOLE_PASS="$DATA_DIR/neronet-console-initial-password.txt"

# 首次启动（还没有网页访问密码配置）时生成访问密码并交给网页服务；
# 明文只由网页服务写进数据卷的初始密码文件，这里不在日志里输出密码。
if [ ! -f "$AUTH_CFG" ]; then
  if [ -z "${QQ_WEB_PASSWORD:-}" ]; then
    QQ_WEB_PASSWORD=$(head -c 64 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c1-16)
    export QQ_WEB_PASSWORD
  fi
  echo "网页访问密码已生成，明文见数据卷 $DATA_DIR/webui-initial-password.txt（登录后在「设置」里改密，改密后自动删除）"
fi

# 上游控制台（5099）首次启动时要初始化一个管理密码。
# 这里先生成一个并交给上游，同时把明文留在数据目录，网页设置在「首次登录」时可查看；
# 上游已经把密码写进 config/webui.json 时（非首次）不再生成，也不留文件。
if [ ! -f "$CONSOLE_CFG" ] && [ -z "${NERONET_WEBUI_BOOTSTRAP_PASSWORD:-}" ]; then
  BOOT_PASS=$(head -c 64 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c1-12)
  if [ ${#BOOT_PASS} -ge 8 ]; then
    export NERONET_WEBUI_BOOTSTRAP_PASSWORD="$BOOT_PASS"
    {
      echo 'NeroNet 控制台初始密码（首次登录用，改过密码后本文件自动删除）'
      echo "密码：$BOOT_PASS"
      echo "生成时间：$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    } > "$CONSOLE_PASS" 2>/dev/null && chmod 600 "$CONSOLE_PASS"
  fi
fi

if [ -n "$NODE_BIN" ]; then
  # /data 是持久卷，日志放在卷里方便排查；只写文件，不占容器日志
  LOG="$DATA_DIR/qq-web.log"
  "$NODE_BIN" /opt/neronet-web/server.mjs >> "$LOG" 2>&1 &
else
  echo "[qq-web] 未找到 node，跳过网页服务（QQ 与 NeroNet 不受影响）"
fi

# 上游启动输出同样写文件，容器日志只保留上面那一行密码
exec /usr/local/bin/neronet-entrypoint "$@" >> "$DATA_DIR/qq-console.log" 2>&1
