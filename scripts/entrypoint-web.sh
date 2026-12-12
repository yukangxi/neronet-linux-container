#!/bin/sh
# 启动顺序：先在后台拉起网页服务，再把主进程交给 NeroNet 原有的入口，
# 这样 QQ 与 NeroNet 的启动流程完全不变，网页只是多监听一个端口。
#
# 日志约定：容器日志（`docker logs` / 面板「日志」）收全部运行日志，统一为
# 「ISO8601 时间 内容」，不加任何来源标签：
#   - 本入口脚本与 /opt/neronet-web/server.mjs 的输出
#   - 上游 NeroNet / QQ 的原始输出（原样直通）
#   - 上游写进数据卷的日志文件（登录代理、钩子异常、QQ 输出、控制台、VNC 等）
# 首次启动会把网页访问密码直接写进容器日志，方便第一次登录。
set -u

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

NODE_BIN=""
for c in "${QQ_NODE:-}" /opt/neronet/NeroNet/node /usr/local/bin/node /usr/bin/node; do
  if [ -n "$c" ] && [ -x "$c" ]; then NODE_BIN="$c"; break; fi
done

DATA_DIR="${QQ_DATA:-/data}"
AUTH_CFG="$DATA_DIR/qq-web-auth.json"
CONSOLE_CFG="$DATA_DIR/bot/config/webui.json"
CONSOLE_PASS="$DATA_DIR/neronet-console-initial-password.txt"
WEB_INIT_PASS="$DATA_DIR/webui-initial-password.txt"

ARCH=$(dpkg --print-architecture 2>/dev/null || uname -m)
log "启动 NeroNet 网页登录镜像 ${NERONET_LOCAL_BUILD:-unknown}（$ARCH）"
log "数据目录 $DATA_DIR；网页端口 ${QQ_WEB_PORT:-8080}；控制台端口 5099"

# 首次启动（还没有网页访问密码配置）时生成访问密码：
# 密码同时写进容器日志与数据卷，第一次打开网页登录页就能直接使用。
if [ ! -f "$AUTH_CFG" ]; then
  if [ -z "${QQ_WEB_PASSWORD:-}" ]; then
    QQ_WEB_PASSWORD=$(head -c 64 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c1-16)
    export QQ_WEB_PASSWORD
  fi
  log "首次启动，已生成网页访问密码：$QQ_WEB_PASSWORD"
else
  log "已存在网页访问密码配置，沿用数据目录中的设置"
  if [ -f "$WEB_INIT_PASS" ]; then
    WEB_PASS=$(sed -n 's/^访问密码：//p' "$WEB_INIT_PASS" 2>/dev/null | head -n 1)
    [ -n "$WEB_PASS" ] && log "网页访问密码：$WEB_PASS（登录后可在「设置」里修改）"
  fi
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
    log "已生成控制台初始密码：见数据目录 $(basename "$CONSOLE_PASS") 与网页「设置」"
  fi
fi

if [ -n "$NODE_BIN" ]; then
  # 网页服务的日志直接进容器标准输出，交给 docker logs 统一收集
  "$NODE_BIN" /opt/neronet-web/server.mjs 2>&1 &
  WEB_PID=$!
  log "网页服务已启动（pid $WEB_PID）"
else
  log "未找到 node，跳过网页服务（QQ 与 NeroNet 不受影响）"
fi

log "===== 以下为上游 NeroNet / QQ 的原始输出 ====="

# 有些日志由进程写文件（登录代理、钩子异常、QQ 自身输出、控制台、VNC 等），
# 这里只读转发到标准输出，容器日志一份就能看全。
# tail -F 对还没创建的文件会持续等待，不影响上游写自己的日志。
follow() { ( tail -n 0 -F "$1" 2>/dev/null ) & }
follow "$DATA_DIR/.neronet-login/agent.log"
follow "$DATA_DIR/.neronet-login/boot.log"
follow "$DATA_DIR/.neronet-login/hook-error.log"
follow "$DATA_DIR/bot/qq-output.log"
follow "$DATA_DIR/qq-console.log"
follow "$DATA_DIR/qq-web.log"
follow "$DATA_DIR/xvfb.log"
follow "$DATA_DIR/x11vnc.log"

# supervisor 的 .out/.err 与按日期切分的日志由上游在运行中新建，启动时静态 glob 抓不到，
# 这里每 10 秒扫一遍，只转发新出现的文件，已经不转发的不重复接管。
(
  PATTERNS="$DATA_DIR/bot/supervisor-*.out.log $DATA_DIR/bot/supervisor-*.err.log $DATA_DIR/bot/logs/neronet-*.log"
  WATCHED=""
  BASE=""
  # 启动时已存在的文件（如当天已有的 neronet-<日期>.log）只看新写入的行，
  # 运行中才出现的文件（supervisor 日志、跨天新文件）从头转发，避免丢第一段输出。
  for f in $PATTERNS; do [ -f "$f" ] && BASE="$BASE|$f|"; done
  while :; do
    for f in $PATTERNS; do
      [ -f "$f" ] || continue
      case "$WATCHED" in *"|$f|"*) continue ;; esac
      WATCHED="$WATCHED|$f|"
      case "$BASE" in
        *"|$f|"*) ( tail -n 0 -F "$f" 2>/dev/null ) & ;;
        *) ( tail -n +1 -F "$f" 2>/dev/null ) & ;;
      esac
    done
    sleep 10
  done
) &

log "已接管日志文件转发：$DATA_DIR/.neronet-login/agent.log、boot.log、hook-error.log、bot/qq-output.log、qq-console.log、qq-web.log、xvfb.log、x11vnc.log、bot/logs/neronet-*.log、bot/supervisor-*.out.log|*.err.log"

# 上游入口保持前台运行（PID 1），信号与退出行为跟以前一致，输出原样进容器日志。
exec /usr/local/bin/neronet-entrypoint "$@" 2>&1
