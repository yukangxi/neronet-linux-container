#!/bin/sh
# Download and install the official QQ 3.2.36-55539 Debian package.
# Supports Debian/Ubuntu-style systems with dpkg and apt-get.
set -eu

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
fail() { log "失败：$*"; exit 1; }

QQ_VERSION="${QQ_VERSION:-3.2.36-55539}"
QQ_DEB_DIR="${QQ_DEB_DIR:-${QQ_DEB_CACHE_DIR:-${QQ_DATA:-/data}/qq-cache}/$QQ_VERSION}"
log '开始检测系统架构'
detected=""
if command -v dpkg >/dev/null 2>&1; then detected="$(dpkg --print-architecture 2>/dev/null || true)"; fi
[ -n "$detected" ] || detected="$(uname -m 2>/dev/null || true)"
case "$detected" in
  amd64|x86_64) arch=amd64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) fail "不支持的系统架构：$detected；仅支持 amd64 和 arm64" ;;
esac
log "当前架构：$arch"
[ "$(id -u)" -eq 0 ] || fail '系统安装需要 root 权限，请使用 sudo 运行此脚本'
export DEBIAN_FRONTEND="${DEBIAN_FRONTEND:-noninteractive}"

case "$arch" in
  amd64) url="https://qqdl.gtimg.cn/qqfile/QQNT/9.9.38/beta/005a66c9/linuxqq_3.2.36-55539_amd64.deb"; filename="linuxqq_3.2.36-55539_amd64.deb" ;;
  arm64) url="https://qqdl.gtimg.cn/qqfile/QQNT/9.9.38/beta/005a66c9/linuxqq_3.2.36-55539_arm64.deb"; filename="linuxqq_3.2.36-55539_arm64.deb" ;;
  *) fail "无法为架构 $arch 选择 QQ 下载地址" ;;
esac

command -v dpkg-deb >/dev/null 2>&1 || fail '系统缺少 dpkg-deb，请安装 dpkg'
mkdir -p "$QQ_DEB_DIR"
deb="$QQ_DEB_DIR/$filename"
tmp="$deb.part.$$"
cleanup() { rm -f "$tmp"; }
trap cleanup EXIT HUP INT TERM

if [ -s "$deb" ]; then
  log "发现已有安装包缓存：$deb"
else
  log "开始下载：$url"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 --connect-timeout 20 --progress-bar -o "$tmp" "$url" || fail 'QQ 安装包下载失败，请检查网络或官方链接'
  elif command -v wget >/dev/null 2>&1; then
    wget --progress=dot:giga --tries=3 --timeout=20 -O "$tmp" "$url" || fail 'QQ 安装包下载失败，请检查网络或官方链接'
  else
    fail '系统缺少 curl 或 wget，无法下载 QQ 安装包'
  fi
  [ -s "$tmp" ] || fail '下载完成但安装包为空'
  mv -f "$tmp" "$deb"
  log "下载完成：$deb"
fi

log '开始校验安装包元数据'
pkg="$(dpkg-deb -f "$deb" Package 2>/dev/null || true)"
version="$(dpkg-deb -f "$deb" Version 2>/dev/null || true)"
deb_arch="$(dpkg-deb -f "$deb" Architecture 2>/dev/null || true)"
[ "$pkg" = linuxqq ] || fail "安装包名称不匹配：$pkg"
[ "$version" = "$QQ_VERSION" ] || fail "安装包版本不匹配：期望 $QQ_VERSION，实际 $version"
[ "$deb_arch" = "$arch" ] || fail "安装包架构不匹配：期望 $arch，实际 $deb_arch"
log "校验通过：linuxqq $version ($deb_arch)"

command -v dpkg >/dev/null 2>&1 || fail '系统缺少 dpkg'
log "开始安装：$deb"
if dpkg -i "$deb"; then
  log 'dpkg 安装完成'
else
  log 'dpkg 安装发现依赖问题，开始使用 apt 修复依赖'
  command -v apt-get >/dev/null 2>&1 || fail 'dpkg 安装失败且系统没有 apt-get，无法修复依赖'
  if ! apt-get -f install -y; then
    log '本机 apt 软件索引可能过期，开始更新软件索引'
    apt-get update || fail 'apt 软件索引更新失败，无法修复依赖'
    apt-get -f install -y || fail 'apt 修复依赖失败，安装已中止'
  fi
  dpkg -i "$deb" || fail '依赖修复后仍无法安装 QQ'
  log 'apt 修复依赖并重新安装完成'
fi

log "安装完成：QQ $version ($arch)"
log "安装包路径：$deb；安装目标由 Debian 包元数据指定"
