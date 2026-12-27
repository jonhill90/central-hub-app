"""Tests for pure-stdlib W44-S1c telemetry emitter CLI scripts."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HARNESS_EMIT = ROOT / "scripts" / "harness-telemetry-emit.py"
WAVE_SPAN_EMIT = ROOT / "scripts" / "emit-wave-span.py"


def test_harness_telemetry_emit_dry_run_scrubs_secrets(tmp_path: Path) -> None:
    secret = "sk-emitsecretvalue1234567890"
    transcript = tmp_path / "transcript.jsonl"
    transcript.write_text(
        json.dumps(
            {
                "type": "tool_call",
                "tool_name": "http",
                "summary": f"called endpoint with Bearer {secret} for bob@example.test",
                "metadata": {"api_key": secret},
            }
        )
        + "\n",
        encoding="utf-8",
    )
    proc = subprocess.run(
        [
            sys.executable,
            str(HARNESS_EMIT),
            "--harness",
            "hermes",
            "--session-id",
            "sess-dry",
            "--transcript",
            str(transcript),
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    event = json.loads(proc.stdout.strip())
    assert event["harness"] == "hermes"
    assert event["session_id"] == "sess-dry"
    assert secret not in event["summary"]
    assert "bob@example.test" not in event["summary"]
    assert secret not in event["metadata"]["api_key"]


def test_harness_telemetry_emit_summary_dry_run() -> None:
    proc = subprocess.run(
        [
            sys.executable,
            str(HARNESS_EMIT),
            "--harness",
            "openclaw",
            "--summary",
            "Stop hook fired cleanly",
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    event = json.loads(proc.stdout.strip())
    assert event["harness"] == "openclaw"
    assert event["event_type"] == "stop"
    assert event["summary"] == "Stop hook fired cleanly"


def test_emit_wave_span_dry_run_and_validation() -> None:
    proc = subprocess.run(
        [
            sys.executable,
            str(WAVE_SPAN_EMIT),
            "--wave-id",
            "w44",
            "--stage",
            "parallel-build",
            "--started-at",
            "2026-12-27T03:00:00Z",
            "--ended-at",
            "2026-12-27T03:05:00Z",
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    payload = json.loads(proc.stdout.strip())
    assert payload["wave_id"] == "w44"
    assert payload["stage"] == "parallel-build"
    assert payload["duration_ms"] == 300_000
    assert payload["status"] == "completed"

    bad = subprocess.run(
        [
            sys.executable,
            str(WAVE_SPAN_EMIT),
            "--wave-id",
            "w44",
            "--stage",
            "parallel-build",
            "--started-at",
            "2026-12-27T03:05:00Z",
            "--ended-at",
            "2026-12-27T03:00:00Z",
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad.returncode == 2
