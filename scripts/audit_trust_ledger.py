#!/usr/bin/env python3
"""Audit and optionally refresh docs/TRUSTED_LEDGER.json."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
LOOP_ENGINE_SRC = REPO_ROOT / "services" / "loop-engine" / "src"
if str(LOOP_ENGINE_SRC) not in sys.path:
    sys.path.insert(0, str(LOOP_ENGINE_SRC))

from loop_engine.trust_ledger import (  # noqa: E402
    DEFAULT_LEDGER_PATH,
    apply_staleness,
    evaluate_ledger,
    format_utc,
    load_ledger,
)


def atomic_write_json(path: Path, data: dict) -> None:
    """Atomically write JSON to ``path`` using a temp file and ``os.replace``."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2)
            handle.write("\n")
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def format_table(evaluation_dict: dict) -> str:
    """Render a compact aligned text table of evaluated subsystems."""
    rows = evaluation_dict["subsystems"]
    headers = ("ID", "STATUS", "AGE_H", "TTL_H", "RC", "REASON")
    table_rows = []
    for item in rows:
        age = "-" if item["age_hours"] is None else f"{item['age_hours']:.2f}"
        ttl = f"{item['ttl_hours']:.0f}" if item["ttl_hours"].is_integer() else f"{item['ttl_hours']:.2f}"
        rc = "-" if item["last_exit_code"] is None else str(item["last_exit_code"])
        reason = item["stale_reason"] or ""
        table_rows.append((item["id"], item["status"], age, ttl, rc, reason))

    widths = [len(h) for h in headers]
    for row in table_rows:
        for i, col in enumerate(row):
            if len(col) > widths[i]:
                widths[i] = len(col)

    def fmt_row(cols: tuple[str, ...]) -> str:
        return "  ".join(col.ljust(widths[i]) for i, col in enumerate(cols)).rstrip()

    lines = [fmt_row(headers), fmt_row(tuple("-" * w for w in widths))]
    lines.extend(fmt_row(row) for row in table_rows)
    counts = evaluation_dict["counts"]
    lines.append(
        f"\nTOTAL={counts['total']} TRUSTED={counts['TRUSTED']} "
        f"STALE={counts['STALE']} UNVERIFIED={counts['UNVERIFIED']}"
    )
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Audit Central Hub trust ledger.")
    parser.add_argument(
        "--ledger",
        type=Path,
        default=DEFAULT_LEDGER_PATH,
        help="Path to TRUSTED_LEDGER.json",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--check-only",
        action="store_true",
        help="Verify schema and TTL freshness without running proof commands.",
    )
    mode.add_argument(
        "--run-proofs",
        action="store_true",
        help="Execute proof_cmd entries and update statuses.",
    )
    parser.add_argument(
        "--write",
        action="store_true",
        help="Persist updates atomically back to the ledger file.",
    )
    parser.add_argument(
        "--subsystem",
        action="append",
        default=None,
        help="Filter --run-proofs to specific subsystem id (repeatable).",
    )
    parser.add_argument(
        "--format",
        choices=("table", "json"),
        default="table",
        help="Output format (default: table).",
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=60,
        help="Per-proof command timeout in seconds (default: 60).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    ledger = load_ledger(args.ledger)
    now = datetime.now(timezone.utc)
    updated_ledger = ledger

    if args.run_proofs:
        selected = set(args.subsystem) if args.subsystem else None
        for entry in updated_ledger["subsystems"]:
            if selected is not None and entry["id"] not in selected:
                continue
            try:
                proc = subprocess.run(
                    entry["proof_cmd"],
                    shell=True,
                    timeout=args.timeout,
                    capture_output=True,
                    text=True,
                )
                rc = proc.returncode
            except subprocess.TimeoutExpired:
                rc = 124
            entry["last_exit_code"] = rc
            entry["audited_at_utc"] = format_utc(datetime.now(timezone.utc))
            entry["status"] = "TRUSTED" if rc == 0 else "STALE"
        updated_ledger["updated_at_utc"] = format_utc(datetime.now(timezone.utc))
        if args.write:
            atomic_write_json(args.ledger, updated_ledger)
        evaluation = evaluate_ledger(updated_ledger, now=datetime.now(timezone.utc))
    else:
        updated_ledger, flipped_ids = apply_staleness(ledger, now=now)
        if args.write and flipped_ids:
            atomic_write_json(args.ledger, updated_ledger)
        evaluation = evaluate_ledger(updated_ledger, now=now)

    payload = evaluation.to_dict()
    if args.format == "json":
        print(json.dumps(payload, separators=(",", ":")))
    else:
        print(format_table(payload))

    return 1 if evaluation.has_stale else 0


if __name__ == "__main__":
    raise SystemExit(main())
