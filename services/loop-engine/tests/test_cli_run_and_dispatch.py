"""Spec 0023: the CLI builder bound by `loop-engine run`, resumed across processes, and `POST /runs` on `serve`.

The command line runs as real processes (`python -m loop_engine`) against a real git repository and a real PostgreSQL
16 (conftest's `pg_db`). The builder is a mock script run as an argument list; the judges are a fake
OpenAI-compatible endpoint on loopback in this test process, so no model is called, no token is spent, and nothing is
pushed (the repositories have no remote).
"""

import contextlib
import hashlib
import http.client
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psycopg
import pytest
from conftest import SERVICE, starter
from fakes import Fake, artifact

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore, RunLockedError, canonical_json
from loop_engine.cli import main
from loop_engine.dispatch import Dispatcher
from loop_engine.pg_checkpoint import PgCheckpointStore
from loop_engine.providers import NodeResult
from loop_engine.runner import Executors

GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]
FIXED = "def greet(name):\n    return f'Hello, {name}!'\n"
SECRET = "builder-secret-value-0123456789"
MODEL_KEY = "model-key-for-the-fake-endpoint-0123"

# The mock builder: argv is [script, prompt file, log file]. It logs the brief it got (outside the worktree), prints
# the allowlisted variable (which must come back redacted), and writes the fix in the worktree it runs in.
BUILDER = r"""
import json, os, sys
prompt, log = sys.argv[1], sys.argv[2]
brief = json.load(open(prompt, encoding="utf-8"))
with open(log, "a", encoding="utf-8") as f:
    f.write(json.dumps({"cwd": os.getcwd(), "round": brief["round"], "task": brief["task"]}) + "\n")
open("greet.py", "w", encoding="utf-8").write("def greet(name):\n    return f'Hello, {name}!'\n")
print("token seen:", os.environ.get("BUILDER_TOKEN"))
print("dsn seen:", os.environ.get("LE_TEST_DSN"))
"""
GATE = "import sys; sys.path.insert(0, '.'); from greet import greet; assert greet('Ada') == 'Hello, Ada!'"

ASK_GRAPH = {
    "format": "loop-engine-graph/v1",
    "graph": "approve-loop/v1",
    "description": "Build, pass a gate, then a person approves.",
    "entry": "build",
    "connections": {"omniroute": {"adapter": "openai-compatible"}},
    "nodes": [
        {"id": "build", "kind": "worker", "runner": {"connection": "omniroute", "model": "builder"}},
        {"id": "gate", "kind": "script", "check": "repo_gate"},
        {"id": "approve", "kind": "ask", "question": "Ship it?", "deadline_days": 1},
        {"id": "ship", "kind": "deliver", "action": "ready_pull_request"},
        {"id": "drop", "kind": "abort", "reason": "rejected_by_person"},
    ],
    "edges": [
        {"from": "build", "to": "gate"},
        {"from": "gate", "on": "PASS", "to": "approve"},
        {"from": "gate", "on": "OTHERWISE", "to": "drop"},
        {"from": "approve", "on": "YES", "to": "ship"},
        {"from": "approve", "on": "NO", "to": "drop"},
    ],
}


# --- fixtures ----------------------------------------------------------------------------------------------------------


def git(repo, *args: str) -> str:
    return subprocess.run(["git", "-C", str(repo), *GIT_ID, *args], check=True, capture_output=True).stdout.decode()


@pytest.fixture
def repo(tmp_path):
    path = tmp_path / "repo"
    path.mkdir()
    git(path, "init", "--quiet", "--initial-branch=main")
    (path / ".gitignore").write_text("__pycache__/\n", encoding="utf-8")
    (path / "greet.py").write_text("def greet(name):\n    raise NotImplementedError\n", encoding="utf-8")
    git(path, "add", "--all")
    git(path, "commit", "--quiet", "-m", "start")
    return path


@pytest.fixture
def builder(tmp_path):
    """The builder script, its log, and the --checks file binding the gate."""
    tools = tmp_path / "tools"
    tools.mkdir()
    script = tools / "mock_builder.py"
    script.write_text(BUILDER, encoding="utf-8")
    checks = tools / "checks.json"
    checks.write_text(json.dumps({"repo_gate": [sys.executable, "-I", "-c", GATE]}), encoding="utf-8")
    return {"script": script, "log": tools / "builder.log", "checks": checks}


def briefs(log: Path) -> list[dict]:
    return [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()] if log.exists() else []


class JudgeEndpoint:
    """A fake OpenAI-compatible /v1/chat/completions on loopback. `verdicts` maps a judge's criteria to its verdict
    (PASS by default); "HANG" holds the call until `release` is set. Each call is recorded."""

    def __init__(self) -> None:
        self.verdicts: dict[str, str] = {}
        self.calls: list[dict] = []
        self.release = threading.Event()
        self.lock = threading.Lock()
        endpoint = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):  # noqa: N802
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                user = json.loads(body["messages"][1]["content"])
                with endpoint.lock:
                    endpoint.calls.append({"criteria": user["criteria"], "auth": self.headers["Authorization"]})
                    verdict = endpoint.verdicts.get(user["criteria"], "PASS")
                if verdict == "HANG":
                    endpoint.release.wait(60)
                    verdict = "PASS"
                reply = {
                    "verdict": verdict,
                    "judge": user["criteria"],
                    "reviewed_diff_sha256": user["reviewed_diff_sha256"],
                    "findings": [],
                    "feedback_for_builder": "",
                }
                data = json.dumps({
                    "choices": [{"message": {"content": json.dumps(reply)}}],
                    "usage": {"prompt_tokens": 7, "completion_tokens": 3},
                }).encode()
                with contextlib.suppress(OSError):
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def count(self) -> int:
        with self.lock:
            return len(self.calls)


@pytest.fixture
def judges():
    endpoint = JudgeEndpoint()
    yield endpoint
    endpoint.release.set()
    endpoint.server.shutdown()
    endpoint.server.server_close()


def cli_env(judges: JudgeEndpoint, dsn: str) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith("LOOP_ENGINE_")}
    return {
        **env,
        "PYTHONPATH": str(SERVICE / "src"),
        "LOOP_ENGINE_OMNIROUTE_URL": judges.url,
        "LOOP_ENGINE_OMNIROUTE_API_KEY": MODEL_KEY,
        "LE_TEST_DSN": dsn,
        "BUILDER_TOKEN": SECRET,
    }


def run_args(repo, builder, root, run_id: str, graph: str = "pr-review-loop", resume: bool = False) -> list[str]:
    command = json.dumps([sys.executable, "-I", str(builder["script"]), "{prompt_file}", str(builder["log"])])
    args = [
        sys.executable, "-B", "-m", "loop_engine", "run", str(SERVICE / "graphs" / f"{graph}.json"),
        "--pg-dsn-env", "LE_TEST_DSN", "--repo", str(repo), "--base-ref", "main", "--branch", f"loop/{run_id}",
        "--builder-cmd", command, "--builder-env-allow", "BUILDER_TOKEN", "--checks", str(builder["checks"]),
        "--worktree-root", str(root), "--json",
    ]
    return args + (["--resume", run_id] if resume else ["--run-id", run_id, "--input", "brief=greet by name"])


def cli(args: list[str], env: dict, extra: list[str] = ()) -> subprocess.CompletedProcess:
    return subprocess.run([*args, *extra], cwd=SERVICE, env=env, capture_output=True, text=True, timeout=180)


def receipt_ok(receipt: dict) -> bool:
    body = {k: v for k, v in receipt.items() if k != "receipt_sha256"}
    return hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest() == receipt["receipt_sha256"]


def pg_rows(dsn: str, sql: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        return con.execute(sql, params).fetchall()


def settled_twice(dsn: str, run_id: str) -> list[tuple]:
    """Step indexes with more than one settled row: a settled step that ran again."""
    return pg_rows(
        dsn,
        "SELECT step_index, count(*) FROM loop.steps WHERE run_id = %s AND (status = 'ok' OR verdict IS NOT NULL)"
        " GROUP BY step_index HAVING count(*) > 1",
        run_id,
    )


def reviewed_commit(repo, receipt: dict, branch: str) -> str:
    """The branch's tip: one commit on main whose diff's sha256 is the receipt's reviewed_diff_sha256."""
    commit = git(repo, "rev-parse", branch).strip()
    base = git(repo, "rev-parse", "main").strip()
    assert git(repo, "rev-parse", f"{commit}^").strip() == base
    diff = subprocess.run(
        ["git", "-C", str(repo), "diff", "--no-ext-diff", "--no-renames", "--no-color", "--binary", "--full-index",
         base, commit, "--"],
        check=True, capture_output=True,
    ).stdout
    assert hashlib.sha256(diff).hexdigest() == receipt["reviewed_diff_sha256"]
    message = git(repo, "log", "-1", "--format=%B", commit)
    assert f"Reviewed-Diff-SHA256: {receipt['reviewed_diff_sha256']}" in message
    assert f"Receipt-SHA256: {receipt['receipt_sha256']}" in message
    assert git(repo, "show", f"{commit}:greet.py") == FIXED
    return commit


def worktrees(repo) -> int:
    return git(repo, "worktree", "list", "--porcelain").count("worktree ")


# --- loop-engine run with the CLI builder -------------------------------------------------------------------------------


def test_cli_run_binds_the_builder_and_delivers_a_verified_commit_in_postgres(repo, builder, judges, tmp_path, pg_db):
    """One process: --repo, --branch, --builder-cmd, --checks; the judges PASS; the run is DELIVERED in schema loop
    and the reviewed change is committed on the branch; the allowlisted value and the model key show nowhere."""
    env = cli_env(judges, pg_db)
    done = cli(run_args(repo, builder, tmp_path / "wt-root", "one-1"), env)
    assert done.returncode == 0, done.stderr
    receipt = json.loads(done.stdout)
    assert receipt["status"] == "DELIVERED" and receipt_ok(receipt)
    assert [s["node"] for s in receipt["steps"]] == ["build", "gate", "risk", "acceptance", "code_review", "base_panel"]
    assert re.search(r"delivered commit [0-9a-f]{40} on branch loop/one-1 \(not pushed\)", done.stderr)
    commit = reviewed_commit(repo, receipt, "loop/one-1")
    assert commit in done.stderr
    assert [(b["round"], b["task"]) for b in briefs(builder["log"])] == [(1, {"brief": "greet by name"})]
    assert {c["auth"] for c in judges.calls} == {f"Bearer {MODEL_KEY}"} and judges.count() == 2
    assert pg_rows(pg_db, "SELECT status, receipt_sha256 FROM loop.runs WHERE run_id = 'one-1'") == [
        ("DELIVERED", receipt["receipt_sha256"])
    ]
    build = pg_rows(pg_db, "SELECT output::text FROM loop.steps WHERE run_id = 'one-1' AND node_id = 'build'")[0][0]
    assert "token seen: [redacted]" in build and "dsn seen: None" in build  # the DSN never reaches the builder
    everything = done.stdout + done.stderr + json.dumps(pg_rows(pg_db, "SELECT output::text FROM loop.steps"))
    assert SECRET not in everything and MODEL_KEY not in everything and pg_db not in everything
    assert worktrees(repo) == 1 and git(repo, "remote").strip() == ""  # worktree removed; nothing to push to


def test_cross_process_resume_after_an_ask_checks_the_branch_out_again_and_delivers(
    repo, builder, judges, tmp_path, pg_db
):
    """Process 1 builds, a judge escalates, the run pauses at its ask and exits 3, keeping the branch with a
    checkpoint commit. The worktree folder is then lost. Process 2 answers YES with --resume: it checks the branch out
    into a fresh worktree, runs no settled step again (one build, two judge calls in all), and commits exactly the
    diff whose sha256 is the receipt's reviewed_diff_sha256. Process 3 resumes the DELIVERED run: same commit."""
    env = cli_env(judges, pg_db)
    root = tmp_path / "wt-root"
    judges.verdicts["acceptance"] = "ESCALATE"
    main_before = git(repo, "rev-parse", "main").strip()

    paused = cli(run_args(repo, builder, root, "ask-1"), env)
    assert paused.returncode == 3, paused.stderr
    first = json.loads(paused.stdout)
    assert (first["status"], first["final_node"]) == ("PAUSED_ASK", "escalate")
    tip = git(repo, "log", "-1", "--format=%B", "loop/ask-1")
    assert f"Loop-Engine-Base: {main_before}" in tip and "checkpoint, run ask-1 build round 1" in tip
    assert worktrees(repo) == 2  # kept for the resume
    shutil.rmtree(root)  # the worktree's folder is gone (a new pod, a cleaned /tmp); the branch is not

    resumed = cli(run_args(repo, builder, root, "ask-1", resume=True), env, ["--answer", "YES"])
    assert resumed.returncode == 0, resumed.stderr
    receipt = json.loads(resumed.stdout)
    assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_pr") and receipt_ok(receipt)
    assert receipt["reviewed_diff_sha256"] == first["reviewed_diff_sha256"]
    assert [s["node"] for s in receipt["steps"]] == [
        "build", "gate", "risk", "acceptance", "code_review", "base_panel", "escalate"
    ]
    assert len(briefs(builder["log"])) == 1 and judges.count() == 2  # nothing settled ran twice
    assert settled_twice(pg_db, "ask-1") == []
    commit = reviewed_commit(repo, receipt, "loop/ask-1")
    assert git(repo, "rev-parse", "main").strip() == main_before and worktrees(repo) == 1

    again = cli(run_args(repo, builder, root, "ask-1", resume=True), env)
    assert again.returncode == 0, again.stderr
    assert json.loads(again.stdout) == receipt
    assert git(repo, "rev-parse", "loop/ask-1").strip() == commit  # no second commit
    assert len(briefs(builder["log"])) == 1 and judges.count() == 2 and worktrees(repo) == 1


def test_cross_process_resume_after_a_kill_reattaches_the_live_worktree(repo, builder, judges, tmp_path, pg_db):
    """Process 1 is SIGKILLed while its judges are out (build, gate and risk settled). Its worktree is still there;
    process 2 resumes, re-attaches to it, runs only the judges again and delivers the reviewed change."""
    env = cli_env(judges, pg_db)
    root = tmp_path / "wt-root"
    judges.verdicts.update(acceptance="HANG", code_review="HANG")
    proc = subprocess.Popen(run_args(repo, builder, root, "kill-1"), cwd=SERVICE, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        deadline = time.monotonic() + 120
        while judges.count() < 2 and time.monotonic() < deadline and proc.poll() is None:
            time.sleep(0.05)
        assert judges.count() == 2, "the judges were never called"
    finally:
        os.kill(proc.pid, signal.SIGKILL)
        proc.communicate(timeout=30)
    judges.verdicts.clear()
    judges.release.set()
    assert pg_rows(pg_db, "SELECT status FROM loop.runs WHERE run_id = 'kill-1'") == [("RUNNING",)]
    assert worktrees(repo) == 2

    for _ in range(100):  # PostgreSQL frees the dead session's lock once it notices the connection is gone
        resumed = cli(run_args(repo, builder, root, "kill-1", resume=True), env)
        if resumed.returncode != 4:
            break
        time.sleep(0.1)
    assert resumed.returncode == 0, resumed.stderr
    receipt = json.loads(resumed.stdout)
    assert receipt["status"] == "DELIVERED" and receipt_ok(receipt)
    assert len(briefs(builder["log"])) == 1 and judges.count() == 4  # the build once; only the judges again
    assert settled_twice(pg_db, "kill-1") == []
    reviewed_commit(repo, receipt, "loop/kill-1")
    assert worktrees(repo) == 1


def test_builder_flags_fail_closed(repo, builder, judges, tmp_path, monkeypatch, capsys):
    """A shell line, an engine variable passed through, a resume with no --worktree-root, a dry run with a builder,
    and a run whose branch exists are refused (exit 2) before any builder runs."""
    monkeypatch.setenv("LOOP_ENGINE_OMNIROUTE_URL", judges.url)
    monkeypatch.setenv("LOOP_ENGINE_OMNIROUTE_API_KEY", MODEL_KEY)
    db = str(tmp_path / "runs.sqlite")
    graph = str(SERVICE / "graphs" / "pr-review-loop.json")
    good = json.dumps([sys.executable, str(builder["script"]), "{prompt_file}", str(builder["log"])])
    base = ["run", graph, "--db", db, "--repo", str(repo), "--checks", str(builder["checks"])]
    git(repo, "branch", "loop/taken")
    cases = [
        (["--branch", "loop/a", "--builder-cmd", "my-builder --prompt {prompt_file}; rm -rf /"], "never a shell line"),
        (["--branch", "loop/a", "--builder-cmd", "sh -c x", "--builder-cmd", "y"], "never a shell line"),
        (["--branch", "loop/a", "--builder-cmd", "[1, 2]"], "JSON array of strings"),
        (["--branch", "loop/a", "--builder-cmd", good, "--builder-env-allow", "LOOP_ENGINE_OMNIROUTE_API_KEY"],
         "never reach a builder"),
        (["--branch", "loop/a", "--builder-cmd", good, "--builder-env-allow", "PGPASSFILE"], "never reach a builder"),
        (["--branch", "loop/a", "--builder-cmd", good, "--resume", "x-1"], "needs the --worktree-root"),
        (["--branch", "loop/a", "--builder-cmd", good, "--dry-run"], "no --dry-run"),
        (["--branch", "loop/a"], "needs --branch and --builder-cmd"),
        (["--branch=-x", "--builder-cmd", good], "plain git branch name"),
        (["--branch", "loop/a", "--base-ref", "main;id", "--builder-cmd", good], "plain git revision"),
        (["--branch", "loop/taken", "--builder-cmd", good, "--worktree-root", str(tmp_path / "r")], "already exists"),
        (["--branch", "loop/taken", "--builder-cmd", good], "already exists"),
    ]
    for extra, words in cases:
        assert main([*base, *extra]) == 2, extra
        err = capsys.readouterr().err
        assert words in err, (extra, err)
        assert MODEL_KEY not in err
    assert briefs(builder["log"]) == []
    assert git(repo, "branch", "--format=%(refname:short)").split() == ["loop/taken", "main"]
    assert worktrees(repo) == 1


def test_a_resume_refuses_a_branch_held_elsewhere_or_a_stray_folder(repo, builder, judges, tmp_path, pg_db):
    """Re-attaching is exact: a branch checked out in a worktree that is not the run's, or an unknown folder in the
    worktree's place, is refused (exit 2) and nothing runs."""
    env = cli_env(judges, pg_db)
    root = tmp_path / "wt-root"
    judges.verdicts["acceptance"] = "ESCALATE"
    assert cli(run_args(repo, builder, root, "held-1"), env).returncode == 3
    [kept] = [p for p in root.iterdir()]
    git(repo, "worktree", "remove", "--force", str(kept / "wt"))
    git(repo, "worktree", "add", "--quiet", str(tmp_path / "elsewhere"), "loop/held-1")
    refused = cli(run_args(repo, builder, root, "held-1", resume=True), env, ["--answer", "YES"])
    assert refused.returncode == 2 and "checked out in another worktree" in refused.stderr
    git(repo, "worktree", "remove", "--force", str(tmp_path / "elsewhere"))
    (kept / "wt").mkdir(parents=True)
    refused = cli(run_args(repo, builder, root, "held-1", resume=True), env, ["--answer", "YES"])
    assert refused.returncode == 2 and "a folder git does not know" in refused.stderr
    assert pg_rows(pg_db, "SELECT status FROM loop.runs WHERE run_id = 'held-1'") == [("PAUSED_ASK",)]
    assert len(briefs(builder["log"])) == 1
    # Answered NO, the run is ABORTED and its branch deleted; resuming it again gives its receipt, opening nothing.
    (kept / "wt").rmdir()
    aborted = cli(run_args(repo, builder, root, "held-1", resume=True), env, ["--answer", "NO"])
    assert aborted.returncode == 1 and json.loads(aborted.stdout)["final_node"] == "rejected"
    assert "loop/held-1" not in git(repo, "branch", "--format=%(refname:short)").split() and worktrees(repo) == 1
    again = cli(run_args(repo, builder, root, "held-1", resume=True), env)
    assert again.returncode == 1 and json.loads(again.stdout) == json.loads(aborted.stdout)


def test_a_resume_refuses_a_branch_that_is_gone(repo, builder, judges, tmp_path, pg_db):
    """A resume needs the run's branch and its checkpoint commits: with the branch deleted it is refused (exit 2),
    never started again from --base-ref."""
    env = cli_env(judges, pg_db)
    root = tmp_path / "wt-root"
    judges.verdicts["acceptance"] = "ESCALATE"
    assert cli(run_args(repo, builder, root, "gone-1"), env).returncode == 3
    shutil.rmtree(root)
    git(repo, "worktree", "prune")
    git(repo, "branch", "-D", "loop/gone-1")
    refused = cli(run_args(repo, builder, root, "gone-1", resume=True), env, ["--answer", "YES"])
    assert refused.returncode == 2 and "the run's branch is gone" in refused.stderr
    assert "loop/gone-1" not in git(repo, "branch", "--format=%(refname:short)").split()
    assert pg_rows(pg_db, "SELECT status FROM loop.runs WHERE run_id = 'gone-1'") == [("PAUSED_ASK",)]
    assert len(briefs(builder["log"])) == 1


# --- POST /runs on loop-engine serve -------------------------------------------------------------------------------------


class Client:
    def __init__(self, port: int) -> None:
        self.port = port

    def call(self, method: str, path: str, body=None):
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        data = None if body is None else json.dumps(body).encode()
        con.request(method, path, body=data, headers={"Content-Type": "application/json"} if data else {})
        res = con.getresponse()
        answer = json.loads(res.read().decode())
        headers = dict(res.getheaders())
        con.close()
        return res.status, answer, headers

    def post(self, path, body):
        return self.call("POST", path, body)[:2]

    def wait(self, run_id: str, statuses: tuple, timeout: float = 30) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            status, detail, _ = self.call("GET", f"/runs/{run_id}")
            if status == 200 and detail["run"]["status"] in statuses:
                return detail
            time.sleep(0.05)
        raise AssertionError(f"run {run_id} never reached {statuses}")


@pytest.fixture
def graphs(tmp_path):
    """--graphs-dir: the starter pr-review-loop, a graph that pauses at an ask, and an invalid graph; next to the folder,
    a graph that is not in it, and a link in it that leads out."""
    folder = tmp_path / "graphs"
    folder.mkdir()
    shutil.copy(SERVICE / "graphs" / "pr-review-loop.json", folder / "pr-review-loop.json")
    (folder / "approve-loop.json").write_text(json.dumps(ASK_GRAPH), encoding="utf-8")
    broken = starter("pr-review-loop")
    broken["edges"] = [e for e in broken["edges"] if e["from"] != "gate"]
    (folder / "broken.json").write_text(json.dumps(broken), encoding="utf-8")
    (tmp_path / "evil.json").write_text(json.dumps(ASK_GRAPH), encoding="utf-8")
    (folder / "link.json").symlink_to(tmp_path / "evil.json")
    return folder


def runs_count(store_factory) -> int:
    with contextlib.closing(store_factory()) as store:
        return len(store.list_runs(50))


def test_post_runs_full_lifecycle_on_the_serve_command_over_postgres(graphs, pg_db):
    """`loop-engine serve --graphs-dir`: POST /runs is 202 and the dry run reaches DELIVERED with a valid receipt;
    traversal is 400, an invalid graph 422 (no run row), a duplicate run id 409, an unknown graph 404, a live run 403;
    a run paused at its ask resumes only once answered, then delivers; a final run does not resume."""
    env = {**os.environ, "PYTHONPATH": str(SERVICE / "src"), "LE_TEST_DSN": pg_db}
    proc = subprocess.Popen(
        [sys.executable, "-B", "-m", "loop_engine", "serve", "--pg-dsn-env", "LE_TEST_DSN", "--port", "0",
         "--graphs-dir", str(graphs), "--max-concurrent-runs", "2"],
        cwd=SERVICE, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        line = proc.stdout.readline()
        match = re.search(r"listening on http://127\.0\.0\.1:(\d+) .*POST /runs on, dry runs, at most 2 at once", line)
        assert match, line + proc.stderr.read() if proc.poll() is not None else line
        c = Client(int(match.group(1)))

        status, body, headers = c.call("POST", "/runs", {"graph": "pr-review-loop.json", "run_id": "d-1",
                                                         "inputs": {"brief": "x"}, "dry_run": True})
        assert (status, body) == (202, {"run_id": "d-1", "graph_id": "pr-review-loop/v1", "status": "RUNNING"})
        assert headers["Location"] == "/runs/d-1"
        detail = c.wait("d-1", ("DELIVERED",))
        receipt = detail["receipt"]
        assert receipt_ok(receipt) and detail["run"]["receipt_sha256"] == receipt["receipt_sha256"]
        assert receipt["total_tokens_in"] == 0 and receipt["final_node"] == "deliver_pr"
        events = [e["kind"] for e in detail["events"]]
        assert events == ["created", "finished"]  # an adopted run is not "resumed"

        before = runs_count(lambda: PgCheckpointStore(pg_db))
        for graph in ("../evil.json", "/etc/passwd", "sub/x.json", "..json", "link.json", "x.yaml", 7):
            assert c.post("/runs", {"graph": graph})[0] == 400, graph
        status, body = c.post("/runs", {"graph": "broken.json", "run_id": "bad-1"})
        assert status == 422 and body["errors"] and {e["code"] for e in body["errors"]} <= {f"V0{i}" for i in range(1, 9)}
        # The run is DELIVERED in the store a moment before its worker lets its slot go (it emits the receipt facts first,
        # spec 0041), so until then a second start is "going on this server", and "already exists" after.
        deadline = time.monotonic() + 10
        while (again := c.post("/runs", {"graph": "pr-review-loop.json", "run_id": "d-1"})) == (
                409, {"error": "the run is going on this server"}) and time.monotonic() < deadline:
            time.sleep(0.05)
        assert again == (409, {"error": "the run already exists"})
        assert c.post("/runs", {"graph": "nope.json"})[0] == 404
        assert c.post("/runs", {"graph": "pr-review-loop.json", "dry_run": False})[0] == 403
        assert c.post("/runs", {"graph": "pr-review-loop.json", "dry_run": "yes"})[0] == 400
        assert c.post("/runs", {"graph": "pr-review-loop.json", "inputs": {"Bad": "x"}})[0] == 400
        assert c.post("/runs", {"graph": "pr-review-loop.json", "run_id": "-x"})[0] == 400
        assert c.post("/runs", {"graph": "pr-review-loop.json", "other": 1})[0] == 400
        assert runs_count(lambda: PgCheckpointStore(pg_db)) == before  # no refused request wrote a run

        assert c.post("/runs", {"graph": "approve-loop.json", "run_id": "a-1"})[0] == 202
        c.wait("a-1", ("PAUSED_ASK",))
        assert c.post("/runs/a-1/resume", {})[0] == 409  # no answer yet
        assert c.post("/runs/a-1/answer", {"answer": "YES"})[0] == 202
        assert c.post("/runs/a-1/resume", {}) == (202, {"run_id": "a-1", "graph_id": "approve-loop/v1",
                                                         "status": "RUNNING"})
        detail = c.wait("a-1", ("DELIVERED",))
        assert receipt_ok(detail["receipt"]) and detail["receipt"]["final_node"] == "ship"
        assert [s["node_id"] for s in detail["steps"]] == ["build", "gate", "approve"]
        assert c.post("/runs/a-1/resume", {})[0] == 409  # final
        assert c.post("/runs/none-1/resume", {})[0] == 404
        assert c.post("/runs/a-1/resume", {"other": 1})[0] == 400
    finally:
        proc.terminate()
        proc.communicate(timeout=10)


def blocking_bindings(gate: threading.Event):
    """Live bindings for the library's `live` hook: a worker that waits for `gate`, judges and scripts that pass."""

    def build(request):
        gate.wait(30)
        return NodeResult("ok", None, {"summary": "built"})

    def bindings():
        return Executors(Fake({"build": build}), Fake(), Fake()), artifact()

    return bindings


@pytest.fixture
def served():
    servers = []

    def start(factory, dispatcher=None):
        server = api.make_server(factory, "127.0.0.1", 0, None, quiet=True, dispatcher=dispatcher)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1])

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_the_concurrency_limit_is_429_and_writes_nothing(served, graphs, tmp_path):
    """With one slot taken by a live run (the library's `live` hook) a second POST /runs is 429 with no run row and
    no thread; once the first finishes, the slot is free again."""
    db = str(tmp_path / "runs.sqlite")
    CheckpointStore(db).close()
    factory = lambda: CheckpointStore(db)  # noqa: E731
    gate = threading.Event()
    dispatcher = Dispatcher(factory, graphs, 1, live=blocking_bindings(gate), quiet=True)
    c = served(factory, dispatcher)
    assert c.post("/runs", {"graph": "pr-review-loop.json", "run_id": "slow-1", "dry_run": False})[0] == 202
    assert c.post("/runs", {"graph": "pr-review-loop.json", "run_id": "next-1"}) == (
        429, {"error": "the server's limit of 1 runs at once is reached; try again later"})
    assert dispatcher.active() == {"slow-1"}
    with CheckpointStore(db) as store:
        assert store.get_run("next-1") is None
    gate.set()
    dispatcher.join(30)
    assert c.wait("slow-1", ("DELIVERED",))["receipt"]["final_node"] == "deliver_pr"
    assert c.post("/runs", {"graph": "pr-review-loop.json", "run_id": "next-1"})[0] == 202
    c.wait("next-1", ("DELIVERED",))
    dispatcher.join(30)
    assert dispatcher.active() == set()


def test_validation_comes_before_any_row_or_thread(served, graphs, tmp_path):
    """A graph that fails V01 to V08 is 422 before a slot, a row or a thread; so is one whose script has no bound
    command in the live bindings."""
    db = str(tmp_path / "runs.sqlite")
    CheckpointStore(db).close()
    factory = lambda: CheckpointStore(db)  # noqa: E731

    def unbound():
        from loop_engine.providers import ScriptExecutor

        fake = Fake()
        return Executors(fake, fake, ScriptExecutor({})), artifact()

    dispatcher = Dispatcher(factory, graphs, 1, live=unbound, quiet=True)
    c = served(factory, dispatcher)
    status, body = c.post("/runs", {"graph": "broken.json"})
    assert status == 422 and body["error"] == "the graph is invalid; nothing was started"
    status, body = c.post("/runs", {"graph": "pr-review-loop.json", "dry_run": False})
    assert status == 422 and "no command is bound to check 'repo_gate'" in body["errors"][0]
    assert runs_count(factory) == 0 and dispatcher.active() == set()


def test_post_runs_is_off_without_graphs_dir(served, tmp_path):
    db = str(tmp_path / "runs.sqlite")
    CheckpointStore(db).close()
    c = served(lambda: CheckpointStore(db))
    for path in ("/runs", "/runs/x-1/resume"):
        status, body = c.post(path, {"graph": "pr-review-loop.json"} if path == "/runs" else {})
        assert (status, body) == (403, {"error": "starting runs is off: serve was started without --graphs-dir"})
    assert runs_count(lambda: CheckpointStore(db)) == 0


def test_a_locked_run_is_409_on_start_and_resume_over_postgres(served, graphs, pg_db):
    """While another controller holds a run id's advisory lock, POST /runs with that id and POST .../resume are 409
    and start nothing."""
    factory = lambda: PgCheckpointStore(pg_db)  # noqa: E731
    dispatcher = Dispatcher(factory, graphs, 2, quiet=True)
    c = served(factory, dispatcher)
    with PgCheckpointStore(pg_db) as holder:
        holder.lock_run("held-1")
        assert c.post("/runs", {"graph": "approve-loop.json", "run_id": "held-1"}) == (
            409, {"error": "another controller holds the run; nothing was started"})
        assert runs_count(factory) == 0
    assert c.post("/runs", {"graph": "approve-loop.json", "run_id": "held-1"})[0] == 202
    c.wait("held-1", ("PAUSED_ASK",))
    assert c.post("/runs/held-1/answer", {"answer": "NO"})[0] == 202
    with PgCheckpointStore(pg_db) as holder:
        holder.lock_run("held-1")
        assert c.post("/runs/held-1/resume", {})[0] == 409
    assert c.post("/runs/held-1/resume", {})[0] == 202
    assert c.wait("held-1", ("ABORTED",))["receipt"]["final_node"] == "drop"
    dispatcher.join(30)


def test_the_server_holds_the_runs_lock_from_its_202_until_the_run_stops(served, graphs, pg_db):
    """No gap for another controller: once POST /runs answers 202, the run's advisory lock is already held by the
    server's thread, and it goes only when the run stops."""
    factory = lambda: PgCheckpointStore(pg_db)  # noqa: E731
    gate = threading.Event()
    dispatcher = Dispatcher(factory, graphs, 2, live=blocking_bindings(gate), quiet=True)
    c = served(factory, dispatcher)
    try:
        assert c.post("/runs", {"graph": "pr-review-loop.json", "run_id": "gap-1", "dry_run": False})[0] == 202
        with PgCheckpointStore(pg_db) as other:
            with pytest.raises(RunLockedError):
                other.lock_run("gap-1")
    finally:
        gate.set()
    dispatcher.join(30)
    assert c.wait("gap-1", ("DELIVERED",))["run"]["status"] == "DELIVERED"
    with PgCheckpointStore(pg_db) as other:
        other.lock_run("gap-1")  # free once the run stopped


def test_a_handoff_that_timed_out_is_never_claimed():
    """A request that stops waiting answers 503 and cancels the handoff, so its thread starts nothing; a claimed
    handoff is waited for to its outcome."""
    from loop_engine.dispatch import DispatchRefused, _Handoff

    late = _Handoff()
    with pytest.raises(DispatchRefused) as refused:
        late.result(0.01)
    assert refused.value.status == 503 and late.claim() is False

    claimed = _Handoff()
    assert claimed.claim() is True and claimed.claim() is False
    threading.Timer(0.2, claimed.accept).start()
    claimed.result(0.01)  # claimed before the timeout: waits for accept, no 503

    refusing = _Handoff()
    assert refusing.claim()
    refusing.refuse(DispatchRefused(409, "the run already exists"))
    with pytest.raises(DispatchRefused, match="already exists"):
        refusing.result(1)


def test_serve_refuses_a_bad_graphs_dir_or_limit(tmp_path, capsys):
    db = str(tmp_path / "runs.sqlite")
    CheckpointStore(db).close()
    for args, words in (
        (["--graphs-dir", str(tmp_path / "missing")], "--graphs-dir is not a folder"),
        (["--graphs-dir", str(tmp_path), "--max-concurrent-runs", "0"], "from 1 to 64"),
        (["--max-concurrent-runs", "3"], "goes with --graphs-dir"),
    ):
        assert main(["serve", "--db", db, "--port", "0", *args]) == 2
        assert words in capsys.readouterr().err


def test_a_resumed_builder_trusts_no_base_but_an_ancestor(repo, builder, tmp_path):
    """The base read back on a resume must be an ancestor of the branch: a forged trailer, or a branch that moved
    from base_ref with no trailer at all, is refused before any worktree is made."""
    from loop_engine.cli_builder import BuilderError, CliBuilder

    root = tmp_path / "wt-root"
    argv = [sys.executable, str(builder["script"]), "{prompt_file}", str(builder["log"])]
    first = CliBuilder(repo, "main", "loop/base-1", argv, worktree_root=root).open()
    assert first.opened == "new"
    first.close(keep=True)
    again = CliBuilder(repo, "main", "loop/base-1", argv, worktree_root=root, resume=True).open()
    assert again.opened == "attached" and again.base == git(repo, "rev-parse", "main").strip()
    again.close(keep=True)

    (repo / "later.txt").write_text("later\n", encoding="utf-8")
    git(repo, "add", "later.txt")
    git(repo, "commit", "--quiet", "-m", "later on main")
    later = git(repo, "rev-parse", "main").strip()
    worktree = Path(again._root) / next(p.name for p in Path(again._root).iterdir()) / "wt"
    git(worktree, "commit", "--quiet", "--allow-empty", "-m", f"forged\n\nLoop-Engine-Base: {later}")
    with pytest.raises(BuilderError, match="not one of its ancestors"):
        CliBuilder(repo, "main", "loop/base-1", argv, worktree_root=root, resume=True).open()
    git(worktree, "commit", "--quiet", "--allow-empty", "-m", "a builder's own commit, no trailer")
    with pytest.raises(BuilderError, match="not one of its ancestors"):  # the newest trailer is still the forged one
        CliBuilder(repo, "main", "loop/base-1", argv, worktree_root=root, resume=True).open()

    second = CliBuilder(repo, "main", "loop/base-2", argv, worktree_root=root).open()
    git(Path(second.worktree), "commit", "--quiet", "--allow-empty", "-m", "moved, no trailer")
    second.close(keep=True)
    with pytest.raises(BuilderError, match="names no base"):
        CliBuilder(repo, "main", "loop/base-2", argv, worktree_root=root, resume=True).open()


# --- changed_files on POST /runs -----------------------------------------------------------------------------------------

AUDIT = "high-risk-security-audit-loop.json"


@pytest.fixture
def audit_graphs(tmp_path):
    folder = tmp_path / "audit-graphs"
    folder.mkdir()
    shutil.copy(SERVICE / "graphs" / AUDIT, folder / AUDIT)
    return folder


@pytest.mark.parametrize("paths", [[], ["hosts/x.yaml"], ["a b/c-d_e.f", ".github/workflows/ci.yml", "x..y/..z"],
                                   ["p"] * 200, ["x" * 256]])
def test_changed_paths_takes_safe_relative_paths(paths):
    from loop_engine.dispatch import changed_paths

    assert changed_paths(paths) == tuple(paths)


@pytest.mark.parametrize("value", [
    "hosts/x.yaml", {"hosts/x.yaml": 1}, None, 7, [7], [None], [["hosts/x.yaml"]], ["p"] * 201,
    ["/etc/passwd"], ["../secret"], ["a/../../secret"], ["a/.."], [".."], ["a\\b"], ["..\\secret"], [""],
    ["x" * 257], ["a\x00b"], ["a\nb"], ["a\tb"], ["\x7f"], ["é.txt"], ["hosts/x.yaml", "/abs"],
])
def test_changed_paths_refuses_anything_else_with_422(value):
    from loop_engine.dispatch import DispatchRefused, changed_paths

    with pytest.raises(DispatchRefused) as refused:
        changed_paths(value)
    assert refused.value.status == 422


def test_post_runs_changed_files_drive_the_audit_risk_diamond_and_bad_ones_are_422(served, audit_graphs, tmp_path):
    """POST /runs with changed_files ["hosts/x.yaml"] pauses the high-risk audit at its signoff ask, as
    `loop-engine run --dry-run --changed-file hosts/x.yaml` does; without it the risk diamond answers NO and the run
    delivers with no ask. A bad changed_files is 422 with no run row and no thread."""
    db = str(tmp_path / "runs.sqlite")
    CheckpointStore(db).close()
    factory = lambda: CheckpointStore(db)  # noqa: E731
    dispatcher = Dispatcher(factory, audit_graphs, 2, quiet=True)
    c = served(factory, dispatcher)

    for value in (["/etc/passwd"], ["../secret"], ["a/../../b"], ["a\\b"], ["a\x00b"], [""], ["x" * 257],
                  "hosts/x.yaml", {"p": "hosts/x.yaml"}, [7], ["p"] * 201):
        status, body = c.post("/runs", {"graph": AUDIT, "run_id": "bad-1", "changed_files": value})
        assert status == 422 and set(body) == {"error"}, value
        assert "secret" not in body["error"] and "passwd" not in body["error"]
    status, body = c.post("/runs", {"graph": AUDIT, "dry_run": False, "changed_files": ["hosts/x.yaml"]})
    assert (status, body) == (422, {"error": "changed_files is for a dry run; a live run reads its own change"})
    assert c.post("/runs", {"graph": "nope.json", "changed_files": ["../x"]})[0] == 422  # before the graph is read
    assert runs_count(factory) == 0 and dispatcher.active() == set()

    assert c.post("/runs", {"graph": AUDIT, "run_id": "hi-1", "changed_files": ["hosts/x.yaml"]}) == (
        202, {"run_id": "hi-1", "graph_id": "high-risk-security-audit-loop/v1", "status": "RUNNING"})
    paused = c.wait("hi-1", ("PAUSED_ASK", "DELIVERED", "ABORTED", "FAILED"))
    assert paused["run"]["status"] == "PAUSED_ASK" and paused["pending_ask"]["node_id"] == "signoff"

    assert c.post("/runs", {"graph": AUDIT, "run_id": "lo-1", "changed_files": ["docs/readme.md"]})[0] == 202
    assert c.post("/runs", {"graph": AUDIT, "run_id": "lo-2"})[0] == 202  # omitted: an empty change, as before
    for run_id in ("lo-1", "lo-2"):
        low = c.wait(run_id, ("PAUSED_ASK", "DELIVERED", "ABORTED", "FAILED"))
        assert low["run"]["status"] == "DELIVERED" and "signoff" not in [s["node_id"] for s in low["steps"]]
    dispatcher.join(30)


def test_post_runs_changed_files_pause_resume_and_deliver_over_postgres(served, audit_graphs, pg_db):
    """Over PostgreSQL: changed_files pause the audit at signoff; resume is 409 until answered, then delivers."""
    factory = lambda: PgCheckpointStore(pg_db)  # noqa: E731
    dispatcher = Dispatcher(factory, audit_graphs, 2, quiet=True)
    c = served(factory, dispatcher)
    assert c.post("/runs", {"graph": AUDIT, "run_id": "pg-hi-1", "changed_files": ["/etc/passwd"]})[0] == 422
    assert runs_count(factory) == 0
    assert c.post("/runs", {"graph": AUDIT, "run_id": "pg-hi-1", "changed_files": ["hosts/x.yaml"]})[0] == 202
    paused = c.wait("pg-hi-1", ("PAUSED_ASK", "DELIVERED", "ABORTED", "FAILED"))
    assert paused["run"]["status"] == "PAUSED_ASK" and paused["pending_ask"]["node_id"] == "signoff"
    dispatcher.join(30)
    assert c.post("/runs/pg-hi-1/resume", {})[0] == 409
    assert c.post("/runs/pg-hi-1/answer", {"answer": "YES"})[0] == 202
    assert c.post("/runs/pg-hi-1/resume", {})[0] == 202
    detail = c.wait("pg-hi-1", ("DELIVERED", "ABORTED", "FAILED"))
    assert detail["run"]["status"] == "DELIVERED" and receipt_ok(detail["receipt"])
    dispatcher.join(30)
