"""Unit tests for W44-S1c multi-harness dispatch, secret-scrubbed harness events, and wave spans."""

from __future__ import annotations

import pytest

from loop_engine import harness_dispatch, harness_worker
from loop_engine.harness_events import HarnessEventInvalid, HarnessEventsStore
from loop_engine.step_timing import StepTimingInvalid, StepTimingStore
from loop_engine.wave_spans import (
    STAGE_TO_CATEGORY,
    WAVE_STAGES,
    get_wave_spans_summary,
    record_wave_span,
    resolve_stage_category,
)
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid


def test_openclaw_and_hermes_in_worker_harnesses_and_safe_invocation(monkeypatch) -> None:
    assert "openclaw" in harness_worker.HARNESSES
    assert "hermes" in harness_worker.HARNESSES
    argv, stdin_text = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE,
        "openclaw",
        "Check status",
        model_hint="open-model-1",
    )
    assert argv == ["openclaw", "agent", "exec", "--message-file", "-", "--no-auth-env-only", "--model", "open-model-1"]
    assert stdin_text == "Check status"

    # Malicious flag-like model hints (including leading whitespace) must be ignored.
    for bad_hint in ("--danger", " --danger"):
        argv_bad, _ = harness_worker.build_harness_invocation(
            harness_worker.DEFAULT_TEMPLATE,
            "openclaw",
            "Hello",
            model_hint=bad_hint,
        )
        assert argv_bad == ["openclaw", "agent", "exec", "--message-file", "-", "--no-auth-env-only"]

    # Two interleaved OpenClaw turns via HarnessWorker._execute must spawn isolated subprocesses
    # with no shared main session or --state-dir, shell=False, and non-bleeding stdin/stdout.
    import threading

    class _FakeClient:
        def post(self, path: str, body: dict):
            return harness_worker.Answer(200, {})

    calls: list[dict] = []

    class _FakePopen:
        def __init__(self, argv, **kwargs):
            self.argv = list(argv)
            self.kwargs = kwargs
            self.returncode = 0
            self.pid = 1000 + len(calls)

        def poll(self):
            return 0

        def communicate(self, stdin_text, timeout=None):
            calls.append({"argv": self.argv, "shell": self.kwargs.get("shell"), "stdin": stdin_text})
            return f"reply:{stdin_text}", ""

    monkeypatch.setattr(harness_worker.subprocess, "Popen", _FakePopen)
    worker = harness_worker.HarnessWorker(
        _FakeClient(),
        worker_id="oc-iso-worker",
        harnesses=["openclaw"],
    )
    lost = threading.Event()
    res_a = worker._execute(
        {"job_id": "job-a", "harness": "openclaw", "prompt_text": "thread-alpha secret-1"},
        lost,
    )
    res_b = worker._execute(
        {
            "job_id": "job-b",
            "harness": "openclaw",
            "prompt_text": "thread-beta secret-2",
            "context": {"model_hint": "open-model-2"},
        },
        lost,
    )
    res_a2 = worker._execute(
        {"job_id": "job-a2", "harness": "openclaw", "prompt_text": "thread-alpha followup"},
        lost,
    )

    assert len(calls) == 3
    for call in calls:
        assert call["shell"] is False
        assert call["argv"][:5] == ["openclaw", "agent", "exec", "--message-file", "-"]
        assert "--no-auth-env-only" in call["argv"]
        assert "--agent" not in call["argv"]
        assert "main" not in call["argv"]
        assert "--state-dir" not in call["argv"]
    assert calls[0]["stdin"] == "thread-alpha secret-1"
    assert calls[1]["stdin"] == "thread-beta secret-2"
    assert calls[2]["stdin"] == "thread-alpha followup"
    assert res_a == ("completed", "reply:thread-alpha secret-1", None)
    assert res_b == ("completed", "reply:thread-beta secret-2", None)
    assert res_a2 == ("completed", "reply:thread-alpha followup", None)

    # Hermes reads stdin safely via --query-file - --oneshot -Q (bare -q rejects empty arg).
    h_argv, h_stdin = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE,
        "hermes",
        "Run health check",
        model_hint="deepseek-v4",
    )
    assert h_argv == ["hermes", "chat", "--query-file", "-", "--oneshot", "-Q", "--model", "deepseek-v4"]
    assert h_stdin == "Run health check"

    h_argv2, _ = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE,
        "hermes",
        "Hello",
        model_hint="--bad",
    )
    assert h_argv2 == ["hermes", "chat", "--query-file", "-", "--oneshot", "-Q"]

    # Codex runs in a non-git temp workdir on harness workers, so --skip-git-repo-check is required.
    c_argv, c_stdin = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE,
        "codex",
        "Reply OK",
        model_hint="gpt-6.3-astra",
    )
    assert c_argv == ["codex", "exec", "--skip-git-repo-check", "--model", "gpt-6.3-astra", "-"]
    assert c_stdin == "Reply OK"

    c_argv2, _ = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE,
        "codex",
        "Reply OK",
        model_hint=" --bad",
    )
    assert c_argv2 == ["codex", "exec", "--skip-git-repo-check", "-"]


def test_unified_harnesses_status_honest_offline_and_online(tmp_path) -> None:
    store = SqliteWorkbenchStore(str(tmp_path / "wb.sqlite"))
    try:
        offline = harness_dispatch.unified_harnesses_status(store)
        assert offline["available"] is False
        assert offline["measured"] is True
        assert [h["id"] for h in offline["harnesses"]] == ["antigravity", "hermes", "openclaw", "claude-code", "codex"]
        assert all(h["status"] == "offline" and h["available"] is False for h in offline["harnesses"])

        # agy local CLI status can mark antigravity cli_available without faking hermes/openclaw
        with_agy = harness_dispatch.unified_harnesses_status(
            store,
            agy_status={"status": "cli_available"},
        )
        assert with_agy["by_id"]["antigravity"]["available"] is True
        assert with_agy["by_id"]["antigravity"]["status"] == "cli_available"
        assert with_agy["by_id"]["hermes"]["available"] is False
        assert with_agy["by_id"]["openclaw"]["available"] is False

        # Register an online worker for hermes
        harness_dispatch.register_worker(
            store,
            {
                "worker_id": "worker-hermes-1",
                "host_label": "agent-box",
                "harnesses": ["hermes"],
                "status": "online",
            },
        )
        with_hermes = harness_dispatch.unified_harnesses_status(store)
        assert with_hermes["available"] is True
        assert with_hermes["by_id"]["hermes"]["status"] == "connected"
        assert with_hermes["by_id"]["hermes"]["workers_online"] == 1
        assert with_hermes["by_id"]["openclaw"]["status"] == "offline"
    finally:
        store.close()


def test_dispatch_harness_turn_refuses_offline_and_enqueues_online(tmp_path) -> None:
    store = SqliteWorkbenchStore(str(tmp_path / "wb.sqlite"))
    try:
        with pytest.raises(WorkbenchInvalid):
            harness_dispatch.dispatch_harness_turn(store, {"harness": "unknown", "prompt": "hi"})
        with pytest.raises(WorkbenchInvalid):
            harness_dispatch.dispatch_harness_turn(store, {"harness": "hermes", "prompt": "   "})

        with pytest.raises(harness_dispatch.HarnessRefused) as exc:
            harness_dispatch.dispatch_harness_turn(store, {"harness": "hermes", "prompt": "run check"})
        assert exc.value.status == 409
        assert exc.value.reason == "worker_offline"

        harness_dispatch.register_worker(
            store,
            {
                "worker_id": "worker-hermes-2",
                "host_label": "agent-box",
                "harnesses": ["hermes"],
                "status": "online",
            },
        )
        res = harness_dispatch.dispatch_harness_turn(
            store,
            {"harness": "hermes", "prompt": "run check", "context": {"route_path": "/studio"}},
        )
        assert res["dispatched"] is True
        assert res["harness"] == "hermes"
        assert res["workers_online"] == 1
        assert res["job"]["status"] == "queued"
        assert "prompt_text" not in res["job"]

        # OpenClaw must also pass the SQLite harness_jobs CHECK constraint and enqueue cleanly.
        harness_dispatch.register_worker(
            store,
            {
                "worker_id": "worker-openclaw-1",
                "host_label": "agent-box",
                "harnesses": ["openclaw"],
                "status": "online",
            },
        )
        oc_res = harness_dispatch.dispatch_harness_turn(
            store,
            {"harness": "openclaw", "prompt": "check gateway", "context": {"route_path": "/studio"}},
        )
        assert oc_res["dispatched"] is True
        assert oc_res["harness"] == "openclaw"
        assert oc_res["job"]["status"] == "queued"
    finally:
        store.close()


def test_harness_events_store_scrubs_secrets_and_filters(tmp_path) -> None:
    store = HarnessEventsStore(tmp_path / "events.sqlite")
    try:
        secret_tok = "sk-testsecretvalue1234567890"
        stored = store.record_event(
            {
                "harness": "antigravity",
                "session_id": "sess-1",
                "event_type": "tool_call",
                "tool_name": f"curl Bearer {secret_tok}",
                "summary": f"called api with api_key={secret_tok} for alice@example.com",
                "message": f"Authorization: Bearer {secret_tok}",
                "metadata": {"note": f"token={secret_tok}", "ok": True},
            },
            actor="unit-test",
        )
        assert secret_tok not in (stored["tool_name"] or "")
        assert secret_tok not in (stored["summary"] or "")
        assert "alice@example.com" not in (stored["summary"] or "")
        assert secret_tok not in (stored["message"] or "")
        assert secret_tok not in stored["metadata"]["note"]
        assert stored["metadata"]["ok"] is True

        store.record_event({"harness": "hermes", "session_id": "sess-2", "event_type": "stop", "summary": "done"})

        filtered = store.list_events(harness="antigravity", session_id="sess-1", limit=10)
        assert filtered["count"] == 1
        assert filtered["events"][0]["event_id"] == stored["event_id"]

        with pytest.raises(HarnessEventInvalid):
            store.record_event({"harness": "bad-harness", "event_type": "stop"})
        with pytest.raises(HarnessEventInvalid):
            store.record_event({"harness": "hermes", "event_type": "bad-type"})
    finally:
        store.close()


def test_wave_spans_bridge_and_bottleneck_summary(tmp_path) -> None:
    store = StepTimingStore(tmp_path / "spans.sqlite")
    try:
        for stage in WAVE_STAGES:
            assert resolve_stage_category(stage) == STAGE_TO_CATEGORY[stage]

        record_wave_span(
            store,
            {
                "wave_id": "w44",
                "stage": "parallel-build",
                "started_at": "2026-12-27T03:00:00Z",
                "ended_at": "2026-12-27T03:10:00Z",
            },
            actor="orchestrator",
        )
        record_wave_span(
            store,
            {
                "wave_id": "w44",
                "stage": "cross-family-review",
                "started_at": "2026-12-27T03:10:00Z",
                "ended_at": "2026-12-27T03:12:00Z",
            },
        )
        open_span = record_wave_span(
            store,
            {
                "wave_id": "w44",
                "stage": "github-ci",
                "started_at": "2026-12-27T03:12:00Z",
            },
        )
        assert open_span["duration_ms"] is None
        assert open_span["status"] == "in_progress"

        summary = get_wave_spans_summary(store, wave_id="w44")
        assert summary["measured"] is True
        assert summary["measured_spans"] == 2
        assert summary["open_spans"] == 1
        assert summary["total_measured_ms"] == 720_000
        assert "build" in summary["bottlenecks"]
        assert summary["by_category"]["build"]["share_pct"] == pytest.approx(83.33, abs=0.01)

        with pytest.raises(StepTimingInvalid):
            record_wave_span(store, {"wave_id": "w44", "stage": "not-a-stage"})
    finally:
        store.close()
