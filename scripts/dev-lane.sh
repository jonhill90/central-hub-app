#!/usr/bin/env bash
set -euo pipefail

# scripts/dev-lane.sh — Manage isolated Next.js HMR preview lanes on loopback.
# Lanes map deterministically to localhost ports:
#   1 -> 127.0.0.1:3001
#   2 -> 127.0.0.1:3002
#   3 -> 127.0.0.1:3003

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_WORKTREE="$(cd "${SCRIPT_DIR}/.." && pwd)"
LOOP_ENGINE_URL="${LOOP_ENGINE_URL:-http://127.0.0.1:8090}"
LOOP_ENGINE_API_URL="${LOOP_ENGINE_API_URL:-${LOOP_ENGINE_URL}}"
BIND_HOST="127.0.0.1"

usage() {
  cat <<'EOF'
Usage:
  scripts/dev-lane.sh up|down|status|verify  (SPEC-0124 Clock-1 on 127.0.0.1:3000)
  scripts/dev-lane.sh worktree|worktree-rm <name>
  scripts/dev-lane.sh up <lane:1|2|3> [worktree_dir]
  scripts/dev-lane.sh down <lane:1|2|3|all>
  scripts/dev-lane.sh status
  scripts/dev-lane.sh --help

Lanes:
  1  http://127.0.0.1:3001
  2  http://127.0.0.1:3002
  3  http://127.0.0.1:3003

Environment (loopback-only):
  HUB_AUTH=off
  HUB_AUTH_MODE=loopback-none
  LOOP_ENGINE_URL=http://127.0.0.1:8090 (override allowed)
  LOOP_ENGINE_API_URL=<defaults to LOOP_ENGINE_URL>
  NODE_MODULES_SEED_DIR=<optional path to existing services/web/node_modules>
  PORT=<lane-port>
  NEXT_DIST_DIR=.next-lane-<lane>

Notes:
  - Strictly binds to 127.0.0.1 (refuses non-loopback bindings).
  - Stores PID and log at /tmp/hub-dev-lane-<lane>.{pid,log}.
EOF
}

lane_port() {
  case "$1" in
    1) echo "3001" ;;
    2) echo "3002" ;;
    3) echo "3003" ;;
    *)
      echo "ERROR: invalid lane '$1' (expected 1, 2, or 3)" >&2
      return 1
      ;;
  esac
}

pid_file() {
  echo "/tmp/hub-dev-lane-$1.pid"
}

log_file() {
  echo "/tmp/hub-dev-lane-$1.log"
}

assert_loopback() {
  local host="${1:-127.0.0.1}"
  case "${host}" in
    127.0.0.1|localhost|"::1") return 0 ;;
    *)
      echo "ERROR: refusing non-loopback bind host '${host}' (only 127.0.0.1 allowed)" >&2
      return 1
      ;;
  esac
}

is_running() {
  local pf="$1"
  if [[ ! -f "${pf}" ]]; then
    return 1
  fi
  local pid
  pid="$(cat "${pf}" 2>/dev/null || true)"
  if [[ -z "${pid}" ]] || ! [[ "${pid}" =~ ^[0-9]+$ ]]; then
    return 1
  fi
  kill -0 "${pid}" 2>/dev/null
}

cmd_up() {
  if [[ $# -lt 1 ]]; then
    echo "ERROR: missing lane number (expected 1, 2, or 3)" >&2
    usage >&2
    exit 1
  fi
  local lane="$1"
  local worktree="${2:-${DEFAULT_WORKTREE}}"
  local port
  port="$(lane_port "${lane}")"

  assert_loopback "${HOSTNAME_OVERRIDE:-${BIND_HOST}}"
  assert_loopback "${HOST:-${BIND_HOST}}"

  local web_dir="${worktree}/services/web"
  if [[ ! -d "${web_dir}" ]]; then
    echo "ERROR: web directory not found: ${web_dir}" >&2
    exit 1
  fi

  local pf lf
  pf="$(pid_file "${lane}")"
  lf="$(log_file "${lane}")"

  if is_running "${pf}"; then
    echo "lane ${lane} already running on http://${BIND_HOST}:${port} (pid $(cat "${pf}"), log ${lf})"
    return 0
  fi

  if [[ ! -d "${web_dir}/node_modules" ]]; then
    local seed_dir="${NODE_MODULES_SEED_DIR:-${DEFAULT_WORKTREE}/services/web/node_modules}"
    if [[ -d "${seed_dir}" && "${seed_dir}" != "${web_dir}/node_modules" ]]; then
      echo "seeding node_modules from ${seed_dir}..."
      if cp -cR "${seed_dir}" "${web_dir}/node_modules" 2>/dev/null; then
        echo "seeded node_modules via APFS copy-on-write"
      else
        rm -rf "${web_dir}/node_modules"
        cp -R "${seed_dir}" "${web_dir}/node_modules"
        echo "seeded node_modules via standard copy"
      fi
    fi
  fi

  rm -f "${pf}"
  (
    cd "${web_dir}"
    export HUB_AUTH="off"
    export HUB_AUTH_MODE="loopback-none"
    export LOOP_ENGINE_URL="${LOOP_ENGINE_URL}"
    export LOOP_ENGINE_API_URL="${LOOP_ENGINE_API_URL}"
    export PORT="${port}"
    export HOSTNAME="${BIND_HOST}"
    export NEXT_DIST_DIR=".next-lane-${lane}"
    nohup npx next dev -H "${BIND_HOST}" -p "${port}" >"${lf}" 2>&1 &
    echo $! >"${pf}"
  )

  echo "started lane ${lane} on http://${BIND_HOST}:${port} (pid $(cat "${pf}"), worktree ${worktree}, log ${lf})"
}

stop_one_lane() {
  local lane="$1"
  local port
  port="$(lane_port "${lane}")"
  local pf
  pf="$(pid_file "${lane}")"

  if is_running "${pf}"; then
    local pid
    pid="$(cat "${pf}")"
    kill "${pid}" 2>/dev/null || true
    rm -f "${pf}"
    echo "stopped lane ${lane} (port ${port}, pid ${pid})"
  else
    rm -f "${pf}"
    echo "lane ${lane} (port ${port}) is not running"
  fi
}

cmd_down() {
  if [[ $# -lt 1 ]]; then
    echo "ERROR: missing lane target (expected 1, 2, 3, or all)" >&2
    usage >&2
    exit 1
  fi
  local target="$1"
  if [[ "${target}" == "all" ]]; then
    for lane in 1 2 3; do
      stop_one_lane "${lane}"
    done
  else
    stop_one_lane "${target}"
  fi
}

cmd_status() {
  printf "%-6s %-24s %-10s %-8s %s\n" "LANE" "URL" "STATUS" "PID" "LOG"
  for lane in 1 2 3; do
    local port pf lf status pid
    port="$(lane_port "${lane}")"
    pf="$(pid_file "${lane}")"
    lf="$(log_file "${lane}")"
    if is_running "${pf}"; then
      status="running"
      pid="$(cat "${pf}")"
    else
      status="stopped"
      pid="-"
    fi
    printf "%-6s %-24s %-10s %-8s %s\n" "${lane}" "http://${BIND_HOST}:${port}" "${status}" "${pid}" "${lf}"
  done
}

clock_one() (
  cd "$DEFAULT_WORKTREE"
  umask 077
  export PATH="/opt/homebrew/bin:$PATH"
  exec python3 scripts/dev_lane.py "$@"
)

main() {
  local cmd="${1:---help}"
  shift || true
  case "${cmd}" in
    up|down) if [[ $# -eq 0 ]]; then clock_one "$cmd"; return; fi ;;
    status) cmd_status; clock_one status; return ;;
    verify|worktree|worktree-rm) clock_one "$cmd" "$@"; return ;;
  esac
  case "${cmd}" in
    up) cmd_up "$@" ;;
    down) cmd_down "$@" ;;
    status) cmd_status "$@" ;;
    --help|-h|help) usage ;;
    *)
      echo "ERROR: unknown command '${cmd}'" >&2
      usage >&2
      exit 1
      ;;
  esac
}

main "$@"
