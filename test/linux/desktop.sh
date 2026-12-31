#!/bin/bash
# テスト用の画面を立ち上げてから、後ろに書いたコマンドを動かします。使い方: desktop.sh x11|sway|weston|mutter|wayland-only コマンド…
# sway・weston・mutter は Wayland（XWayland あり）、wayland-only は XWayland のない Wayland です
set -euo pipefail
kind="$1"; shift
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/runtime-$(id -u)}"; mkdir -p "$XDG_RUNTIME_DIR"; chmod 700 "$XDG_RUNTIME_DIR"
if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]; then exec dbus-run-session -- "$0" "$kind" "$@"; fi
log="/tmp/desktop-$kind.log"
wait_for() { for _ in $(seq 100); do if eval "$1"; then return; fi; sleep 0.1; done; echo "画面が立ち上がりません: $1" >&2; cat "$log" >&2; exit 1; }
unset DISPLAY WAYLAND_DISPLAY; mkdir -p -m 1777 /tmp/.X11-unix
case "$kind" in
  x11) export DISPLAY=:77 XDG_SESSION_TYPE=x11; Xvfb :77 -screen 0 1920x1200x24 +extension Composite > "$log" 2>&1 & wait_for 'xdpyinfo >/dev/null 2>&1'; openbox >> "$log" 2>&1 & ;;
  sway|wayland-only) export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=sway WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1
    conf=/tmp/sway.conf; { echo 'output HEADLESS-1 resolution 1920x1200 position 0,0'; [ "$kind" = sway ] && echo 'xwayland force' || echo 'xwayland disable'; printf 'bar guard {\n mode invisible\n position top\n status_command while :; do echo 88888888888888888888 iiiiiiiiiiii ひみつの知らせ; sleep 1; done\n}\n'; echo "exec 'env > /tmp/sway.env'"; } > "$conf"; rm -f /tmp/sway.env
    sway -c "$conf" > "$log" 2>&1 & wait_for '[ -s /tmp/sway.env ]'; while IFS= read -r l; do case "$l" in WAYLAND_DISPLAY=*|DISPLAY=*|SWAYSOCK=*) export "${l?}";; esac; done < /tmp/sway.env ;;
  weston) export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=weston WAYLAND_DISPLAY=wayland-9; weston --backend=headless --renderer=pixman --xwayland --width=1600 --height=1000 --socket=wayland-9 --idle-time=0 > "$log" 2>&1 &
    wait_for 'grep -q "xserver listening on display" "$log"'; export DISPLAY; DISPLAY=$(sed -n 's/.*xserver listening on display \(:[0-9]*\).*/\1/p' "$log") ;;
  mutter) export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME WAYLAND_DISPLAY=wayland-8; mutter --headless --wayland --virtual-monitor 1920x1200 --wayland-display wayland-8 > "$log" 2>&1 &
    wait_for 'ls /tmp/.X11-unix/X* >/dev/null 2>&1 && [ -S "$XDG_RUNTIME_DIR/wayland-8" ]'; export DISPLAY; DISPLAY=:$(ls -t /tmp/.X11-unix | head -1 | tr -d X); export XAUTHORITY; XAUTHORITY=$(ls -t "$XDG_RUNTIME_DIR"/.mutter-Xwaylandauth.* 2>/dev/null | head -1) ;;
esac
# D-Bus から起こされるプログラム（ポータルなど）にも、画面の場所を伝える
dbus-update-activation-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY XDG_CURRENT_DESKTOP XDG_SESSION_TYPE XDG_RUNTIME_DIR 2> /dev/null || true
code=0; "$@" || code=$?
kill $(jobs -p) 2>/dev/null || true
exit $code
