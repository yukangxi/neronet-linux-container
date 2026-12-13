#!/usr/bin/env bash
# Build from verified official releases; the host needs no old NeroNet/QQ image.
# Required Notice: Copyright 2026 NeroNet 项目组
set -euo pipefail

VERSION="${VERSION:-2.3.0}"
BASE_IMAGE="${BASE_IMAGE:-ubuntu:24.04}"
FFMPEG_VARIANT="${FFMPEG_VARIANT:-lgpl}"
BUILD_TARGET="${BUILD_TARGET:-final}"
PLATFORM="${PLATFORM:-$(docker version --format '{{.Server.Os}}/{{.Server.Arch}}')}"
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

case "$PLATFORM" in
  linux/amd64) tag_arch=amd64 ;;
  linux/arm64) tag_arch=arm64 ;;
  *) echo "仅支持 linux/amd64 或 linux/arm64，当前为：$PLATFORM" >&2; exit 1 ;;
esac
case "$FFMPEG_VARIANT" in
  lgpl|distribution) ;;
  *) echo 'FFMPEG_VARIANT 必须为 lgpl 或 distribution' >&2; exit 1 ;;
esac
case "$BUILD_TARGET" in
  runtime-base|final) ;;
  *) echo 'BUILD_TARGET 必须为 runtime-base 或 final' >&2; exit 1 ;;
esac

# 基本标签始终对应真实架构；中间 target/额外媒体变体不覆盖基本版本。
image_suffix=""
if [[ "$BUILD_TARGET" != final ]]; then image_suffix+="-$BUILD_TARGET"; fi
if [[ "$FFMPEG_VARIANT" != lgpl ]]; then image_suffix+="-$FFMPEG_VARIANT"; fi
IMAGE="${IMAGE:-neronet:${VERSION}-linux-${tag_arch}${image_suffix}}"

args=(--platform "$PLATFORM" --target "$BUILD_TARGET" --provenance=false
  --build-arg "BASE_IMAGE=$BASE_IMAGE"
  --build-arg "NERONET_VERSION=$VERSION"
  --build-arg "FFMPEG_VARIANT=$FFMPEG_VARIANT")
# Overrides still require SHA-256 verification in the Dockerfile.
for setting in NERONET_ARCHIVE_URL NERONET_ARCHIVE_SHA256 NERONET_DOCKER_SHA256 FFMPEG_ARCHIVE_URL FFMPEG_ARCHIVE_SHA256; do
  if [[ -n "${!setting:-}" ]]; then args+=(--build-arg "$setting=${!setting}"); fi
done

echo "官方发行版本：$VERSION ($PLATFORM)；媒体运行时：$FFMPEG_VARIANT"
echo "构建目标：$BUILD_TARGET；镜像：$IMAGE；基础：$BASE_IMAGE"
docker build "${args[@]}" -t "$IMAGE" .

echo '构建完成：'
docker image inspect "$IMAGE" --format 'Size: {{.Size}} bytes; OS/Arch: {{.Os}}/{{.Architecture}}'
ports=$(docker image inspect "$IMAGE" --format '{{json .Config.ExposedPorts}}')
if [[ "$ports" == *'"5900/tcp"'* || "$ports" == *'"6080/tcp"'* ]]; then
  echo 'VNC ports must not be exposed' >&2; exit 1
fi
# Inspect actual final files without starting QQ or using any deployment volume.
docker run --rm --platform "$PLATFORM" --read-only --network none --entrypoint /opt/neronet/NeroNet/node "$IMAGE" -e '
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  for (const name of ["x11vnc", "libvncclient1", "libvncserver1"]) {
    const status = spawnSync("dpkg-query", ["-W", "-f=${db:Status-Status}", name], { encoding: "utf8" });
    if (status.error) throw status.error;
    if (status.stdout.trim() === "installed") throw new Error(`VNC package remains: ${name}`);
  }
  const entry = fs.readFileSync("/usr/local/bin/neronet-entrypoint", "utf8");
  if (/vnc|5900|6080/i.test(entry)) throw new Error("VNC remains in upstream entrypoint");
  const info = JSON.parse(fs.readFileSync("/opt/neronet/NeroNet/build-info.json", "utf8"));
  if (fs.existsSync("/opt/QQ/qq")) throw new Error("QQ client must be installed at runtime");
  if (!fs.existsSync("/opt/neronet/native-dist/native-manifest.json")) throw new Error("Missing packaged native manifest");
  if (info.version !== process.env.NERONET_VERSION) throw new Error("Version metadata mismatch");
  const actualArch = process.arch === "x64" ? "amd64" : process.arch;
  if (info.arch !== actualArch) throw new Error("Architecture metadata mismatch");
  console.log(JSON.stringify(info));
'
if [[ "$BUILD_TARGET" == final ]]; then
  docker run --rm --platform "$PLATFORM" --read-only --network none --user 1000:1000 --entrypoint /opt/neronet/NeroNet/node "$IMAGE" -e '
    const fs = require("node:fs");
    for (const file of ["server.mjs", "index.html", "app.js", "login.js", "styles.css", "access-page.mjs", "face-media.mjs", "local-media.mjs", "logo.svg"]) {
      fs.accessSync("/opt/neronet-web/" + file, fs.constants.R_OK);
    }
    console.log("Web assets readable as uid " + process.getuid());
  '
  # Run the actual migration and upstream integrity check against an isolated tmpfs.
  docker run --rm --platform "$PLATFORM" --read-only --network none --tmpfs /opt/neronet/NeroNet/native:rw,exec,mode=0755 --entrypoint /opt/neronet/NeroNet/node "$IMAGE" -e '
    const { execFileSync } = require("node:child_process");
    const root = "/opt/neronet/NeroNet";
    const { synchronizeNative } = require("/opt/neronet-tools/neronet-entrypoint.mjs");
    synchronizeNative({ sourceDir: "/opt/neronet/native-dist", targetDir: root + "/native", version: process.env.NERONET_VERSION });
    const output = execFileSync(root + "/node", [root + "/app/index.mjs", "check", root], { uid: 1000, gid: 1000, encoding: "utf8" });
    const result = JSON.parse(output);
    if (!result.passed || !result.nativeBuildMatched) throw new Error("Migrated native integrity check failed");
    console.log("Migrated native passes upstream integrity check as uid 1000");
  '
fi
