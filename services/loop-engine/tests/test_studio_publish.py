"""Tests for SPEC-0136: multi-variant studio-edit reset and deterministic studio-publish."""

from __future__ import annotations

import hashlib
import json
import subprocess
import threading
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from loop_engine.harness_dispatch import enqueue_studio, enqueue_studio_publish, poll, register_worker
from loop_engine.harness_worker import HarnessWorker, HubClient
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid, WorkbenchStore

SAMPLE_DIFF = (
    "diff --git a/services/web/src/a.txt b/services/web/src/a.txt\n"
    "index 1111111..2222222 100644\n"
    "--- a/services/web/src/a.txt\n"
    "+++ b/services/web/src/a.txt\n"
    "@@ -1 +1 @@\n"
    "-old\n"
    "+new\n"
)
BASE_SHA = "fb40ae8e1234567890abcdef1234567890abcdef"
DIFF_SHA = hashlib.sha256(SAMPLE_DIFF.encode("utf-8")).hexdigest()


def _make_worker(workdir: str = "/tmp/wt-test-studio") -> HarnessWorker:
    client = HubClient("https://loop-engine.example", "a" * 32)
    return HarnessWorker(client, "studio-editor", ["antigravity"], studio=True, workdir=workdir)


def _store(tmp_path: Path) -> WorkbenchStore:
    return SqliteWorkbenchStore(str(tmp_path / "workbench.db"))


def test_studio_result_includes_base_sha_and_diff_sha256() -> None:
    worker = _make_worker()

    def fake_git(*args: str) -> str:
        if args[0] == "diff":
            return SAMPLE_DIFF
        if args[0] == "ls-files":
            return ""
        return ""

    with patch.object(worker, "_studio_git", side_effect=fake_git), patch(
        "loop_engine.harness_worker.subprocess.check_output",
        side_effect=subprocess.CalledProcessError(1, ["gh"]),
    ):
        raw = worker._studio_result(BASE_SHA)

    parsed = json.loads(raw)
    assert parsed["baseSha"] == BASE_SHA
    assert parsed["diffSha256"] == DIFF_SHA
    assert parsed["diff"] == SAMPLE_DIFF
    assert parsed["truncated"] is False
    assert parsed["prUrl"] is None


def test_studio_edit_resets_worktree_between_variants() -> None:
    worker = _make_worker()
    job = {
        "job_id": "hj-0123456789abcdef",
        "job_kind": "loop_step",
        "harness": "antigravity",
        "agent_id": "studio-edit",
        "step_id": "studio-edit",
        "run_id": None,
        "prompt_text": "Change color to blue",
        "context": {},
    }
    proc = MagicMock()
    proc.returncode = 0
    proc.communicate.return_value = ("ok", "")

    with patch("loop_engine.harness_worker.validate_cwd", return_value="/tmp/wt-test-studio"), patch.object(
        worker, "_studio_base", return_value=BASE_SHA
    ), patch.object(worker, "_studio_result", return_value='{"diff":"d","baseSha":"' + BASE_SHA + '"}'), patch.object(
        worker, "_studio_reset"
    ) as mock_reset, patch("loop_engine.harness_worker.subprocess.Popen", return_value=proc):
        status, result, error = worker._execute(job, threading.Event())

    assert status == "completed"
    assert error is None
    assert result is not None
    mock_reset.assert_called_once_with(BASE_SHA)


def test_enqueue_studio_publish_and_claim_routing(tmp_path: Path) -> None:
    store = _store(tmp_path)
    register_worker(store, {"worker_id": "studio-1", "harnesses": ["antigravity"]})
    register_worker(store, {"worker_id": "plain-1", "harnesses": ["antigravity"]})

    job = enqueue_studio_publish(
        store,
        {
            "baseSha": BASE_SHA,
            "diffSha256": DIFF_SHA,
            "diff": SAMPLE_DIFF,
            "title": "Apply studio variant A",
            "summary": "Updates card layout",
            "slug": "variant-a",
        },
    )
    assert job["agent_id"] == "studio-publish"
    assert job["step_id"] == "studio-publish"
    assert job["status"] == "queued"

    # Non-studio worker must NOT claim studio-publish
    assert poll(store, {"worker_id": "plain-1", "harnesses": ["antigravity"]}) is None

    # Studio worker claims studio-publish
    claimed = poll(store, {"worker_id": "studio-1", "harnesses": ["antigravity"], "studio": True})
    assert claimed is not None
    assert claimed["job_id"] == job["job_id"]

    # Studio worker also claims studio-edit
    edit_job = enqueue_studio(
        store,
        {
            "mode": "remote_queue",
            "agent": "antigravity",
            "repo": "central-hub-app",
            "routePath": "/studio",
            "prompt": "Try variant B",
            "pickedElement": None,
        },
    )
    assert poll(store, {"worker_id": "plain-1", "harnesses": ["antigravity"]}) is None
    claimed_edit = poll(store, {"worker_id": "studio-1", "harnesses": ["antigravity"], "studio": True})
    assert claimed_edit is not None
    assert claimed_edit["job_id"] == edit_job["job_id"]


def test_enqueue_studio_publish_rejects_bad_inputs(tmp_path: Path) -> None:
    store = _store(tmp_path)

    with pytest.raises(WorkbenchInvalid):
        enqueue_studio_publish(
            store,
            {
                "baseSha": BASE_SHA,
                "diffSha256": "0" * 64,
                "diff": SAMPLE_DIFF,
                "title": "Bad hash",
                "summary": "",
            },
        )

    with pytest.raises(WorkbenchInvalid):
        enqueue_studio_publish(
            store,
            {
                "baseSha": BASE_SHA,
                "diffSha256": DIFF_SHA,
                "diff": SAMPLE_DIFF,
                "title": "Truncated",
                "summary": "",
                "truncated": True,
            },
        )

    env_diff = "diff --git a/.env b/.env\n+SECRET=1\n"
    with pytest.raises(WorkbenchInvalid):
        enqueue_studio_publish(
            store,
            {
                "baseSha": BASE_SHA,
                "diffSha256": hashlib.sha256(env_diff.encode("utf-8")).hexdigest(),
                "diff": env_diff,
                "title": "Sensitive",
                "summary": "",
            },
        )


def test_studio_publish_happy_path_and_cleanup() -> None:
    worker = _make_worker()
    job = {
        "job_id": "hj-abcdef0123456789",
        "job_kind": "loop_step",
        "harness": "antigravity",
        "agent_id": "studio-publish",
        "step_id": "studio-publish",
        "run_id": None,
        "context": {
            "baseSha": BASE_SHA,
            "diffSha256": DIFF_SHA,
            "diff": SAMPLE_DIFF,
            "title": "Apply variant A",
            "summary": "Clean visual update",
            "slug": "Variant A",
        },
    }
    pr_url = "https://github.com/jonhill90/central-hub-app/pull/241"
    commands: list[list[str]] = []

    def fake_run(cmd: list[str], **kwargs):
        commands.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, stdout="")

    def fake_git(*args: str) -> str:
        if args[:2] == ("branch", "--show-current"):
            return "feat/studio-base\n"
        if args[:2] == ("rev-parse", "HEAD"):
            return BASE_SHA + "\n"
        return ""

    with patch.object(worker, "_studio_base", return_value=BASE_SHA), patch.object(
        worker, "_studio_git", side_effect=fake_git
    ), patch("loop_engine.harness_worker.subprocess.run", side_effect=fake_run), patch(
        "loop_engine.harness_worker.subprocess.check_output", return_value=pr_url + "\n"
    ), patch.object(worker, "_studio_reset") as mock_reset:
        status, result, error = worker._execute(job, threading.Event())

    assert status == "completed"
    assert error is None
    parsed = json.loads(result or "{}")
    assert parsed["prUrl"] == pr_url
    assert parsed["branch"] == f"studio/variant-a-{DIFF_SHA[:8]}"
    assert parsed["baseSha"] == BASE_SHA
    assert parsed["diffSha256"] == DIFF_SHA
    mock_reset.assert_called_once_with(BASE_SHA)
    assert ["git", "checkout", "feat/studio-base"] in commands
    assert ["git", "branch", "-D", f"studio/variant-a-{DIFF_SHA[:8]}"] in commands


def test_studio_publish_rejects_mismatch_sensitive_and_truncated() -> None:
    worker = _make_worker()
    base_job = {
        "job_id": "hj-abcdef0123456789",
        "job_kind": "loop_step",
        "harness": "antigravity",
        "agent_id": "studio-publish",
        "step_id": "studio-publish",
        "run_id": None,
    }

    status, _, err = worker._execute(
        {
            **base_job,
            "context": {
                "baseSha": BASE_SHA,
                "diffSha256": "f" * 64,
                "diff": SAMPLE_DIFF,
                "title": "Mismatch",
                "summary": "",
            },
        },
        threading.Event(),
    )
    assert status == "failed" and err and "diffSha256" in err

    status, _, err = worker._execute(
        {
            **base_job,
            "context": {
                "baseSha": BASE_SHA,
                "diffSha256": DIFF_SHA,
                "diff": SAMPLE_DIFF,
                "title": "Truncated",
                "summary": "",
                "truncated": True,
            },
        },
        threading.Event(),
    )
    assert status == "failed" and err and "truncated" in err

    env_diff = "diff --git a/.env b/.env\n+FOO=bar\n"
    status, _, err = worker._execute(
        {
            **base_job,
            "context": {
                "baseSha": BASE_SHA,
                "diffSha256": hashlib.sha256(env_diff.encode("utf-8")).hexdigest(),
                "diff": env_diff,
                "title": "Sensitive",
                "summary": "",
            },
        },
        threading.Event(),
    )
    assert status == "failed" and err and "sensitive" in err


def test_studio_publish_end_to_end_claim_preserves_payload_and_rejects_unified_secret_path(tmp_path: Path) -> None:
    store = _store(tmp_path)
    register_worker(store, {"worker_id": "studio-1", "harnesses": ["antigravity"]})
    enqueued = enqueue_studio_publish(
        store,
        {
            "baseSha": BASE_SHA,
            "diffSha256": DIFF_SHA,
            "diff": SAMPLE_DIFF,
            "title": "Apply variant E2E",
            "summary": "Verify payload survives claim",
            "slug": "e2e-variant",
        },
    )
    # Public/list view omits diff
    assert "diff" not in enqueued["context"]

    # Claimed job for studio worker preserves full publish context
    claimed = poll(store, {"worker_id": "studio-1", "harnesses": ["antigravity"], "studio": True})
    assert claimed is not None
    assert claimed["context"]["baseSha"] == BASE_SHA
    assert claimed["context"]["diffSha256"] == DIFF_SHA
    assert claimed["context"]["diff"] == SAMPLE_DIFF
    assert claimed["context"]["title"] == "Apply variant E2E"

    worker = _make_worker()
    pr_url = "https://github.com/jonhill90/central-hub-app/pull/242"
    commands: list[list[str]] = []

    def fake_run(cmd: list[str], **kwargs):
        commands.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, stdout="1\t1\tservices/web/src/a.txt\n")

    def fake_git(*args: str) -> str:
        if args[:2] == ("branch", "--show-current"):
            return "feat/studio-base\n"
        if args[:2] == ("rev-parse", "HEAD"):
            return BASE_SHA + "\n"
        return ""

    with patch.object(worker, "_studio_base", return_value=BASE_SHA), patch.object(
        worker, "_studio_git", side_effect=fake_git
    ), patch("loop_engine.harness_worker.subprocess.run", side_effect=fake_run), patch(
        "loop_engine.harness_worker.subprocess.check_output", return_value=pr_url + "\n"
    ), patch.object(worker, "_studio_reset") as mock_reset:
        status, result, error = worker._execute(claimed, threading.Event())

    assert status == "completed"
    assert error is None
    assert json.loads(result or "{}")["prUrl"] == pr_url
    # Must use -b (never -B)
    assert ["git", "checkout", "-b", f"studio/e2e-variant-{DIFF_SHA[:8]}", BASE_SHA] in commands
    mock_reset.assert_called_once_with(BASE_SHA)

    # Traditional unified diff without "diff --git" targeting secrets/example.txt must be rejected
    unified_secret = "--- a/secrets/example.txt\n+++ b/secrets/example.txt\n@@ -1 +1 @@\n-a\n+b\n"
    status, _, err = worker._execute(
        {
            "job_id": "hj-abcdef0123456789",
            "job_kind": "loop_step",
            "harness": "antigravity",
            "agent_id": "studio-publish",
            "step_id": "studio-publish",
            "run_id": None,
            "context": {
                "baseSha": BASE_SHA,
                "diffSha256": hashlib.sha256(unified_secret.encode("utf-8")).hexdigest(),
                "diff": unified_secret,
                "title": "Unified secret bypass",
                "summary": "",
            },
        },
        threading.Event(),
    )
    assert status == "failed" and err and "sensitive" in err
