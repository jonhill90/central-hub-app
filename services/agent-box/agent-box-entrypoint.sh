#!/bin/bash
# The agent box's entrypoint (spec 0058), installed as /usr/local/bin/agent-box-entrypoint.
#
#   agent-box-entrypoint                 keep the box alive until SIGTERM (or SIGINT), then exit 0; with a box token
#                                        mounted, also send a heartbeat to loop-engine every HUB_BOX_HEARTBEAT_SECONDS
#   agent-box-entrypoint --self-check [--expect-read-only]
#                                        print the tool inventory, the user and what is writable; exit 1 when a tool is
#                                        missing, the user is root, /workspace or /tmp cannot be written, or (with
#                                        --expect-read-only) the root filesystem can
#   agent-box-entrypoint --shell         an interactive login shell (the terminal's, spec 0058); its transcript goes to
#                                        $HUB_WATCH_DIR/tty.log when that folder is writable, for the watch sidecar
#
# The box token (HUB_BOX_TOKEN_FILE, a read-only projected file) is never baked into pod manifests, never printed or
# logged, and never passed on a command-line argument. For heartbeats it reaches curl on stdin; when HTTP_PROXY /
# HTTPS_PROXY is set without userinfo, configure_proxy_auth rewrites the in-process proxy env vars to include
# http://box:<url_encoded_token>@<host:port> so standard HTTP/HTTPS clients authenticate to BoxEgressProxyServer.
set -u

TOKEN_FILE="${HUB_BOX_TOKEN_FILE:-/var/run/secrets/central-hub/box-token}"
WATCH_DIR="${HUB_WATCH_DIR:-/var/run/hub-watch}"
TOOLS="bash git curl jq rg python3 ssh"

tool_version() {
  case "$1" in
    bash) bash --version | head -n 1 ;;
    git) git --version ;;
    curl) curl --version | head -n 1 | cut -d' ' -f1-2 ;;
    jq) jq --version ;;
    rg) rg --version | head -n 1 ;;
    python3) python3 --version 2>&1 ;;
    ssh) ssh -V 2>&1 ;;
  esac
}

writable() {
  local probe="$1/.agent-box-probe.$$"
  if (: > "$probe") 2>/dev/null; then rm -f "$probe"; return 0; fi
  return 1
}

token_state() {
  if [ -r "$TOKEN_FILE" ]; then echo "present (read-only file, contents never shown)"
  elif [ -e "$TOKEN_FILE" ]; then echo "present but unreadable"
  else echo "absent"; fi
}

playwright_state() {
  local browsers_dir="${PLAYWRIGHT_BROWSERS_PATH:-/opt/ms-playwright}" bin=""
  for bin in chromium chromium-browser google-chrome; do
    if command -v "$bin" >/dev/null 2>&1; then
      echo "ready ($(command -v "$bin"))"
      return 0
    fi
  done
  if [ -d "$browsers_dir" ] && find "$browsers_dir" -maxdepth 3 \( -name 'chrome' -o -name 'headless_shell' -o -name 'chrome-headless-shell' \) -type f 2>/dev/null | grep -q .; then
    echo "ready ($browsers_dir)"
    return 0
  fi
  echo "absent"
  return 0
}

self_check() {
  local expect_ro=0 failed=0 tool path
  [ "${1:-}" = "--expect-read-only" ] && expect_ro=1
  echo "agent-box self-check"
  echo "user: uid=$(id -u) gid=$(id -g) ($(id -un 2>/dev/null || echo unnamed))"
  if [ "$(id -u)" = "0" ]; then echo "FAIL: running as root"; failed=1; fi
  for tool in $TOOLS; do
    path="$(command -v "$tool" 2>/dev/null || true)"
    if [ -z "$path" ]; then echo "FAIL: $tool missing"; failed=1; continue; fi
    echo "tool: $tool $path: $(tool_version "$tool")"
  done
  for path in /workspace /tmp; do
    if writable "$path"; then echo "writable: $path"; else echo "FAIL: $path is not writable"; failed=1; fi
  done
  # The root mount's own options, not a write probe: UID 1000 cannot write /usr even on a writable root.
  case ",$(awk '$2 == "/" { o = $4 } END { print o }' /proc/mounts)," in
    *,ro,*) echo "rootfs: read-only" ;;
    *) echo "rootfs: writable"
       if [ "$expect_ro" = 1 ]; then echo "FAIL: the root filesystem is writable"; failed=1; fi ;;
  esac
  echo "box token: $(token_state)"
  echo "playwright: $(playwright_state)"
  if [ -d "$WATCH_DIR" ] && writable "$WATCH_DIR"; then echo "watch transcript: $WATCH_DIR (writable)"
  else echo "watch transcript: off"; fi
  if [ "$failed" = 0 ]; then echo "self-check: ok"; else echo "self-check: failed"; fi
  return "$failed"
}

heartbeat() {
  # One POST /workbench/boxes/<id>/heartbeat with the box token; the token reaches curl on stdin only.
  local token code
  [ -r "$TOKEN_FILE" ] && [ -n "${HUB_LOOP_ENGINE_URL:-}" ] && [ -n "${HUB_BOX_ID:-}" ] || return 0
  token="$(head -c 4096 "$TOKEN_FILE")"
  code="$(printf 'header = "Authorization: Bearer %s"\n' "$token" | curl --noproxy '*' --config - -sS -o /dev/null -w '%{http_code}' \
    -m 5 -X POST -H 'Content-Type: application/json' --data '{}' \
    "$HUB_LOOP_ENGINE_URL/workbench/boxes/$HUB_BOX_ID/heartbeat" 2>/dev/null || true)"
  token=""
  [ "$code" = "200" ] || echo "agent-box: heartbeat answered ${code:-no answer}"
}

_rewrite_proxy_url() {
  local raw="$1"
  [ -n "$raw" ] || return 1
  case "$raw" in
    http://*|https://*)
      local rest="${raw#*://}"
      local authority="${rest%%/*}"
      case "$authority" in
        *@*) return 1 ;;
      esac
      ;;
    *) return 1 ;;
  esac
  command -v python3 >/dev/null 2>&1 || return 1
  TOKEN_FILE="$TOKEN_FILE" _RAW_PROXY="$raw" python3 - <<'PY' 2>/dev/null
import os
import urllib.parse

token_path = os.environ["TOKEN_FILE"]
raw = os.environ["_RAW_PROXY"]
with open(token_path, "r", encoding="utf-8") as fh:
    token = fh.read(4096).strip()
if not token:
    raise SystemExit(1)
parts = urllib.parse.urlsplit(raw)
if parts.username is not None or parts.password is not None or not parts.hostname:
    raise SystemExit(1)
encoded = urllib.parse.quote(token, safe="")
host = parts.hostname
if ":" in host and not host.startswith("["):
    host = f"[{host}]"
netloc = f"box:{encoded}@{host}" + (f":{parts.port}" if parts.port is not None else "")
print(urllib.parse.urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment)))
PY
}

configure_proxy_auth() {
  # Inject mounted chbx1 token into in-process proxy URLs without userinfo; never echo or log the token.
  [ -r "$TOKEN_FILE" ] || return 0
  local var cur rewritten
  for var in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy; do
    cur="${!var:-}"
    [ -n "$cur" ] || continue
    if rewritten="$(_rewrite_proxy_url "$cur")"; then
      export "$var=$rewritten"
    fi
  done
  if [ -n "${HTTP_PROXY:-}" ] && [ -z "${http_proxy:-}" ]; then export http_proxy="$HTTP_PROXY"; fi
  if [ -n "${http_proxy:-}" ] && [ -z "${HTTP_PROXY:-}" ]; then export HTTP_PROXY="$http_proxy"; fi
  if [ -n "${HTTPS_PROXY:-}" ] && [ -z "${https_proxy:-}" ]; then export https_proxy="$HTTPS_PROXY"; fi
  if [ -n "${https_proxy:-}" ] && [ -z "${HTTPS_PROXY:-}" ]; then export HTTPS_PROXY="$https_proxy"; fi
  rewritten=""
  cur=""
}

keep_alive() {
  configure_proxy_auth
  local every="${HUB_BOX_HEARTBEAT_SECONDS:-60}" child=""
  case "$every" in ''|*[!0-9]*) every=60 ;; esac
  trap 'echo "agent-box: stopping"; [ -n "$child" ] && kill "$child" 2>/dev/null; exit 0' TERM INT
  echo "agent-box: ready (uid $(id -u)); box token $(token_state); tools: $TOOLS"
  while :; do
    if [ "$every" -gt 0 ]; then heartbeat; sleep "$every" & else sleep 3600 & fi
    child=$!
    wait "$child"
    child=""
  done
}

shell() {
  configure_proxy_auth
  cd /workspace 2>/dev/null || cd /tmp
  if [ -d "$WATCH_DIR" ] && writable "$WATCH_DIR" && command -v script >/dev/null 2>&1; then
    exec script -q -f -e -c "bash -l" "$WATCH_DIR/tty.log"
  fi
  exec bash -l
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  case "${1:-}" in
    "") keep_alive ;;
    --self-check) shift; self_check "$@" ;;
    --shell) shell ;;
    --exec) shift; configure_proxy_auth; exec "$@" ;;
    *) echo "usage: agent-box-entrypoint [--self-check [--expect-read-only] | --shell | --exec <cmd...>]" >&2; exit 2 ;;
  esac
fi
