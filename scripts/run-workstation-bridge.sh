#!/usr/bin/env bash
set -euo pipefail

# Outbound-polling workstation bridge for Central Hub loop-engine.
# Zero inbound ports required on the workstation.
#
# Required environment variables:
#   HUB_URL                Base HTTPS URL of loop-engine (or http://127.0.0.1:... for local dev)
#   HUB_WORKER_TOKEN_FILE  Path to chmod-600 file containing the worker bearer token
#
# Optional environment variables:
#   HUB_WORKER_ID          Worker identifier (default: workstation-1)
#   HUB_HOST_LABEL         Generic host label, never an address (default: workstation)
#   HUB_HARNESSES          Comma-separated harnesses (default: antigravity,claude-code,codex,hermes)
#   HUB_TELEMETRY_INTERVAL Seconds between pack telemetry pushes (default: 60)
#   HUB_JOB_TIMEOUT        Per-job timeout in seconds (default: 900)
#   HUB_POLL_INTERVAL      Seconds between empty polls (default: 2)

: "${HUB_URL:?Set HUB_URL to the loop-engine base URL (e.g. https://loop-engine.example.com)}"
: "${HUB_WORKER_TOKEN_FILE:?Set HUB_WORKER_TOKEN_FILE to a mode-600 worker token file}"

HUB_WORKER_ID="${HUB_WORKER_ID:-workstation-1}"
HUB_HOST_LABEL="${HUB_HOST_LABEL:-workstation}"
HUB_HARNESSES="${HUB_HARNESSES:-antigravity,claude-code,codex,hermes}"
HUB_TELEMETRY_INTERVAL="${HUB_TELEMETRY_INTERVAL:-60}"
HUB_JOB_TIMEOUT="${HUB_JOB_TIMEOUT:-900}"
HUB_POLL_INTERVAL="${HUB_POLL_INTERVAL:-2}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

export PYTHONPATH="${REPO_ROOT}/services/loop-engine/src${PYTHONPATH:+:${PYTHONPATH}}"

exec python3 -m loop_engine worker \
  --hub-url "${HUB_URL}" \
  --token-file "${HUB_WORKER_TOKEN_FILE}" \
  --worker-id "${HUB_WORKER_ID}" \
  --host-label "${HUB_HOST_LABEL}" \
  --harnesses "${HUB_HARNESSES}" \
  --job-timeout "${HUB_JOB_TIMEOUT}" \
  --poll-interval "${HUB_POLL_INTERVAL}" \
  --push-pack-telemetry \
  --telemetry-interval "${HUB_TELEMETRY_INTERVAL}"
