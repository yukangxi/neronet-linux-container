#!/bin/sh
# Starts the web UI, installs a verified QQ package if required, consolidates file logs,
# then execs NeroNet's original supervisor as PID 1.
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

if [ ! -x "$NODE_BIN" ]; then
  log "ERROR 未找到 Node.js 运行时，上游无法启动"
  exit 127
fi

# 旧镜像的 native 卷可能由 root 拥有且含旧版组件。先校验发行清单并覆盖发行文件，
# 不删除 native 缓存或用户文件；挂载目录本身不能用 rename 替换。
# root 只负责这段初始化，然后 setpriv 彻底降权，QQ/Web/上游都以普通用户运行。
if ! "$NODE_BIN" /opt/neronet-tools/neronet-entrypoint.mjs; then
  log "ERROR 原生组件未能更新到镜像版本，上游启动已阻止"
  exit 78
fi
if [ "$(id -u)" = 0 ]; then
  RUNTIME_UID=${NERONET_UID:-1000}
  RUNTIME_GID=${NERONET_GID:-1000}
  if ! "$NODE_BIN" -e '
    for (const value of process.argv.slice(1)) {
      const number = Number(value);
      if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(number) || number > 4294967294) process.exit(1);
    }
  ' "$RUNTIME_UID" "$RUNTIME_GID"; then
    log "ERROR NERONET_UID/GID 必须为非零数字且在 Linux ID 范围内"
    exit 78
  fi
  if ! mkdir -p "$DATA_DIR" "${QQ_INSTALL_DIR:-/opt/QQ}" "${HOME:-/data/home}" ||
     ! chown "$RUNTIME_UID:$RUNTIME_GID" "$DATA_DIR" "${QQ_INSTALL_DIR:-/opt/QQ}" "${HOME:-/data/home}" /opt/neronet/NeroNet/native; then
    log "ERROR 挂载点不能为运行用户准备，启动已阻止"
    exit 78
  fi
  # 只修正挂载点属主，保留现有文件的权限与所有者。旧数据须由原运行用户访问。
  log "挂载点与原生组件已准备；切换到 uid $RUNTIME_UID / gid $RUNTIME_GID"
  exec setpriv --reuid="$RUNTIME_UID" --regid="$RUNTIME_GID" --clear-groups --inh-caps=-all --bounding-set=-all /usr/local/bin/neronet-web-entry "$@"
fi

# 首次启动（还没有网页访问密码配置）时生成访问密码。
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

# NeroNet 控制台（5099）的初始管理密码。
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

# QQ 首次启动、版本变化或损坏时，由可信 SHA-256 清单验证后安装到卷。
# 故障时非零退出，不能让上游以缺失/错误 QQ 静默启动。
# 网页和日志服务先启动，QQ 缺失或腾讯下载不可用时仍可登录网页并上传官方安装包。
TOOLS_DIR=${QQ_BOOTSTRAP_TOOLS:-/opt/neronet-tools}
export QQ_BOOTSTRAP_TOOLS="$TOOLS_DIR"
if [ ! -f "$TOOLS_DIR/qq-bootstrap.mjs" ]; then
  log "ERROR 缺少 QQ 启动安装器"
  exit 78
fi
MANIFEST_PATH=${QQ_BOOTSTRAP_MANIFEST:-$TOOLS_DIR/qq-versions.json}
export QQ_BOOTSTRAP_MANIFEST="$MANIFEST_PATH"
INSTALL_PATH=${QQ_INSTALL_DIR:-/opt/QQ}
export QQ_INSTALL_DIR="$INSTALL_PATH"
rm -f "$DATA_DIR/qq-web-install.ready" 2>/dev/null || true
"$NODE_BIN" /opt/neronet-web/server.mjs 2>&1 &
WEB_PID=$!
log "网页服务已启动（pid $WEB_PID）"

# 单个 Node 进程合并固定与轮转日志流，保留原始内容、不插入文件头。
rm -f /tmp/neronet-log-forwarder.ready 2>/dev/null || true
"$NODE_BIN" /usr/local/bin/neronet-log-forwarder &
LOG_PID=$!
READY=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  if [ -f /tmp/neronet-log-forwarder.ready ]; then READY=1; break; fi
  sleep 0.1
done
if [ "$READY" -ne 1 ]; then
  log "ERROR 日志转发器启动失败（pid $LOG_PID）"
  exit 70
fi

# 优先自动安装；无可用网络或官方源拒绝下载时保留网页，等待用户上传。
START_MS=$("$NODE_BIN" -p 'Date.now()')
qq_target_ready() {
  "$NODE_BIN" -e '
    const path=require("node:path"),{pathToFileURL}=require("node:url"),[toolsDir,manifestPath,installDir]=process.argv.slice(1);
    (async()=>{
      const {loadManifest,inspectInstalled}=await import(pathToFileURL(path.join(toolsDir,"qq-bootstrap.mjs")).href);
      const manifest=await loadManifest(manifestPath);
      const arch=process.arch==="x64"?"amd64":process.arch==="arm64"?"arm64":process.arch;
      const entry=manifest.arch[arch],fingerprint=entry.sha256||require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(manifestPath)).digest("hex");
      const installed=await inspectInstalled(installDir,{version:manifest.version,arch,requireHook:true,manifestSha256:fingerprint});
      if(!installed.valid||!installed.markerValid)process.exitCode=1;
    })().catch(()=>{process.exitCode=1;});
  ' "$TOOLS_DIR" "$MANIFEST_PATH" "$INSTALL_PATH"
}
"$NODE_BIN" "$TOOLS_DIR/qq-bootstrap.mjs" --if-needed || log "QQ 自动安装未完成；请在网页登录后上传清单指定的官方安装包"
while ! qq_target_ready; do
  log "QQ 目标发行版尚未就绪；等待网页登录上传官方包"
  while [ ! -f "$DATA_DIR/qq-web-install.ready" ]; do
    if ! kill -0 "$WEB_PID" 2>/dev/null; then
      log "ERROR 网页服务已退出，无法接收 QQ 安装包"
      exit 70
    fi
    sleep 1
  done
  if "$NODE_BIN" "$TOOLS_DIR/qq-bootstrap.mjs" --if-needed && qq_target_ready; then break; fi
  log "QQ 安装完成信号未通过目标版本校验；请检查网页错误并重试上传"
  rm -f "$DATA_DIR/qq-web-install.ready" 2>/dev/null || true
done
if ! kill -0 "$WEB_PID" 2>/dev/null; then
  log "ERROR 网页服务已退出"
  exit 70
fi
END_MS=$("$NODE_BIN" -p 'Date.now()')
"$NODE_BIN" -e '
  const fs=require("node:fs"), [file,start,end]=process.argv.slice(1);
  try { fs.mkdirSync(require("node:path").dirname(file), {recursive:true});
    fs.appendFileSync(file, JSON.stringify({event:"bootstrap-complete",at:new Date(Number(end)).toISOString(),durationMs:Number(end)-Number(start)})+"\n", {mode:0o600});
  } catch (e) { process.stderr.write(`metrics write failed: ${e.message}\n`); }
' "$DATA_DIR/metrics.jsonl" "$START_MS" "$END_MS"

# 日志转发器在 QQ 启动前已接管固定与轮转日志流。

log "===== 以下为上游 NeroNet / QQ 的原始输出 ====="
log "日志文件转发已接管（pid $LOG_PID），不带来源标签"

# 上游入口保持前台运行（PID 1），信号与退出行为保持一致。
exec /usr/local/bin/neronet-entrypoint "$@" 2>&1
