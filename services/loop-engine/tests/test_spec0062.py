"""Spec 0062, the G9 closing slice, on SQLite and PostgreSQL 16 (conftest's `pg_db`) where a store is touched: the
starter seed gives every agent a bundled graph names a primary model, so check_live_graph finds nothing on a seeded
workbench (SEED-AGENT-SPECS); the capability graph's assignment ranks agents by skills AND reliability, read from the
runs' and steps' history with the neutral prior 0.5 (RT-CAPABILITY-GRAPH); and two runs that are both running exchange
a message through the send_message and read_messages checks, the receiving run observing it while it runs and its
timeline holding a metadata-only acknowledgement (RT-COMMUNICATION).
"""

import contextlib
import json
import time

import pytest

from conftest import GRAPHS, minimal, worker

from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import Dispatcher
from loop_engine.operational import LOW_RELIABILITY, OpsContext, OpsExecutor, agent_reliability, rank_agents
from loop_engine.providers import NodeRequest, StaticArtifact, StubExecutor
from loop_engine.runner import Executors
from loop_engine.starter_seed import seed_pg, seed_sqlite
from loop_engine.work_store import SqliteWorkStore
from loop_engine.workbench import SqliteWorkbenchStore
from loop_engine.workbench_live import check_live_graph


@pytest.fixture(params=["sqlite", "pg"])
def stores(request, tmp_path):
    if request.param == "sqlite":
        paths = {k: str(tmp_path / f"{k}.sqlite") for k in ("runs", "work", "bench")}
        return {"kind": "sqlite", "runs": lambda: CheckpointStore(paths["runs"]),
                "work": lambda: SqliteWorkStore(paths["work"]), "bench": lambda: SqliteWorkbenchStore(paths["bench"]),
                "bench_path": paths["bench"]}
    from loop_engine.pg_checkpoint import PgCheckpointStore, PgWorkbenchStore, PgWorkStore

    dsn = request.getfixturevalue("pg_db")
    return {"kind": "pg", "dsn": dsn, "runs": lambda: PgCheckpointStore(dsn), "work": lambda: PgWorkStore(dsn),
            "bench": lambda: PgWorkbenchStore(dsn)}


# --- SEED-AGENT-SPECS -------------------------------------------------------------------------------------------------


def _seed(stores):
    if stores["kind"] == "sqlite":
        return seed_sqlite(stores["bench_path"])
    return seed_pg(stores["dsn"], "TEST_DSN")


def test_every_bundled_graph_passes_check_live_graph_on_a_seeded_workbench(stores):
    _seed(stores)
    with contextlib.closing(stores["bench"]()) as store:
        model = store.get_model("claude-subscription")
        assert model is not None and model["provider_id"] == "anthropic-acpx"
        assert store.get_provider("anthropic-acpx")["enabled"] is False  # nothing is called until an admin turns it on
        errors = {path.name: check_live_graph(json.loads(path.read_text(encoding="utf-8")), store) for path in GRAPHS}
    assert len(errors) == 19
    assert errors == {name: [] for name in errors}  # 0 errors: serve answers 200, never 422, for a seeded graph


def test_an_unseeded_workbench_still_names_each_missing_agent():
    store = SqliteWorkbenchStore(":memory:")
    data = json.loads(next(p for p in GRAPHS if p.name == "pr-review-loop.json").read_text(encoding="utf-8"))
    assert any("no workbench agent 'reviewer'" in e for e in check_live_graph(data, store))


# --- RT-CAPABILITY-GRAPH ------------------------------------------------------------------------------------------------


def test_reliability_is_the_laplace_estimate_with_a_neutral_prior():
    assert agent_reliability(None) == 0.5 and agent_reliability({"ok": 0, "outcomes": 0}) == 0.5
    assert agent_reliability({"ok": 4, "outcomes": 4}) == pytest.approx(5 / 6)
    assert agent_reliability({"ok": 0, "outcomes": 4}) == pytest.approx(1 / 6)
    assert agent_reliability({"ok": 0, "outcomes": 4}) < LOW_RELIABILITY


def test_rank_agents_by_skills_then_reliability_and_a_poor_record_last():
    agents = {"alpha": {"python"}, "beta": {"python"}, "gamma": {"python", "sql"}, "delta": {"rust"}}
    # Equal skills, no history: the neutral prior ties, and the id decides.
    assert [r["agent_id"] for r in rank_agents(agents, ["python"], [], {})] == ["alpha", "beta", "gamma"]
    # Equal skills: the more reliable wins the tie.
    record = {"beta": {"ok": 5, "outcomes": 5}, "alpha": {"ok": 1, "outcomes": 2}}
    assert [r["agent_id"] for r in rank_agents(agents, ["python"], [], record)][:2] == ["beta", "alpha"]
    # Skills first: gamma covers the role label too.
    assert rank_agents(agents, ["python"], ["sql"], record)[0]["agent_id"] == "gamma"
    # A poor record (reliability below LOW_RELIABILITY over enough outcomes) is deprioritized, skills or not.
    poor = {"gamma": {"ok": 0, "outcomes": 6}}
    ranked = rank_agents(agents, ["python"], ["sql"], poor)
    assert [r["agent_id"] for r in ranked] == ["alpha", "beta", "gamma"] and ranked[-1]["deprioritized"]
    # Too few outcomes to judge: no penalty.
    assert rank_agents(agents, ["python"], ["sql"], {"gamma": {"ok": 0, "outcomes": 2}})[0]["agent_id"] == "gamma"


def _bench_agents(stores, ids):
    with contextlib.closing(stores["bench"]()) as store:
        store.upsert_provider({"provider_id": "gw", "display_name": "GW", "kind": "openai_compatible",
                               "base_url": "http://127.0.0.1:9/v1"})
        store.upsert_model({"model_id": "m-live", "provider_id": "gw", "display_name": "M"})
        for agent_id in ids:
            store.upsert_agent({"agent_id": agent_id, "display_name": agent_id.title(), "primary_model": "m-live",
                                "skills": ["python"]})


def _history(stores, agent_id, ok, failed):
    """Past runs started for `agent_id`, each ended, and one step each naming it, as loop.runs and loop.steps hold."""
    with contextlib.closing(stores["runs"]()) as store:
        for i, good in enumerate([True] * ok + [False] * failed):
            run_id = f"hist-{agent_id}-{i}"
            store.create_run(run_id, "pr-review-loop/v1", "0" * 64, {"assignee_agent_id": agent_id}, dry_run=False)
            store.record_step(run_id, 0, "implement", 1, "ok" if good else "crash", None, {"agent": agent_id},
                              "1" * 64)
            store.set_run_status(run_id, "DELIVERED" if good else "FAILED", "done" if good else "stop")


def _assign(stores, labels):
    context = OpsContext(store_factory=stores["runs"], workbench_factory=stores["bench"])
    return OpsExecutor(StubExecutor(), context, dry_run=True)._assignment({"id": "t", "labels": labels})


def test_assignment_reads_the_history_and_the_more_reliable_agent_wins_the_tie(stores):
    _bench_agents(stores, ["alpha", "beta"])
    first = _assign(stores, ["cap:python"])
    assert first["assignee_agent_id"] == "alpha" and first["agent_reliability"] == "0.5000"  # no history: the prior
    _history(stores, "alpha", ok=1, failed=2)
    _history(stores, "beta", ok=3, failed=0)
    chosen = _assign(stores, ["cap:python"])
    assert chosen["assignee_agent_id"] == "beta" and chosen["agent_selection"] == "capabilities"
    assert chosen["agent_reliability"] == f"{(6 + 1) / (6 + 2):.4f}"  # 3 runs and 3 steps, all ok


def test_assignment_deprioritizes_an_agent_with_a_poor_record_even_with_more_skills(stores):
    _bench_agents(stores, ["alpha", "beta"])
    with contextlib.closing(stores["bench"]()) as store:
        store.upsert_agent({"agent_id": "beta", "skills": ["python", "sql"]}, mode="update")
    assert _assign(stores, ["cap:python", "role:sql"])["assignee_agent_id"] == "beta"
    _history(stores, "beta", ok=0, failed=3)
    chosen = _assign(stores, ["cap:python", "role:sql"])
    assert chosen["assignee_agent_id"] == "alpha" and chosen["agent_reliability"] == "0.5000"


# --- RT-COMMUNICATION ---------------------------------------------------------------------------------------------------

LISTENER = minimal(
    [worker("w"), {"id": "inbox", "kind": "script", "check": "read_messages"},
     {"id": "heard", "kind": "deliver", "action": "heard"}, {"id": "deaf", "kind": "abort", "reason": "nothing_heard"}],
    [{"from": "w", "to": "inbox"}, {"from": "inbox", "on": "PASS", "to": "heard"},
     {"from": "inbox", "on": "OTHERWISE", "to": "deaf"}],
)
TALKER = minimal(
    [worker("w"), {"id": "tell", "kind": "script", "check": "send_message"},
     {"id": "told", "kind": "deliver", "action": "told"}, {"id": "mute", "kind": "abort", "reason": "not_sent"}],
    [{"from": "w", "to": "tell"}, {"from": "tell", "on": "PASS", "to": "told"},
     {"from": "tell", "on": "OTHERWISE", "to": "mute"}],
)


class _Probe:
    """A live stub that notes when the listener's worker is done (its next step is read_messages) and, when the
    talker's worker runs, the listener's status: the proof both runs were going when the message passed."""

    def __init__(self, stores, notes):
        self.stores, self.notes = stores, notes

    def execute(self, request):
        if request.kind == "worker" and request.run_id == "listener":
            self.notes["listener_worked"] = True
        if request.kind == "worker" and request.run_id == "talker":
            with contextlib.closing(self.stores["runs"]()) as store:
                self.notes["listener_when_talker_ran"] = store.get_run("listener").status
        return StubExecutor().execute(request)


def _graphs(tmp_path):
    folder = tmp_path / "graphs"
    folder.mkdir(exist_ok=True)
    for name, data in (("listener.json", {**LISTENER, "graph": "listener/v1"}),
                       ("talker.json", {**TALKER, "graph": "talker/v1"})):
        (folder / name).write_text(json.dumps(data), encoding="utf-8")
    return folder


def test_two_running_runs_exchange_a_message_while_both_run(stores, tmp_path):
    notes: dict = {}

    def bindings(data, run_id):
        ex = _Probe(stores, notes)
        return Executors(ex, ex, ex), StaticArtifact(())

    d = Dispatcher(stores["runs"], _graphs(tmp_path), 4, live=bindings, quiet=True, work_factory=stores["work"])
    d.start({"graph": "listener.json", "run_id": "listener", "dry_run": False,
             "inputs": {"message_channel": "review", "wait_seconds": "30"}})
    deadline = time.monotonic() + 20
    while "listener_worked" not in notes:  # then the listener is in, or entering, its read_messages wait
        assert time.monotonic() < deadline
        time.sleep(0.05)
    time.sleep(0.5)
    d.start({"graph": "talker.json", "run_id": "talker", "dry_run": False,
             "inputs": {"peer_run_id": "listener", "message_channel": "review", "message_type": "finding",
                        "message": "The diff touches the schema: check the migration."}})
    d.join(60)
    assert notes["listener_when_talker_ran"] == "RUNNING"
    with contextlib.closing(stores["runs"]()) as store:
        talker, listener = store.get_run("talker"), store.get_run("listener")
        assert talker.status == "DELIVERED" and talker.final_node == "told"
        assert listener.status == "DELIVERED" and listener.final_node == "heard"
        tell = next(s for s in store.steps("talker") if s.node_id == "tell")
        inbox = next(s for s in store.steps("listener") if s.node_id == "inbox")
        assert tell.verdict == "PASS" and tell.output["peer_status"] == "RUNNING" and tell.output["created"] is True
        assert inbox.verdict == "PASS" and inbox.output["received"] == 1
        seen = inbox.output["messages"][0]
        assert seen == {"message_id": tell.output["message_id"], "from_run_id": "talker", "from_agent": None,
                        "message_type": "finding"}
        assert "payload" not in json.dumps(inbox.output) and "migration" not in json.dumps(inbox.output)
        # The message, sent before the listener's step settled (it observed it while running), and acknowledged.
        message = store.get_agent_message(tell.output["message_id"])
        assert message["acked_at"] is not None and message["payload"]["body"].startswith("The diff touches")
        # Metadata-only timeline guarantee: raw message body must never leak into run events
        for rid in ("live-sender", "live-receiver"):
            for ev in store.events(rid):
                if ev["event_type"] == "agent_message":
                    assert "The diff touches" not in str(ev.get("payload"))
        timeline = [e for e in store.events("listener") if e["kind"] == "agent_message"]
        assert [e["body"]["direction"] for e in timeline] == ["in", "ack"]
        ack = timeline[-1]["body"]
        assert set(ack) == {"direction", "message_id", "channel", "from_run_id", "to_run_id"}  # metadata only
        assert ack["from_run_id"] == "talker" and ack["to_run_id"] == "listener" and ack["channel"] == "review"


def test_a_message_never_goes_to_a_run_that_has_ended(stores, tmp_path):
    with contextlib.closing(stores["runs"]()) as store:
        store.create_run("ended", "x/v1", "0" * 64, {}, dry_run=False)
        store.set_run_status("ended", "DELIVERED", "done")
        store.create_run("sender", "x/v1", "0" * 64, {}, dry_run=False)
    ops = OpsExecutor(StubExecutor(), OpsContext(store_factory=stores["runs"]), dry_run=False)
    request = NodeRequest(run_id="sender", node_id="tell", kind="script", round_num=1, check="send_message",
                          inputs={"peer_run_id": "ended"})
    result = ops.execute(request)
    assert result.verdict == "FAIL" and result.output["peer_status"] == "DELIVERED"
    with contextlib.closing(stores["runs"]()) as store:
        assert store.agent_messages("ended") == []
    read = ops.execute(NodeRequest(run_id="sender", node_id="inbox", kind="script", round_num=1,
                                   check="read_messages", inputs={"wait_seconds": "0"}))
    assert read.verdict == "FAIL" and read.output["received"] == 0
    dry = OpsExecutor(StubExecutor(), OpsContext(store_factory=stores["runs"]), dry_run=True)
    with contextlib.closing(stores["runs"]()) as store:
        store.create_run("peer", "x/v1", "0" * 64, {}, dry_run=False)
    out = dry.execute(NodeRequest(run_id="sender", node_id="tell", kind="script", round_num=1, check="send_message",
                                  inputs={"peer_run_id": "peer"}))
    assert out.verdict == "PASS" and out.output["would_send"] is True and "message_id" not in out.output
