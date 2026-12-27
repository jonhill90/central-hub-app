"""Unit tests for scripts/dev-lane.sh."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "dev-lane.sh"


def run_cmd(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    merged_env = os.environ.copy()
    if env:
        merged_env.update(env)
    return subprocess.run(
        [str(SCRIPT), *args],
        text=True,
        capture_output=True,
        env=merged_env,
        check=False,
    )


def test_bash_syntax_valid() -> None:
    proc = subprocess.run(
        ["bash", "-n", str(SCRIPT)],
        text=True,
        capture_output=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr


def test_help_output() -> None:
    proc = run_cmd("--help")
    assert proc.returncode == 0
    assert "scripts/dev-lane.sh up <lane:1|2|3> [worktree_dir]" in proc.stdout
    assert "127.0.0.1:3001" in proc.stdout
    assert "127.0.0.1:3002" in proc.stdout
    assert "127.0.0.1:3003" in proc.stdout
    assert "HUB_AUTH=off" in proc.stdout
    assert "HUB_AUTH_MODE=loopback-none" in proc.stdout


def test_invalid_lane_rejected() -> None:
    for bad_lane in ("0", "4", "99", "foo"):
        proc_up = run_cmd("up", bad_lane)
        assert proc_up.returncode != 0
        assert "invalid lane" in proc_up.stderr.lower()

        proc_down = run_cmd("down", bad_lane)
        assert proc_down.returncode != 0
        assert "invalid lane" in proc_down.stderr.lower()


def test_non_loopback_host_rejected() -> None:
    proc = run_cmd("up", "1", "/tmp/wt-example", env={"HOST": "0.0.0.0"})
    assert proc.returncode != 0
    assert "non-loopback" in proc.stderr.lower()


def test_status_output_lists_all_lanes() -> None:
    proc = run_cmd("status")
    assert proc.returncode == 0
    assert "LANE" in proc.stdout
    assert "http://127.0.0.1:3001" in proc.stdout
    assert "http://127.0.0.1:3002" in proc.stdout
    assert "http://127.0.0.1:3003" in proc.stdout


def test_clock_one_help_and_path_guards() -> None:
    assert "worktree-rm" in run_cmd("--help").stdout
    for name in ("../other", "live-preview", "ui-design", "w62-rts", "-option"):
        for action in ("worktree", "worktree-rm"):
            result = run_cmd(action, name)
            assert result.returncode != 0
            assert "invalid or reserved name" in result.stderr


def test_clock_one_refuses_unmanaged_checkout(tmp_path: Path) -> None:
    result = run_cmd("worktree-rm", "unmanaged-test", env={"HOME": str(tmp_path)})
    assert result.returncode != 0
