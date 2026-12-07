#!/bin/bash
# The watch sidecar's entrypoint (spec 0058), installed as /usr/local/bin/agent-box-watch.
#
#   agent-box-watch               ttyd on HUB_WATCH_BIND:HUB_WATCH_PORT (127.0.0.1:7681), read-only, following the box
#                                 terminal's transcript; refuses any bind address other than loopback
#   agent-box-watch --self-check  print ttyd's version and the bind it would use; exit 1 when it is not loopback
set -u

BIND="${HUB_WATCH_BIND:-127.0.0.1}"
PORT="${HUB_WATCH_PORT:-7681}"
WATCH_DIR="${HUB_WATCH_DIR:-/var/run/hub-watch}"

loopback() {
  case "$1" in 127.0.0.1|::1) return 0 ;; *) return 1 ;; esac
}

case "$PORT" in ''|*[!0-9]*) echo "agent-box-watch: HUB_WATCH_PORT is a port number" >&2; exit 2 ;; esac
if ! loopback "$BIND"; then
  echo "agent-box-watch: refusing to bind $BIND; the watch sidecar binds loopback only (127.0.0.1)" >&2
  exit 2
fi

if [ "${1:-}" = "--self-check" ]; then
  echo "agent-box-watch self-check"
  echo "user: uid=$(id -u) gid=$(id -g)"
  echo "ttyd: $(ttyd --version 2>&1 | head -n 1)"
  echo "bind: $BIND:$PORT (loopback only)"
  [ "$(id -u)" != "0" ] || { echo "FAIL: running as root"; exit 1; }
  echo "self-check: ok"
  exit 0
fi

# ttyd 1.7 is read-only unless given --writable; an older one is made read-only with --readonly.
readonly_flag=()
ttyd --help 2>&1 | grep -q -- '--writable' || readonly_flag=(--readonly)
log="$WATCH_DIR/tty.log"
exec ttyd --interface "$BIND" --port "$PORT" "${readonly_flag[@]}" --max-clients 4 \
  --client-option disableLeaveAlert=true \
  bash -c 'f="$1"; while [ ! -e "$f" ]; do printf "waiting for the box terminal (%s)\r\n" "$f"; sleep 2; done; exec tail -n 200 -F "$f"' \
  watch "$log"
