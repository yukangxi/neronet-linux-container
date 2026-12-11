#!/usr/bin/env bash
# 构建 NeroNet 2.2.2（上游 2.2.2 + 网页登录 / 聊天）
# 前置：已按上游 NeroNet-2.2.2-docker.zip 构建出基础镜像（含 QQ，许可不允许再分发）
set -euo pipefail

BASE_IMAGE="${BASE_IMAGE:-neronet:2.2.2-base}"
IMAGE="${IMAGE:-neronet:2.2.2}"
cd "$(dirname "$0")/.."

echo "[1/2] 检查基础镜像 $BASE_IMAGE"
if ! docker image inspect "$BASE_IMAGE" >/dev/null 2>&1; then
  echo "找不到基础镜像 $BASE_IMAGE。"
  echo "请先从 https://github.com/RinkaSK/NeroNet/releases 取对应版本的 NeroNet-<版本>-docker.zip 构建，"
  echo "再执行：BASE_IMAGE=<你的基础镜像标签> $0"
  exit 1
fi

echo "[2/2] 构建 $IMAGE"
docker build --build-arg BASE_IMAGE="$BASE_IMAGE" --build-arg NERONET_VERSION="${IMAGE##*:}" -t "$IMAGE" .
