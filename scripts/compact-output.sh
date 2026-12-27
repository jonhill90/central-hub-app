#!/usr/bin/env bash
# ztk-style CLI output compactor wrapper (SPEC-0119, D-0042).
# Delegates to `ztk` when available on PATH; otherwise applies deterministic
# bounded deduplication and head/tail truncation while preserving exit codes.
set -uo pipefail

MAX_LINES="${COMPACT_MAX_LINES:-120}"
HEAD_LINES="${COMPACT_HEAD_LINES:-50}"
TAIL_LINES="${COMPACT_TAIL_LINES:-50}"

compact_stream() {
  awk -v max="$MAX_LINES" -v head="$HEAD_LINES" -v tail="$TAIL_LINES" '
    function flush_dup() {
      if (dup_count > 1) {
        lines[++n] = sprintf("  [... repeated %d more times]", dup_count - 1)
      }
      dup_count = 0
    }
    {
      if (NR == 1 || $0 != prev) {
        flush_dup()
        lines[++n] = $0
        prev = $0
        dup_count = 1
      } else {
        dup_count++
      }
    }
    END {
      flush_dup()
      if (n <= max || (head + tail) >= n) {
        for (i = 1; i <= n; i++) print lines[i]
      } else {
        for (i = 1; i <= head; i++) print lines[i]
        printf "[... compacted %d lines ...]\n", n - head - tail
        for (i = n - tail + 1; i <= n; i++) print lines[i]
      }
    }
  '
}

if [ "$#" -eq 0 ]; then
  if command -v ztk >/dev/null 2>&1; then
    exec ztk
  fi
  compact_stream
  exit 0
fi

if command -v ztk >/dev/null 2>&1; then
  exec ztk "$@"
fi

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
"$@" >"$tmp" 2>&1
rc=$?
compact_stream <"$tmp"
exit "$rc"
