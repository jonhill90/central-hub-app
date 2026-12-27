"""Unit tests for the scoped 1-tool Agent-Box execution contract (box_exec)."""

from __future__ import annotations

import pytest

from loop_engine.box_exec import (
    BoxExecForbidden,
    BoxExecInvalid,
    BoxExecStore,
    execute_box_command,
)


def _running_lookup(box_id: str) -> dict[str, str]:
    return {"box_id": box_id, "state": "running"}


def test_happy_path_and_audit_record(tmp_path) -> None:
    store = BoxExecStore(tmp_path / "box_exec.db")

    def runner(box_id, argv, timeout_seconds, max_output_bytes, cwd):
        assert box_id == "box-alpha-01"
        assert argv == ["echo", "hello"]
        assert timeout_seconds == 15.0
        assert max_output_bytes == 1024
        assert cwd == "/workspace"
        return {"exit_code": 0, "stdout": "hello\n", "stderr": "", "timed_out": False}

    res = execute_box_command(
        box_id="box-alpha-01",
        argv=["echo", "hello"],
        actor="mcp:alice",
        timeout_seconds=15,
        max_output_bytes=1024,
        cwd="/workspace",
        snapshot_ref="snap-123",
        box_lookup=_running_lookup,
        runner=runner,
        store=store,
    )

    assert res["status"] == "completed"
    assert res["exit_code"] == 0
    assert res["stdout"] == "hello\n"
    assert res["truncated"] is False
    assert res["timed_out"] is False
    assert res["snapshot_ref"] == "snap-123"
    assert res["started_at"].endswith("Z")
    assert res["ended_at"].endswith("Z")
    assert isinstance(res["duration_ms"], int) and res["duration_ms"] >= 0

    audit = store.list_audit(box_id="box-alpha-01")
    assert audit["count"] == 1
    rec = audit["records"][0]
    assert rec["exec_id"] == res["exec_id"]
    assert rec["actor"] == "mcp:alice"
    assert rec["exit_code"] == 0
    assert rec["snapshot_ref"] == "snap-123"
    assert rec["started_at"] == res["started_at"]
    assert rec["ended_at"] == res["ended_at"]
    assert rec["duration_ms"] == res["duration_ms"]


@pytest.mark.parametrize(
    "bad_argv",
    [
        "echo hello",
        [],
        ["sh", "-c", "id"],
        ["/bin/bash", "-c", "whoami"],
        ["zsh", "-c", "ls"],
        ["echo;id"],
        ["echo|cat"],
        ["echo&ls"],
        ["$(id)"],
    ],
)
def test_shell_injection_rejected(bad_argv) -> None:
    store = BoxExecStore(":memory:")
    with pytest.raises(BoxExecInvalid):
        execute_box_command(
            box_id="box-sec-01",
            argv=bad_argv,
            box_lookup=_running_lookup,
            runner=lambda *args: {"exit_code": 0, "stdout": "", "stderr": ""},
            store=store,
        )
    audit = store.list_audit(box_id="box-sec-01")
    assert audit["count"] == 1
    assert audit["records"][0]["status"] == "rejected"


def test_timeout_cap_and_runtime_timeout() -> None:
    store = BoxExecStore(":memory:")
    with pytest.raises(BoxExecInvalid):
        execute_box_command(
            box_id="box-time-01",
            argv=["sleep", "1"],
            timeout_seconds=121,
            box_lookup=_running_lookup,
            runner=lambda *args: {"exit_code": 0, "stdout": "", "stderr": ""},
            store=store,
        )

    def timeout_runner(*args):
        raise TimeoutError("command exceeded timeout")

    res = execute_box_command(
        box_id="box-time-01",
        argv=["sleep", "5"],
        timeout_seconds=1,
        box_lookup=_running_lookup,
        runner=timeout_runner,
        store=store,
    )
    assert res["status"] == "timeout"
    assert res["timed_out"] is True
    assert res["exit_code"] is None


def test_output_truncation_and_secret_scrubbing() -> None:
    store = BoxExecStore(":memory:")
    secret_line = "token=sk-1234567890abcdef1234567890abcdef " + ("A" * 1000)

    res = execute_box_command(
        box_id="box-scrub-01",
        argv=["cat", "Bearer supersecrettokenvalue123"],
        max_output_bytes=256,
        box_lookup=_running_lookup,
        runner=lambda *args: {"exit_code": 0, "stdout": secret_line, "stderr": "api_key=ghp_12345678901234567890"},
        store=store,
    )
    assert res["truncated"] is True
    assert len(res["stdout"].encode("utf-8")) <= 256
    assert "sk-1234567890" not in res["stdout"]
    assert "ghp_1234567890" not in res["stderr"]
    assert "supersecrettokenvalue123" not in " ".join(res["argv_scrubbed"])
    assert "[REDACTED]" in res["stdout"]
    assert "[REDACTED]" in res["stderr"]


@pytest.mark.parametrize("bad_box", ["host", "local", "localhost", "mac", "zone2", "node", "host-1", "local-dev", "../etc"])
def test_host_escape_rejected(bad_box: str) -> None:
    with pytest.raises(BoxExecForbidden):
        execute_box_command(
            box_id=bad_box,
            argv=["ls"],
            box_lookup=_running_lookup,
            runner=lambda *args: {"exit_code": 0, "stdout": "", "stderr": ""},
        )


def test_stopped_or_unknown_box_rejected() -> None:
    with pytest.raises(BoxExecForbidden):
        execute_box_command(
            box_id="box-stopped-01",
            argv=["ls"],
            box_lookup=lambda bid: {"box_id": bid, "state": "stopped"},
            runner=lambda *args: {"exit_code": 0, "stdout": "", "stderr": ""},
        )
    with pytest.raises(BoxExecForbidden):
        execute_box_command(
            box_id="box-missing-01",
            argv=["ls"],
            box_lookup=lambda bid: None,
            runner=lambda *args: {"exit_code": 0, "stdout": "", "stderr": ""},
        )
