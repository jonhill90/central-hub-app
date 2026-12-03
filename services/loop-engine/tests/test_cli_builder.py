"""Spec 0020: the CLI builder, a worker that changes code in its own git worktree.

Each test makes a real git repository under tmp_path and a mock builder, a Python script run as an argument list; no
model is called and nothing is pushed (the repositories have no remote). The full loop also checkpoints in a real
PostgreSQL 16 (the `pg_db` fixture).
"""

import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import psycopg
import pytest
from conftest import starter
from fakes import Fake, judge_result

from loop_engine.checkpoint import CheckpointStore
from loop_engine.cli_builder import BuilderError, CliBuilder
from loop_engine.pg_checkpoint import PgCheckpointStore
from loop_engine.providers import NodeRequest, ScriptExecutor
from loop_engine.runner import Executors, run_graph

PR = starter("pr-review-loop")
GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]
FIXED = "def greet(name):\n    return f'Hello, {name}!'\n"

# The mock builder: argv is [script, prompt file, mode, log file]. It logs the brief it got (outside the worktree),
# then edits the worktree it runs in. "greet" writes a bug in round 1 and, once a judge's feedback_for_builder
# arrives, the fix; "workflow" also touches .github/; "env" prints its environment; "sleep", "fail" and "nothing" are
# the failures.
BUILDER = r"""
import json, os, sys, time
prompt, mode, log = sys.argv[1], sys.argv[2], sys.argv[3]
brief = json.load(open(prompt, encoding="utf-8"))
with open(log, "a", encoding="utf-8") as f:
    f.write(json.dumps({"cwd": os.getcwd(), "brief": brief}) + "\n")
feedback = " ".join(brief["feedback_for_builder"])
if mode in ("greet", "workflow"):
    if "use the name" in feedback:
        body = "def greet(name):\n    return f'Hello, {name}!'\n"
    else:
        body = "def greet(name):\n    return 'Hello'\n"
    open("greet.py", "w", encoding="utf-8").write(body)
    if mode == "workflow":
        os.makedirs(".github/workflows", exist_ok=True)
        open(".github/workflows/greet.yml", "w", encoding="utf-8").write("on: push\n")
    print("round", brief["round"], "wrote greet.py")
elif mode == "env":
    open("env.txt", "w").write("seen\n")
    print(json.dumps(dict(os.environ), sort_keys=True))
    print("allowed:", os.environ.get("ALLOWED_TOKEN"))
elif mode == "sleep":
    time.sleep(60)
elif mode == "fail":
    print("cannot build", file=sys.stderr)
    sys.exit(3)
elif mode == "nothing":
    print("nothing to do")
"""


def git(repo, *args: str) -> str:
    out = subprocess.run(["git", "-C", str(repo), *GIT_ID, *args], check=True, capture_output=True)
    return out.stdout.decode()


@pytest.fixture
def repo(tmp_path):
    path = tmp_path / "repo"
    path.mkdir()
    git(path, "init", "--quiet", "--initial-branch=main")
    (path / "README.md").write_text("# demo\n", encoding="utf-8")
    (path / ".gitignore").write_text("__pycache__/\n", encoding="utf-8")  # the gate's bytecode is not the change
    (path / "greet.py").write_text("def greet(name):\n    raise NotImplementedError\n", encoding="utf-8")
    git(path, "add", "--all")
    git(path, "commit", "--quiet", "-m", "start")
    return path


@pytest.fixture
def script(tmp_path):
    path = tmp_path / "tools" / "mock_builder.py"
    path.parent.mkdir()
    path.write_text(BUILDER, encoding="utf-8")
    return path


def command(script: Path, mode: str, log: Path) -> list[str]:
    return [sys.executable, "-I", str(script), "{prompt_file}", mode, str(log)]


def briefs(log: Path) -> list[dict]:
    return [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]


def worktrees(repo) -> int:
    return git(repo, "worktree", "list", "--porcelain").count("worktree ")


def branches(repo) -> list[str]:
    return git(repo, "branch", "--format=%(refname:short)").split()


def acceptance(request: NodeRequest):
    """A judge reading the real diff: FAIL with feedback until greet uses the name it is given."""
    if "Hello, {name}" in (request.artifact or ""):
        return judge_result("PASS", request)
    return judge_result(
        "FAIL",
        request,
        findings=[{"severity": "high", "file": "greet.py", "claim": "greet ignores its argument"}],
        feedback="greet must use the name it is given",
    )


def judges() -> Fake:
    return Fake({"acceptance": acceptance})


def gate(builder: CliBuilder) -> ScriptExecutor:
    """The deterministic gate, run for real in the builder's worktree: greet.py must import and greet."""
    check = "import sys; sys.path.insert(0, '.'); from greet import greet; assert greet('Ada').startswith('Hello')"
    return ScriptExecutor({"repo_gate": [sys.executable, "-I", "-c", check]}, cwd=builder.worktree)


def nodes(receipt: dict) -> list[str]:
    return [s["node"] for s in receipt["steps"]]


# --- The full loop ---------------------------------------------------------------------------------------------------


def test_two_rounds_fix_on_feedback_and_deliver_a_verified_commit_checkpointed_in_postgres(repo, script, tmp_path, pg_db):
    """Round 1: the builder writes a bug; real risk facts on the real paths pick base_panel; acceptance FAILs with
    feedback. Round 2: the builder reads that feedback_for_builder and fixes it; both judges PASS; the commit
    delivered holds exactly the reviewed diff, and the whole run is in PostgreSQL's schema loop."""
    log = tmp_path / "builder.log"
    published = []
    head_before = git(repo, "rev-parse", "main").strip()
    with CliBuilder(repo, "main", "loop/greet-1", command(script, "greet", log), publish=published.append) as b:
        j = judges()
        with PgCheckpointStore(pg_db) as store:
            receipt = run_graph(
                PR, store, Executors(b, j, gate(b)), b, run_id="greet-1", inputs={"brief": "greet by name"}
            )
            assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_pr")
            assert nodes(receipt) == ["build", "gate", "risk", "acceptance", "code_review", "base_panel"] * 2
            assert receipt["rounds"]["base_panel FAIL -> build"] == 1
            steps = store.steps("greet-1")
        risk = [s for s in steps if s.node_id == "risk"]
        assert [s.verdict for s in risk] == ["NO", "NO"]
        assert all(s.output["facts"]["touches.ci"] is False for s in risk)
        assert [s.output["changed_files"] for s in steps if s.node_id == "build"] == [["greet.py"], ["greet.py"]]
        assert [s.verdict for s in steps if s.node_id == "acceptance"] == ["FAIL", "PASS"]

        sent = briefs(log)
        assert [x["brief"]["round"] for x in sent] == [1, 2]
        assert sent[0]["brief"]["feedback_for_builder"] == []
        assert sent[1]["brief"]["feedback_for_builder"] == ["greet must use the name it is given"]
        assert sent[1]["brief"]["feedback"][0]["findings"][0]["claim"] == "greet ignores its argument"
        assert sent[0]["brief"]["task"] == {"brief": "greet by name"}
        assert Path(sent[0]["cwd"]).resolve() == Path(b.worktree).resolve()
        assert not any(x["judge"] == "code_review" for x in sent[1]["brief"]["feedback"])  # passed: nothing from it
        assert all("Hello, {name}" in r.artifact for r in j.requests if r.round_num == 2)

        delivered = b.deliver(receipt)
        worktree = b.worktree
    # The commit, on the kept branch, holds the reviewed diff byte for byte.
    assert published == [delivered]
    assert delivered.reviewed_diff_sha256 == receipt["reviewed_diff_sha256"]
    assert delivered.receipt_sha256 == receipt["receipt_sha256"]
    assert delivered.changed_files == ("greet.py",)
    assert git(repo, "rev-parse", "loop/greet-1").strip() == delivered.commit
    assert git(repo, "rev-parse", "main").strip() == head_before  # the source branch is untouched
    diff = subprocess.run(
        ["git", "-C", str(repo), "diff", "--no-ext-diff", "--no-renames", "--no-color", "--binary", "--full-index",
         delivered.base, delivered.commit, "--"],
        check=True, capture_output=True,
    ).stdout
    assert hashlib.sha256(diff).hexdigest() == receipt["reviewed_diff_sha256"]
    assert git(repo, "show", f"{delivered.commit}:greet.py") == FIXED
    message = git(repo, "log", "-1", "--format=%B", delivered.commit)
    assert f"Reviewed-Diff-SHA256: {receipt['reviewed_diff_sha256']}" in message
    assert f"Receipt-SHA256: {receipt['receipt_sha256']}" in message
    assert git(repo, "log", "-1", "--format=%an <%ae>", delivered.commit).strip() == (
        "loop-engine <loop-engine@users.noreply.github.com>"
    )
    assert git(repo, "remote").strip() == ""  # nothing to push to, and nothing pushed
    # The worktree is gone; the branch with the delivered commit stays.
    assert not os.path.exists(worktree) and worktrees(repo) == 1
    assert "loop/greet-1" in branches(repo)
    # PostgreSQL holds the whole two-round run.
    with psycopg.connect(pg_db, autocommit=True) as con:
        run = con.execute("SELECT status, receipt_sha256, receipt FROM loop.runs WHERE run_id = 'greet-1'").fetchone()
        count = con.execute("SELECT count(*) FROM loop.steps WHERE run_id = 'greet-1'").fetchone()[0]
    assert (run[0], run[1], run[2]) == ("DELIVERED", receipt["receipt_sha256"], receipt)
    assert count == 12


def test_a_change_to_ci_routes_to_the_full_panel_from_the_real_paths(repo, script, tmp_path):
    log = tmp_path / "builder.log"
    with CliBuilder(repo, "main", "loop/ci-1", command(script, "workflow", log)) as b:
        j = judges()
        receipt = run_graph(PR, CheckpointStore(), Executors(b, j, gate(b)), b, run_id="ci-1")
    assert receipt["status"] == "DELIVERED"
    assert "full_panel" in nodes(receipt) and "base_panel" not in nodes(receipt)
    assert j.calls["security"] == 2  # both rounds, as the diff touches .github/
    assert branches(repo) == ["main"]  # not delivered: the branch went with the worktree


# --- Refusals and failures, all fail-closed --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "branch",
    ["", "-x", "--upload-pack=evil", "a..b", "a b", "a;rm -rf /", "$(id)", "`id`", "a/", "a.lock", "a//b", "a@{1}",
     "a\nb", "a|b", "~a", "a:b"],
)
def test_a_bad_branch_name_is_refused(repo, script, tmp_path, branch):
    with pytest.raises(BuilderError, match="branch"):
        CliBuilder(repo, "main", branch, command(script, "greet", tmp_path / "log"))
    assert worktrees(repo) == 1


@pytest.mark.parametrize("base", ["", "-x", "--output=x", "main..HEAD", "main;ls", "$(id)", "main^{tree}"])
def test_a_bad_base_ref_is_refused(repo, script, tmp_path, base):
    with pytest.raises(BuilderError, match="base_ref"):
        CliBuilder(repo, base, "loop/ok", command(script, "greet", tmp_path / "log"))


def test_a_missing_base_an_existing_branch_or_a_shell_line_is_refused(repo, script, tmp_path):
    with pytest.raises(BuilderError, match="does not name a commit"):
        CliBuilder(repo, "no-such-branch", "loop/ok", command(script, "greet", tmp_path / "log")).open()
    git(repo, "branch", "taken")
    with pytest.raises(BuilderError, match="already exists"):
        CliBuilder(repo, "main", "taken", command(script, "greet", tmp_path / "log")).open()
    with pytest.raises(BuilderError, match="not a shell line"):
        CliBuilder(repo, "main", "loop/ok", f"python {script} x")  # type: ignore[arg-type]
    with pytest.raises(BuilderError, match="variable names"):
        CliBuilder(repo, "main", "loop/ok", ["true"], env_allow=["A=B"])
    assert worktrees(repo) == 1 and sorted(branches(repo)) == ["main", "taken"]


def test_a_timeout_is_fail_closed_and_kills_the_builder(repo, script, tmp_path):
    with CliBuilder(repo, "main", "loop/slow", command(script, "sleep", tmp_path / "log"), timeout=1) as b:
        store = CheckpointStore()
        started = time.monotonic()
        receipt = run_graph(PR, store, Executors(b, judges(), gate(b)), b, run_id="slow")
        assert time.monotonic() - started < 30
        scratch = os.path.dirname(b.worktree)
    assert (receipt["status"], receipt["error"]) == ("FAILED", "worker 'build' ended timeout")
    tried = store.steps("slow")
    assert [(s.node_id, s.status) for s in tried] == [("build", "timeout")]
    assert "ran past 1 seconds" in tried[0].output["error"]
    assert not os.path.exists(scratch) and worktrees(repo) == 1 and branches(repo) == ["main"]


@pytest.mark.parametrize(
    ("mode", "status", "error"),
    [("fail", "crash", "the builder exited 3"), ("nothing", "malformed", "the builder changed nothing")],
)
def test_a_failed_or_empty_build_is_fail_closed(repo, script, tmp_path, mode, status, error):
    j = judges()
    with CliBuilder(repo, "main", "loop/bad", command(script, mode, tmp_path / "log")) as b:
        store = CheckpointStore()
        receipt = run_graph(PR, store, Executors(b, j, gate(b)), b, run_id="bad")
    assert receipt["status"] == "FAILED" and j.total() == 0
    tried = store.steps("bad")
    assert [(s.node_id, s.status, s.output["error"]) for s in tried] == [("build", status, error)]
    if mode == "fail":
        assert tried[0].output["stderr_tail"].strip() == "cannot build"
    assert worktrees(repo) == 1 and branches(repo) == ["main"]


def test_secrets_are_scrubbed_from_the_builders_environment_and_never_echoed(repo, script, tmp_path):
    environ = {
        "PATH": os.environ["PATH"],
        "HOME": str(tmp_path),
        "GITHUB_TOKEN": "ghp_" + "A" * 36,
        "LOOP_ENGINE_OMNIROUTE_API_KEY": "sk-omniroute-not-for-builders",
        "LOOP_ENGINE_PG_DSN": "host=db user=loop",
        "AWS_SECRET_ACCESS_KEY": "aws-secret-value-1234",
        "ALLOWED_TOKEN": "allowed-builder-credential-42",
    }
    store = CheckpointStore()
    with CliBuilder(
        repo, "main", "loop/env", command(script, "env", tmp_path / "log"), environ=environ, env_allow=["ALLOWED_TOKEN"]
    ) as b:
        receipt = run_graph(PR, store, Executors(b, judges(), gate(b)), b, run_id="env")
    build = next(s for s in store.steps("env") if s.node_id == "build")
    printed = build.output["stdout_tail"]
    seen = json.loads(printed.splitlines()[0])
    assert "GITHUB_TOKEN" not in seen and "LOOP_ENGINE_OMNIROUTE_API_KEY" not in seen
    assert "LOOP_ENGINE_PG_DSN" not in seen and "AWS_SECRET_ACCESS_KEY" not in seen
    assert seen["ALLOWED_TOKEN"] == "[redacted]"  # passed by name, and still never echoed back
    assert set(seen) <= {"PATH", "HOME", "ALLOWED_TOKEN", "GIT_TERMINAL_PROMPT", "LOOP_ENGINE_RUN_ID",
                         "LOOP_ENGINE_NODE", "LOOP_ENGINE_ROUND", "LOOP_ENGINE_PROMPT_FILE", "__CF_USER_TEXT_ENCODING",
                         "LC_CTYPE", "PYTHONHASHSEED"}
    assert "allowed: [redacted]" in printed
    everything = json.dumps(receipt) + json.dumps([s.output for s in store.steps("env")]) + json.dumps(
        store.events("env")
    )
    for value in environ.values():
        if value not in (environ["PATH"], environ["HOME"]):
            assert value not in everything


def test_inputs_are_data_never_shell(repo, script, tmp_path):
    """A brief full of shell metacharacters reaches the builder in its prompt file and runs nothing."""
    log, marker = tmp_path / "log", tmp_path / "pwned"
    hostile = f"x'; touch {marker}; echo \"$(touch {marker})\" `touch {marker}` | touch {marker} &&"
    with CliBuilder(repo, "main", "loop/inj", command(script, "greet", log)) as b:
        run_graph(PR, CheckpointStore(), Executors(b, judges(), gate(b)), b, run_id="inj", inputs={"brief": hostile})
        prompt = briefs(log)[0]
    assert prompt["brief"]["task"]["brief"] == hostile
    assert not marker.exists()


def test_the_worktree_is_removed_even_when_the_run_raises(repo, script, tmp_path):
    with pytest.raises(RuntimeError, match="controller died"):
        with CliBuilder(repo, "main", "loop/boom", command(script, "greet", tmp_path / "log")) as b:
            scratch = os.path.dirname(b.worktree)
            b.execute(NodeRequest(run_id="r", node_id="build", kind="worker", round_num=1))
            raise RuntimeError("controller died")
    assert not os.path.exists(scratch) and worktrees(repo) == 1 and branches(repo) == ["main"]


def test_deliver_refuses_anything_but_the_reviewed_change(repo, script, tmp_path):
    with CliBuilder(repo, "main", "loop/guard", command(script, "greet", tmp_path / "log")) as b:
        receipt = run_graph(PR, CheckpointStore(), Executors(b, judges(), gate(b)), b, run_id="guard")
        assert receipt["status"] == "DELIVERED"
        with pytest.raises(BuilderError, match="only a DELIVERED"):
            b.deliver({**receipt, "status": "ABORTED"})
        with pytest.raises(BuilderError, match="sha256 does not match"):
            b.deliver({**receipt, "reviewed_diff_sha256": "0" * 64})
        Path(b.worktree, "greet.py").write_text("def greet(name):\n    return 'changed after review'\n")
        with pytest.raises(BuilderError, match="not the one the judges reviewed"):
            b.deliver(receipt)
        assert git(repo, "rev-parse", "loop/guard").strip() == git(repo, "rev-parse", "main").strip()
        assert b.delivered is None
    assert branches(repo) == ["main"]


def test_a_builder_refuses_other_node_kinds(repo, script, tmp_path):
    with CliBuilder(repo, "main", "loop/kind", command(script, "greet", tmp_path / "log")) as b:
        result = b.execute(NodeRequest(run_id="r", node_id="j", kind="judge", round_num=1))
    assert (result.status, result.verdict) == ("crash", "BLOCKED")


def test_a_short_allowlisted_value_is_passed_but_not_redacted(repo, script, tmp_path):
    """As providers.redact takes them, values under 4 characters are not secrets: redacting every '1' would garble
    the output. Every longer allowlisted value is redacted."""
    environ = {"PATH": os.environ["PATH"], "HOME": str(tmp_path), "ALLOWED_TOKEN": "abcd", "CI": "1"}
    with CliBuilder(
        repo, "main", "loop/short", command(script, "env", tmp_path / "log"), environ=environ,
        env_allow=["ALLOWED_TOKEN", "CI"],
    ) as b:
        assert b.redaction_values() == ("abcd",)
        result = b.execute(NodeRequest(run_id="r", node_id="build", kind="worker", round_num=1))
    seen = json.loads(result.output["stdout_tail"].splitlines()[0])
    assert (seen["CI"], seen["ALLOWED_TOKEN"]) == ("1", "[redacted]")
