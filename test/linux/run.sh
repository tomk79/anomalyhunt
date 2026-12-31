#!/bin/bash
# Docker の中の Linux で、テストを動かします。使い方: test/linux/run.sh x11|sway|weston|mutter|wayland-only [コマンド…]
# 手元のフォルダは読むだけにし、中へ写したものを使います。手元の node_modules は macOS 用なので使いません
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"; kind="$1"; shift
docker image inspect anomalyhunt-linux-test > /dev/null 2>&1 || docker build -q -f "$root/test/linux/Dockerfile" -t anomalyhunt-linux-test "$root"
exec docker run --rm --init --cap-add SYS_ADMIN --security-opt seccomp=unconfined --security-opt apparmor=unconfined --shm-size 1g --memory 3g -e AH_DEBUG \
  -v "$root:/src:ro" anomalyhunt-linux-test bash -c '
    tar -C /src --exclude=./node_modules --exclude=./.git --exclude=./test/.tmp --exclude=.anomalyhunt -cf - . | tar -C /work -xf -
    ln -s /modules/node_modules /work/node_modules; git init -q; git remote add origin https://github.com/tomk79/anomalyhunt.git; kind="$1"; shift; exec test/linux/desktop.sh "$kind" "$@"' _ "$kind" "$@"
