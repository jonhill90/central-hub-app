"""SPEC-0126 through real loop-engine HTTP, SQLite leases and completion."""
import json
import threading

import pytest

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.pack_telemetry import PackTelemetryStore
from loop_engine.workbench import SqliteWorkbenchStore
from test_pack_telemetry_e2e import ADMIN_TOKEN, WORKER_TOKEN, _http


@pytest.fixture
def engine(tmp_path):
    db = str(tmp_path / "queue.sqlite")
    store = PackTelemetryStore(path=tmp_path / "packs.json")
    server = api.make_server(lambda: CheckpointStore(db), "127.0.0.1", 0, ADMIN_TOKEN, quiet=True,
                             workbench_factory=lambda: SqliteWorkbenchStore(db), worker_token=WORKER_TOKEN,
                             pack_telemetry=store)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port, store
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def test_studio_queue(engine):
    port, _ = engine
    base = "/workbench/harness/"
    jobs = base + "jobs"
    edit = dict(mode="remote_queue", agent="antigravity", repo="central-hub-app", routePath="/studio",
                prompt="Change heading", pickedElement={"selector": "h1"})
    assert _http(port, "POST", jobs, edit, WORKER_TOKEN)[0] == 403
    assert _http(port, "POST", jobs, edit)[0] == 401
    for invalid in (dict(repo="other"), dict(agent="codex"), dict(routePath="/../x"), dict(cwd="/"),
                    dict(prompt="rm -rf /"), dict(pickedElement={"selector": "cat .env"})):
        assert _http(port, "POST", jobs, edit | invalid, ADMIN_TOKEN)[0] == 400
    status, body = _http(port, "POST", jobs, edit, ADMIN_TOKEN)
    assert status == 202
    job = body["job"]
    assert job["status"] == "queued" and "prompt_text" not in job
    worker = dict(worker_id="editor", harnesses=["antigravity"])
    assert _http(port, "POST", base + "workers/register", worker, WORKER_TOKEN)[0] == 200
    assert _http(port, "POST", base + "poll", worker, WORKER_TOKEN)[0] == 204
    claim = _http(port, "POST", base + "poll", worker | dict(studio=True), WORKER_TOKEN)[1]["job"]
    assert all(x in claim["prompt_text"] for x in ("h1", "/studio", "Change heading"))
    path = jobs + "/" + job["job_id"]
    result = json.dumps(dict(diff="+heading", prUrl=None))
    done = dict(worker_id="editor", status="completed", result_text=result)
    assert _http(port, "POST", path + "/complete", done, WORKER_TOKEN)[0] == 200
    final = _http(port, "GET", path, token=ADMIN_TOKEN)[1]["job"]
    assert final["result_text"] == result and final["status"] == "completed"
    assert "prompt_text" not in final


def test_multi_harness_openclaw_roundtrip(engine):
    port, _ = engine
    worker = dict(worker_id="oc-worker", harnesses=["openclaw", "hermes"])
    assert _http(port, "POST", "/workbench/harness/workers/register", worker, WORKER_TOKEN)[0] == 200
    status, dispatched = _http(
        port,
        "POST",
        "/api/v1/harnesses/dispatch",
        dict(harness="openclaw", prompt="Check gateway status", context={"route_path": "/studio"}),
        ADMIN_TOKEN,
    )
    assert status == 202 and dispatched["dispatched"] is True
    job_id = dispatched["job"]["job_id"]
    claim_status, claim_body = _http(port, "POST", "/workbench/harness/poll", worker, WORKER_TOKEN)
    assert claim_status == 200 and claim_body["job"]["job_id"] == job_id
    done = dict(worker_id="oc-worker", status="completed", result_text="OpenClaw live reply")
    assert _http(port, "POST", f"/workbench/harness/jobs/{job_id}/complete", done, WORKER_TOKEN)[0] == 200
    poll_status, polled = _http(port, "GET", f"/api/v1/harnesses/jobs/{job_id}", token=ADMIN_TOKEN)
    assert poll_status == 200
    assert polled["job_id"] == job_id
    assert polled["harness"] == "openclaw"
    assert polled["status"] == "completed"
    assert polled["result_text"] == "OpenClaw live reply"


def test_real_git_receipt(tmp_path):
    import subprocess
    from loop_engine.harness_worker import HarnessWorker, HubClient

    def git(*args):
        subprocess.run(["git", *args], check=True, cwd=tmp_path, capture_output=True)

    git("init")
    file = tmp_path / "heading.txt"
    file.write_text("before\n")
    git("add", "heading.txt")
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture")
    client = HubClient("http://127.0.0.1", WORKER_TOKEN)
    worker = HarnessWorker(client, "editor", ["antigravity"], studio=True, workdir=str(tmp_path))
    with pytest.raises(ValueError):
        worker._studio_base()
    file.write_text("after\n")
    result = json.loads(worker._studio_result("HEAD"))
    assert "-before\n+after" in result["diff"]
    assert result["prUrl"] is None and not result["truncated"]
    (tmp_path / "untracked").touch()
    with pytest.raises(ValueError):
        worker._studio_result("HEAD")
