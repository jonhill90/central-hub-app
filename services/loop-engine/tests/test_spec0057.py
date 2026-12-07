"""Spec 0057: graph evolution, the composer and the new loops, on SQLite and PostgreSQL 16 (conftest's `pg_db`) where a
store is touched: G-Evolve's validated, counterfactually replayed candidate graph on its /work ticket (RT-GRAPH-EVOLVE);
versioned ontology apply and rollback (RT-ONTOLOGY-EVOLVE); an embedding producer on RAG ingest and search
(RT-EMBEDDINGS); typed messages between runs (RT-COMMUNICATION); the Loop Composer (RT-LOOP-COMPOSER); and
provenance-loop, hook-loop and zeroshot-loop with their checks (RT-NEW-LOOPS). No test reaches beyond loopback.
"""

import contextlib
import json
import subprocess
import threading

import pytest

from conftest import SERVICE, starter
from test_spec0048 import GAPS, _raw_facts, _telemetry, dispatcher, outputs, run_to_stop, stores  # noqa: F401
from test_spec0056_runtime import _http

from loop_engine.api import make_server
from loop_engine.checkpoint import CheckpointError, CheckpointStore, OntologyVersionError
from loop_engine.composer import ComposeError, compose, format_graph, pr_draft, submit_pr, topology_fixture, write_graph
from loop_engine.embeddings import EmbeddingError, HashingEmbeddingProducer, HttpEmbeddingProducer, producer_from_env
from loop_engine.graph_evolve import bump_id, candidate_graph, check_candidate, counterfactual
from loop_engine.ontology import source_sha256
from loop_engine.ontology_evolve import (OntologyInvalid, apply_version, base_document, document_sha256, in_force,
                                         propose, proposed_version, rollback_version, validate_document)
from loop_engine.operational import OpsContext, OpsExecutor, ontology_gaps, ontology_patch
from loop_engine.providers import NodeRequest, StaticArtifact, StubExecutor
from loop_engine.rag_chunker import chunk_document
from loop_engine.rag_store import SqliteRagStore
from loop_engine.runner import Executors, run_graph, sha256_hex
from loop_engine.validator import validate_file, validate_graph
from loop_engine.workbench_chat import ProviderAnswer

NEW_LOOPS = ("provenance-loop", "hook-loop", "zeroshot-loop")


# --- RT-GRAPH-EVOLVE -------------------------------------------------------------------------------------------------------


def test_a_candidate_graph_bumps_its_version_and_only_the_bounded_changes_its_findings_ask_for():
    data = starter("research-synthesize-loop")
    candidate, changes = candidate_graph(data, [{"finding": "excessive_rounds"},
                                                {"finding": "noisy_judge", "value": "fidelity_check"}])
    assert candidate["graph"] == "research-synthesize-loop/v2" and bump_id("x/v999") == "x/v999"
    assert check_candidate(candidate) == [] and data["graph"] == "research-synthesize-loop/v1"  # the baseline untouched
    before = [e.get("max_rounds") for e in data["edges"]]
    assert [e.get("max_rounds") for e in candidate["edges"]] == [b + 1 if b else b for b in before]
    judge = next(n for n in candidate["nodes"] if n["id"] == "fidelity_check")
    assert "explicit checklist" in judge["description"] and any("checklist" in c for c in changes)
    assert candidate_graph(data, [{"finding": "unstable"}]) == (None, [])  # nothing structural to change


def test_an_invalid_candidate_is_refused_by_every_v01_to_v08_rule():
    data = starter("pr-review-loop")
    loop = json.loads(json.dumps(data))
    for edge in loop["edges"]:
        edge.pop("max_rounds", None)
        edge.pop("on_exhausted", None)
    assert "V05" in {e["code"] for e in check_candidate(loop)}  # an unbounded cycle (and an exhausted route gone)
    leaked = {**data, "description": "token sk-" + "a" * 30}
    assert "V08" in {e["code"] for e in check_candidate(leaked)}
    assert {e["code"] for e in check_candidate({"format": "nope"})} >= {"V01"}


def _recorded(data, verdicts, run_id):
    """A recorded run of `data` whose judges answer from `verdicts` (a list per judge, in order)."""
    class Scripted:
        def __init__(self):
            self.used = {}

        def execute(self, request):
            queue = verdicts.get(request.node_id)
            if request.kind == "judge" and queue:
                i = self.used.get(request.node_id, 0)
                self.used[request.node_id] = i + 1
                v = queue[min(i, len(queue) - 1)]
                return StubExecutor().execute(request).__class__("ok", v, {
                    "verdict": v, "findings": [], "feedback_for_builder": "", "judge": request.criteria,
                    "reviewed_diff_sha256": request.reviewed_diff_sha256})
            return StubExecutor().execute(request)

    store = CheckpointStore()
    ex = Scripted()
    run_graph(data, store, Executors(ex, ex, ex), StaticArtifact(()), run_id=run_id)
    return store.get_run(run_id), store.steps(run_id)


def test_the_counterfactual_replays_recorded_verdicts_through_the_real_runner_with_no_side_effect():
    data = starter("research-synthesize-loop")
    judge = next(n["id"] for n in data["nodes"] if n["kind"] == "judge" and n["id"] == "fidelity_check")
    delivered = _recorded(data, {judge: ["FAIL", "PASS"]}, "ok-run")
    exhausted = _recorded(data, {judge: ["FAIL", "FAIL", "FAIL", "PASS"]}, "stuck-run")
    assert delivered[0].status == "DELIVERED" and exhausted[0].status != "DELIVERED"
    candidate, _ = candidate_graph(data, [{"finding": "excessive_rounds"}])
    out = counterfactual(candidate, [delivered, exhausted])
    assert out["runs_replayed"] == 2 and out["regressions"] == 0 and out["baseline_delivered"] == 1
    by_run = {r["run_id"]: r for r in out["runs"]}
    assert by_run["ok-run"]["change"] == "unchanged"
    # The stuck run never recorded a verdict past its bound: the extra round repeats its last FAIL (extrapolated),
    # so the replay claims no improvement it did not see.
    assert by_run["stuck-run"]["change"] == "unchanged" and judge in by_run["stuck-run"]["extrapolated"]
    assert out["candidate_delivered"] == 1 and out["extrapolated_runs"] == 1
    tighter = json.loads(json.dumps(data))
    for edge in tighter["edges"]:
        if edge.get("max_rounds"):
            edge["max_rounds"] = 1
    late = _recorded(data, {judge: ["FAIL", "FAIL", "PASS"]}, "late-run")  # delivered on its last round
    assert late[0].status == "DELIVERED"
    regressed = counterfactual({**tighter, "graph": "research-synthesize-loop/v2"}, [late])
    assert regressed["regressions"] == 1 and regressed["runs"][0]["change"] == "regressed"
    assert "in-memory" in out["side_effects"]


def test_graph_evolve_emits_validates_replays_and_attaches_its_candidate_to_the_work_ticket(stores):
    _telemetry(stores)
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "graph-evolve.json", "run_id": "evo-57", "dry_run": False})
    assert (run.status, run.final_node) == ("DELIVERED", "recommended")
    out = outputs(d, "evo-57")
    made = out["synthesize_candidate"]
    assert made["count"] == 1 and made["invalid"] == [] and made["rules"] == "V01-V08"
    cand = made["candidates"][0]
    assert (cand["graph_id"], cand["candidate_graph_id"], cand["valid"]) == (
        "research-synthesize-loop/v1", "research-synthesize-loop/v2", True)
    assert validate_graph(cand["candidate"]) == [] and cand["candidate_sha256"] == sha256_hex(cand["candidate"])
    replay = out["counterfactual_replay"]["replays"][0]
    assert replay["runs_replayed"] == 6 and replay["regressions"] == 0  # three noisy runs and three crashed ones
    assert replay["baseline_delivered"] == 3 and replay["candidate_delivered"] == 3
    receipt = out["record_recommendation"]
    assert receipt["attached"] is True and receipt["candidates"] == [cand["candidate_sha256"]]
    with stores["work"]() as board:
        task = board.get_task(receipt["task_id"])
        comments = [e["body"] for e in board.task_detail(receipt["task_id"])["events"] if e["kind"] == "comment"]
    fenced = task["description"].split("```json\n", 1)[1].split("\n```", 1)[0]
    assert json.loads(fenced) == cand["candidate"]  # the candidate graph itself, on the ticket
    attachment = json.loads(comments[-1])
    assert attachment["format"] == "loop-engine-graph-candidate/v1" and attachment["evolve_run_id"] == "evo-57"
    assert attachment["candidates"][0]["validation"] == {"rules": "V01-V08", "valid": True, "errors": []}
    assert attachment["candidates"][0]["counterfactual"]["regressions"] == 0
    with d.store_factory() as store:
        assert [e["effect_kind"] for e in store.effects("evo-57")] == ["task_created"]
    assert not (SERVICE / "graphs" / "research-synthesize-loop.v2.json").exists()  # no graph file is written


def test_an_invalid_candidate_aborts_graph_evolve_before_anything_is_recorded(stores):
    _telemetry(stores)
    d = dispatcher(stores)
    bad = starter("research-synthesize-loop")
    bad["graph"] = "research-synthesize-loop/v2"
    bad["entry"] = "nowhere"
    run = run_to_stop(d, start={"graph": "graph-evolve.json", "run_id": "evo-bad", "dry_run": False,
                                "inputs": {"candidate": json.dumps(bad)}})
    assert (run.status, run.final_node) == ("ABORTED", "candidate_invalid")
    made = outputs(d, "evo-bad")["synthesize_candidate"]
    assert made["invalid"] == ["research-synthesize-loop/v2"] and made["candidates"][0]["errors"][0]["code"] == "V02"
    with stores["work"]() as board:
        assert board.list_tasks()["total"] == 0
    good = starter("research-synthesize-loop")
    good["graph"] = "research-synthesize-loop/v3"
    run = run_to_stop(d, start={"graph": "graph-evolve.json", "run_id": "evo-given", "dry_run": False,
                                "inputs": {"candidate": json.dumps(good)}})
    assert run.final_node == "recommended"  # a drafted candidate that is valid and loses no delivered run


# --- RT-ONTOLOGY-EVOLVE ----------------------------------------------------------------------------------------------------


def _patch():
    return ontology_patch(ontology_gaps([{"subject": s, "predicate": p, "object": o} for s, p, o in GAPS], 2))


def test_a_proposed_document_is_validated_as_a_backward_compatible_successor():
    version = proposed_version(_patch(), base_document(), source_sha256())
    doc = version["document"]
    assert version["version"] == "2.1" and version["base_sha256"] == source_sha256()
    assert validate_document(doc, base_document()) == [] and document_sha256(base_document()) == source_sha256()
    assert {k["kind"] for k in doc["entity_kinds"]} >= {"queue", "svc"}
    removed = json.loads(json.dumps(doc))
    removed["predicates"] = [p for p in removed["predicates"] if p["predicate"] != "status"]
    narrowed = json.loads(json.dumps(doc))
    next(p for p in narrowed["predicates"] if p["predicate"] == "runs_on")["domain"] = ["svc"]
    single = json.loads(json.dumps(doc))
    next(p for p in single["predicates"] if p["predicate"] == "monitors")["single_valued"] = True
    for bad, words in ((removed, "removed or renamed"), (narrowed, "lost a domain kind"),
                       (single, "single-valued"), ({**doc, "version": "2.0"}, "not above"),
                       ({**doc, "trust_grades": []}, "trust_grades changed")):
        assert any(words in p for p in validate_document(bad, base_document())), words
    with pytest.raises(OntologyInvalid):
        proposed_version({**_patch(), "remove": ["status"]}, base_document(), source_sha256())


@pytest.fixture(params=["sqlite", "pg"])
def runs_store(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "runs.sqlite")
        return lambda: CheckpointStore(path)
    from loop_engine.pg_checkpoint import PgCheckpointStore

    dsn = request.getfixturevalue("pg_db")
    return lambda: PgCheckpointStore(dsn)


def test_ontology_versions_propose_validate_apply_and_roll_back_idempotently(runs_store):
    with contextlib.closing(runs_store()) as store:
        store.create_run("onto-run", "ontology-evolve/v1", "a" * 64, {})
        assert in_force(store)[1] == source_sha256() and store.active_ontology_version() is None
        first = propose(store, _patch(), actor="t", run_id="onto-run")
        assert first["status"] == "proposed" and first["created"] is True
        assert propose(store, _patch(), actor="t")["created"] is False  # once by its id
        applied = apply_version(store, first["version_id"], actor="t", run_id="onto-run")
        assert applied["changed"] is True and applied["superseded"] is None and applied["effect_id"]
        assert apply_version(store, first["version_id"], actor="t")["changed"] is False  # idempotent
        assert store.active_ontology_version()["version"] == "2.1"
        doc, sha, active_id = in_force(store)
        assert active_id == first["version_id"] and sha == document_sha256(doc)
        # A second version, drafted against 2.1, supersedes it.
        nxt = {"format": "central-hub-ontology-patch/v1", "base_version": "2.1", "base_sha256": sha,
               "target_version": "2.2", "add_entity_kinds": [{"kind": "lane", "description": "A lane", "examples": []}],
               "add_predicates": [], "widen_domains": [], "remove": [], "rename": []}
        second = propose(store, nxt, actor="t")
        apply_version(store, second["version_id"], actor="t")
        assert store.get_ontology_version(first["version_id"])["status"] == "superseded"
        with pytest.raises(OntologyVersionError) as stale:  # 2.1 is not in force: roll 2.2 back first
            store.rollback_ontology_version(first["version_id"], actor="t")
        assert stale.value.status == 409
        back = rollback_version(store, actor="t")  # the version in force, 2.2
        assert back == {"version_id": second["version_id"], "changed": True, "status": "rolled_back",
                        "restored": first["version_id"], "effect_compensated": False}
        assert store.active_ontology_version()["version_id"] == first["version_id"]
        assert rollback_version(store, second["version_id"], actor="t")["changed"] is False  # idempotent
        back = rollback_version(store, actor="t", run_id="onto-run")
        assert back["restored"] is None and back["effect_compensated"] is True
        assert store.active_ontology_version() is None and in_force(store)[1] == source_sha256()
        assert store.get_effect(applied["effect_id"])["status"] == "compensated"
        history = [(h["action"], h["version_id"][:6]) for h in store.ontology_history()]
        assert [a for a, _ in history] == ["propose", "apply", "propose", "apply", "rollback", "rollback"]
        assert store.ontology_history(first["version_id"])[1]["snapshot_sha256"] == source_sha256()
        # A version drafted against a document no longer in force is refused (409), nothing changed.
        with pytest.raises(OntologyVersionError) as conflict:
            apply_version(store, second["version_id"], actor="t")
        assert conflict.value.status == 409 and store.active_ontology_version() is None


def test_the_ontology_tables_refuse_a_rewrite_or_a_delete_on_sqlite(tmp_path):
    store = CheckpointStore(str(tmp_path / "o.sqlite"))
    row = propose(store, _patch(), actor="t")
    for sql in ("DELETE FROM ontology_versions", "UPDATE ontology_versions SET version = '9.9'",
                "UPDATE ontology_history SET actor = 'x'", "DELETE FROM ontology_history"):
        with pytest.raises(Exception, match="never|append-only"):
            store._db.execute(sql)
    assert store.get_ontology_version(row["version_id"])["version"] == "2.1"


def test_ontology_evolve_applies_an_approved_version_and_the_cli_rolls_it_back(stores, tmp_path):
    _raw_facts(stores, *GAPS)
    d = dispatcher(stores)
    run_to_stop(d, start={"graph": "ontology-evolve.json", "run_id": "onto-apply", "dry_run": False,
                          "inputs": {"apply": "true"}})
    run = run_to_stop(d, resume="onto-apply", answer="YES")
    assert (run.status, run.final_node) == ("DELIVERED", "applied")
    out = outputs(d, "onto-apply")
    assert out["validate_patch"]["target_version"] == "2.1" and out["record_proposal"]["version_recorded"] is True
    applied = out["apply_version"]
    assert applied["applied"] is True and applied["changed"] is True
    with d.store_factory() as store:
        assert store.active_ontology_version()["version_id"] == applied["version_id"]
        effect = store.get_effect(applied["effect_id"])
        assert (effect["effect_kind"], effect["status"]) == ("ontology_change", "applied")
        rollback_version(store, actor="owner")
        assert store.active_ontology_version() is None
        assert store.get_effect(applied["effect_id"])["status"] == "compensated"
    # Without inputs.apply, the approved version stays proposed.
    run_to_stop(d, start={"graph": "ontology-evolve.json", "run_id": "onto-keep", "dry_run": False})
    run = run_to_stop(d, resume="onto-keep", answer="YES")
    assert (run.status, run.final_node) == ("DELIVERED", "proposed")


def test_the_ontology_versions_cli_lists_applies_rolls_back_and_exports(tmp_path):
    db = str(tmp_path / "cli.sqlite")
    with CheckpointStore(db) as store:
        row = propose(store, _patch(), actor="t")
    patch = tmp_path / "patch.json"
    patch.write_text(json.dumps(_patch()), encoding="utf-8")

    def cli(*args):
        return subprocess.run(["python3", "-m", "loop_engine", "ontology-versions", *args, "--db", db],
                              capture_output=True, text=True, cwd=SERVICE, env={"PYTHONPATH": str(SERVICE / "src"),
                                                                                 "PATH": "/usr/bin:/bin"})

    assert json.loads(cli("propose", "--patch", str(patch)).stdout)["created"] is False
    assert json.loads(cli("apply", "--version-id", row["version_id"]).stdout)["changed"] is True
    listed = json.loads(cli("list").stdout)
    assert listed[0]["status"] == "active" and listed[0]["version"] == "2.1"
    exported = cli("export").stdout
    assert json.loads(exported)["version"] == "2.1" and exported.endswith("}\n")
    assert json.loads(cli("rollback").stdout)["restored"] is None
    assert cli("apply").returncode == 2  # apply names its version


# --- RT-EMBEDDINGS ---------------------------------------------------------------------------------------------------------


class _EmbeddingsEndpoint:
    """A stub OpenAI-compatible /embeddings: each text's vector counts three topics' words. Records every call."""

    TOPICS = (("postgres", "database", "store", "sql"), ("judge", "review", "panel", "verdict"),
              ("cat", "sleep", "pet", "nap"))

    def __init__(self, status=200):
        self.calls, self.status = [], status

    def __call__(self, call):
        self.calls.append(call)
        body = json.loads(call.body)
        data = []
        for i, text in enumerate(body["input"]):
            words = text.lower().split()
            vec = [sum(w.strip(".,?") in t for w in words) + 0.01 for t in self.TOPICS]
            data.append({"index": i, "embedding": vec})
        return ProviderAnswer(self.status, json.dumps({"data": data, "model": body["model"]}).encode())


DOCS = ("PostgreSQL is the database that stores the loop runs in SQL.",
        "The judge panel reviews the diff and records a verdict.",
        "The cat likes to sleep after a long nap.")


def test_rag_ingest_computes_and_stores_embeddings_and_retrieval_ranks_by_similarity():
    endpoint = _EmbeddingsEndpoint()
    producer = HttpEmbeddingProducer("https://embeddings.example/v1", "test-key-123456", "embed-small",
                                     transport=endpoint)
    assert "test-key" not in repr(producer)
    with SqliteRagStore(embedder=producer) as store:
        done = [store.ingest(chunk_document(t, f"doc:{i}")) for i, t in enumerate(DOCS)]
        assert [d.embedded for d in done] == [1, 1, 1] and done[0].embedding_model == "openai-compatible:embed-small"
        stored = store._db.execute("SELECT embedding_json FROM rag_chunks ORDER BY chunk_id").fetchall()
        assert all(len(json.loads(r[0])) == 3 for r in stored)
        assert endpoint.calls[0].url == "https://embeddings.example/v1/embeddings"
        assert endpoint.calls[0].headers["Authorization"] == "Bearer test-key-123456"
        found = store.search("which database keeps the runs", limit=3)
        assert found.vector_search_ok and found.query_embedded and found.hits[0].source_ref == "doc:0"
        pet = store.search("sleepy pet", limit=3)  # no word in common with doc 2's text: only the vectors match
        assert pet.hits[0].source_ref == "doc:2" and pet.hits[0].fts_score == 0 and pet.hits[0].vector_score > 0.9
        again = store.ingest(chunk_document(DOCS[0], "doc:0"))
        assert again.created is False and again.embedded == 0


def test_rag_degrades_to_text_when_no_producer_is_configured_or_the_endpoint_fails():
    assert producer_from_env({}) is None
    assert isinstance(producer_from_env({"LOOP_ENGINE_EMBEDDINGS": "hashing"}), HashingEmbeddingProducer)
    assert isinstance(producer_from_env({"LOOP_ENGINE_EMBEDDINGS_URL": "https://e.example/v1",
                                         "LOOP_ENGINE_EMBEDDINGS_KEY": "k" * 12}), HttpEmbeddingProducer)
    with pytest.raises(ValueError):
        HttpEmbeddingProducer("http://e.example/v1", "k" * 12)  # plain http only to loopback or a cluster Service
    with SqliteRagStore() as plain:
        done = plain.ingest(chunk_document(DOCS[0], "doc:0"))
        found = plain.search("database runs")
        assert done.embedded == 0 and done.embedding_error is None
        assert (found.vector_search_ok, found.fallback_reason) == (False, "no_query_embedding")
    failing = HttpEmbeddingProducer("https://e.example/v1", "k" * 12, transport=_EmbeddingsEndpoint(status=429))
    with pytest.raises(EmbeddingError):
        failing.embed(["x"])
    with SqliteRagStore(embedder=failing) as store:
        done = store.ingest(chunk_document(DOCS[1], "doc:1"))
        assert done.created and done.embedded == 0 and "HTTP 429" in done.embedding_error  # stored anyway
        found = store.search("judge verdict")
        assert found.hits[0].source_ref == "doc:1" and found.fallback_reason == "no_query_embedding"
        assert "HTTP 429" in found.embedding_error


def test_the_postgres_rag_store_stores_and_ranks_by_the_producer_s_embeddings(pg_db):
    from loop_engine.pg_checkpoint import PgRagStore

    with PgRagStore(pg_db, embedder=HashingEmbeddingProducer(64)) as store:
        done = [store.ingest(chunk_document(t, f"doc:{i}")) for i, t in enumerate(DOCS)]
        assert [d.embedded for d in done] == [1, 1, 1] and done[0].embedding_model == "hashing-64"
        found = store.search("the judge panel verdict", limit=2)
        assert found.vector_search_ok and found.hits[0].source_ref == "doc:1" and found.hits[0].vector_score > 0


# --- RT-COMMUNICATION ------------------------------------------------------------------------------------------------------


def test_two_runs_exchange_typed_messages_with_provenance_and_both_timelines_show_it(runs_store):
    with contextlib.closing(runs_store()) as store:
        for run_id in ("builder-run", "reviewer-run"):
            store.create_run(run_id, "g/v1", "a" * 64, {})
        ask, created = store.send_agent_message("builder-run", "reviewer-run", {"summary": "please review", "pr": 7},
                                                channel="review", message_type="request", from_agent="builder",
                                                to_agent="reviewer")
        assert created and ask["message_id"].startswith("msg-") and ask["acked_at"] is None
        assert store.send_agent_message("builder-run", "reviewer-run", {"summary": "please review", "pr": 7},
                                        channel="review", message_type="request", from_agent="builder",
                                        to_agent="reviewer")[1] is False  # once
        reply, _ = store.send_agent_message("reviewer-run", "builder-run", {"summary": "approved"}, channel="review",
                                            message_type="reply", from_agent="reviewer", to_agent="builder",
                                            in_reply_to=ask["message_id"])
        inbox = store.agent_messages("reviewer-run", direction="in", unacked=True)
        assert [m["message_id"] for m in inbox] == [ask["message_id"]] and inbox[0]["payload"]["pr"] == 7
        assert store.ack_agent_message(ask["message_id"], "reviewer-run") is True
        assert store.ack_agent_message(ask["message_id"], "reviewer-run") is False  # once
        assert store.agent_messages("reviewer-run", direction="in", unacked=True) == []
        assert [m["message_type"] for m in store.agent_messages("builder-run")] == ["request", "reply"]
        assert store.get_agent_message(reply["message_id"])["in_reply_to"] == ask["message_id"]
        timeline = [e["body"] for e in store.events("reviewer-run") if e["kind"] == "agent_message"]
        assert [(b["direction"], b["message_id"]) for b in timeline] == [
            ("in", ask["message_id"]), ("out", reply["message_id"]), ("ack", ask["message_id"])]
        assert timeline[0]["from_agent"] == "builder" and timeline[0]["summary"] == "please review"
        assert "pr" not in timeline[0]  # the timeline names the exchange, never the payload
        for bad in ({"to": "builder-run"}, {"channel": "Bad Channel"}, {"message_type": "shout"},
                    {"payload": {"k": "sk-" + "a" * 30}}, {"to": "nobody"}, {"in_reply_to": "msg-" + "0" * 24}):
            args = {"to": "reviewer-run", "payload": {"x": 1}, "channel": "c", "message_type": "note", **bad}
            with pytest.raises(CheckpointError):
                store.send_agent_message("builder-run", args.pop("to"), args.pop("payload"), **args)
        with pytest.raises(CheckpointError):
            store.ack_agent_message(reply["message_id"], "reviewer-run")  # not its message


def test_agent_messages_over_http_and_their_trigger_on_sqlite(tmp_path):
    path = str(tmp_path / "runs.sqlite")
    with CheckpointStore(path) as store:
        for run_id in ("a-run", "b-run"):
            store.create_run(run_id, "g/v1", "a" * 64, {})
    server = make_server(lambda: CheckpointStore(path), port=0, quiet=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        status, sent = _http(port, "POST", "/runs/a-run/messages", {"to_run_id": "b-run", "payload": {"summary": "hi"},
                                                                     "channel": "sync", "message_type": "handoff"})
        assert status == 201 and sent["created"] is True and sent["from_run_id"] == "a-run"
        assert _http(port, "POST", "/runs/a-run/messages", {"to_run_id": "b-run", "payload": {"summary": "hi"},
                                                             "channel": "sync", "message_type": "handoff"})[0] == 200
        status, inbox = _http(port, "GET", "/runs/b-run/messages?direction=in&unacked=true")
        assert status == 200 and inbox["count"] == 1
        status, acked = _http(port, "POST", f"/runs/b-run/messages/{sent['message_id']}/ack")
        assert status == 200 and acked["acked"] is True and acked["acked_at"]
        assert _http(port, "GET", "/runs/b-run/messages?direction=in&unacked=true")[1]["count"] == 0
        assert _http(port, "POST", "/runs/a-run/messages", {"to_run_id": "nope", "payload": {}})[0] == 404
        assert _http(port, "POST", "/runs/a-run/messages", {"to_run_id": "b-run", "payload": []})[0] == 400
        assert _http(port, "GET", "/runs/b-run/messages?direction=sideways")[0] == 400
        assert _http(port, "POST", f"/runs/a-run/messages/{sent['message_id']}/ack")[0] == 404  # not a's message
        assert _http(port, "GET", f"/runs/b-run/messages/{sent['message_id']}/ack")[0] == 405
        events = _http(port, "GET", "/runs/b-run")[1]["events"]
        assert [e["kind"] for e in events].count("agent_message") == 2
    finally:
        server.shutdown()
        server.server_close()
    store = CheckpointStore(path)
    for sql in ("DELETE FROM agent_messages", "UPDATE agent_messages SET channel = 'x'",
                "UPDATE agent_messages SET acked_at = 'later'"):
        with pytest.raises(Exception, match="agent"):
            store._db.execute(sql)


# --- RT-LOOP-COMPOSER ------------------------------------------------------------------------------------------------------

SPEC = {"name": "triage-loop", "goal": "Triage an issue, propose a fix and have it reviewed.",
        "stages": [{"id": "draft", "kind": "worker", "agent": "builder", "model": "builder"},
                   {"id": "lint", "kind": "script", "check": "repo_gate"},
                   {"id": "review", "kind": "panel", "join": "all", "judges": [
                       {"id": "acceptance", "agent": "reviewer", "model": "judge-acceptance", "criteria": "acceptance"},
                       {"id": "code_review", "agent": "reviewer", "model": "judge-code-review"}]}],
        "bounds": {"max_rounds": 3}, "deliver": {"action": "ready_pull_request"},
        "escalate": {"question": "Ship the triage as it is?", "deadline_days": 3}}


def test_the_composer_writes_a_valid_v01_to_v08_graph_file(tmp_path):
    graph = compose(SPEC)
    assert compose(SPEC) == graph and graph["graph"] == "triage-loop/v1" and graph["entry"] == "draft"
    assert validate_graph(graph) == []
    fail_back = [e for e in graph["edges"] if e.get("on") == "FAIL"]
    assert all((e["to"], e["max_rounds"], e["on_exhausted"]) == ("draft", 3, "escalate") for e in fail_back)
    path = write_graph(graph, tmp_path / "triage-loop.json")
    assert validate_file(path) == [] and path.read_text() == format_graph(graph)
    with pytest.raises(ComposeError, match="exists already"):
        write_graph(graph, path)
    receipt = run_graph(graph, CheckpointStore(), Executors(StubExecutor(), StubExecutor(), StubExecutor()),
                        StaticArtifact(()), run_id="composed")
    assert receipt["status"] == "DELIVERED" and receipt["final_node"] == "deliver"
    for name in ("pr-review-loop", "graph-evolve"):  # the layout keeps a graph's meaning
        assert json.loads(format_graph(starter(name))) == starter(name)


@pytest.mark.parametrize("change, words", [
    (lambda s: s["stages"].append({"id": "polish", "kind": "worker"}), "last stage is a gate"),
    (lambda s: s.update(name="Bad Name"), "name is"),
    (lambda s: s["stages"][1].update(id="draft"), "used twice"),
    (lambda s: s["stages"][1].pop("check"), "names its check"),
    (lambda s: s.update(bounds={"max_rounds": 11}), "max_rounds"),
    (lambda s: s.update(extra=True), "unknown field"),
    (lambda s: s.update(edges=[{"from": "draft", "to": "lint"}]), "V0"),  # explicit edges are validated too
    (lambda s: s.update(goal="key sk-" + "a" * 30), "V08"),
])
def test_the_composer_rejects_a_specification_that_makes_no_valid_graph(change, words):
    spec = json.loads(json.dumps(SPEC))
    change(spec)
    with pytest.raises(ComposeError) as caught:
        compose(spec)
    assert any(words in p for p in caught.value.problems), caught.value.problems


def test_the_pr_draft_carries_the_graph_and_its_fixture_and_never_pushes_without_confirmation(tmp_path):
    graph = compose(SPEC)
    draft = pr_draft(graph, SPEC)
    assert draft["branch"] == "feat/loop-triage-loop" and draft["title"] == "feat: add the triage-loop loop graph"
    assert "Author-Lane: loop-composer" in draft["body"] and "V01-V08: valid" in draft["body"]
    paths = [f["path"] for f in draft["files"]]
    assert paths == ["services/loop-engine/graphs/triage-loop.json",
                     "services/web/tests/fixtures/loop-graphs/triage-loop.json"]
    assert json.loads(draft["files"][1]["content"]) == topology_fixture(graph, "triage-loop.json")
    ran = []
    with pytest.raises(ComposeError, match="confirm"):
        submit_pr(draft, tmp_path, push=True, runner=lambda argv, **kw: ran.append(argv))
    assert ran == []  # refused before anything ran
    done = submit_pr(draft, tmp_path, runner=lambda argv, **kw: ran.append(argv))
    assert done["pushed"] is False and not any("push" in a for a in ran)
    assert ran[0][3:] == ["switch", "-c", "feat/loop-triage-loop"] and ran[-1][3:5] == ["commit", "-m"]
    assert validate_file(tmp_path / paths[0]) == []
    pushed = submit_pr(draft, tmp_path / "other", push=True, confirm=True, runner=lambda argv, **kw: ran.append(argv))
    assert pushed["pushed"] is True and ran[-1][3:] == ["push", "-u", "origin", "feat/loop-triage-loop"]


def test_the_compose_cli_and_api_helper(tmp_path):
    spec = tmp_path / "spec.json"
    spec.write_text(json.dumps(SPEC), encoding="utf-8")
    env = {"PYTHONPATH": str(SERVICE / "src"), "PATH": "/usr/bin:/bin"}
    out = tmp_path / "triage-loop.json"
    done = subprocess.run(["python3", "-m", "loop_engine", "compose", str(spec), "--out", str(out), "--pr-draft",
                           str(tmp_path / "draft.json")], capture_output=True, text=True, env=env, cwd=SERVICE)
    assert done.returncode == 0 and validate_file(out) == []
    assert json.loads((tmp_path / "draft.json").read_text())["format"] == "loop-engine-pr-draft/v1"
    spec.write_text(json.dumps({**SPEC, "name": "Bad"}), encoding="utf-8")
    bad = subprocess.run(["python3", "-m", "loop_engine", "compose", str(spec)], capture_output=True, text=True,
                         env=env, cwd=SERVICE)
    assert bad.returncode == 1 and "name is" in bad.stderr
    server = make_server(lambda: CheckpointStore(), port=0, quiet=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        status, body = _http(server.server_address[1], "POST", "/graphs/compose", SPEC)
        assert status == 200 and body["valid"] is True and body["written"] is False
        assert body["graph"] == compose(SPEC) and body["pr_draft"]["branch"] == "feat/loop-triage-loop"
        status, body = _http(server.server_address[1], "POST", "/graphs/compose", {**SPEC, "stages": []})
        assert status == 422 and body["valid"] is False and body["problems"]
    finally:
        server.shutdown()
        server.server_close()


# --- RT-NEW-LOOPS ----------------------------------------------------------------------------------------------------------


def test_the_three_new_loops_are_valid_bounded_and_dry_run_to_their_end(stores):
    d = dispatcher(stores, live=False)
    for name in NEW_LOOPS:
        data = starter(name)
        assert validate_graph(data) == [], name
        assert any(e.get("max_rounds") for e in data["edges"]), name
        run = run_to_stop(d, start={"graph": f"{name}.json", "run_id": f"dry-{name}"})
        assert run.status == "DELIVERED", name
    assert {n["check"] for n in starter("hook-loop")["nodes"] if n["kind"] == "script"} == {
        "hook_static", "hook_tests", "hook_rollback"}


def _check(check, inputs, *, dry_run=False, context=None):
    executor = OpsExecutor(StubExecutor(), context or OpsContext(), dry_run=dry_run)
    return executor.execute(NodeRequest(run_id="r", node_id="n", kind="script", round_num=1, check=check,
                                        inputs=inputs))


def test_provenance_tags_checks_every_claim_s_tag_and_its_grounds():
    good = [{"claim": "loop-engine runs on c1", "tag": "measured_live", "source": "probe:kubectl"},
            {"claim": "the paper names six graphs", "tag": "sourced", "source": "arXiv:2608.21156v2 4.2"},
            {"claim": "c1 is the busiest node", "tag": "inferred", "basis": "load averages"},
            {"claim": "boxes reach the API", "tag": "not_tested"}]
    passed = _check("provenance_tags", {"claims": json.dumps({"claims": good})})
    assert passed.verdict == "PASS" and passed.output["tags"] == {"measured_live": 1, "sourced": 1, "inferred": 1,
                                                                   "not_tested": 1}
    assert passed.output["not_tested"] == ["boxes reach the API"]
    assert _check("provenance_tags", {"claims": json.dumps(good), "require_tested": "true"}).verdict == "FAIL"
    bad = [{"claim": "x", "tag": "sourced"}, {"claim": "y", "tag": "rumour"}, {"claim": "z", "tag": "inferred"}, "w"]
    failed = _check("provenance_tags", {"claims": json.dumps(bad)})
    assert failed.verdict == "FAIL" and len(failed.output["problems"]) == 4
    assert _check("provenance_tags", {}).verdict == "FAIL" and _check("provenance_tags", {}, dry_run=True).verdict == "PASS"


def test_hook_static_lints_secrets_and_boundaries_and_hook_rollback_drafts_without_running():
    clean = "+++ b/src/app.py\n+def ok():\n+    return 1\n"
    inputs = {"diff": clean, "changed_files": "src/app.py", "allowed_paths": "src/,tests/"}
    assert _check("hook_static", inputs).verdict == "PASS"
    dirty = clean + "+<<<<<<< HEAD\n+    breakpoint()\n+TOKEN = 'ghp_" + "a" * 36 + "'\n"
    found = _check("hook_static", {**inputs, "diff": dirty, "changed_files": "src/app.py,hosts/c1.yaml",
                                   "forbidden_paths": "hosts/"}).output["findings"]
    assert {f["hook"] for f in found} == {"lint", "secret", "boundary"} and len(found) == 6
    assert _check("hook_static", {}).verdict == "BLOCKED" and _check("hook_static", {}, dry_run=True).verdict == "PASS"
    plan = _check("hook_rollback", {"base_sha": "a" * 40, "head_sha": "b" * 40})
    assert plan.verdict == "PASS" and plan.output["executed"] is False
    assert plan.output["plan"] == [["git", "revert", "--no-edit", f"{'a' * 40}..{'b' * 40}"]]
    assert _check("hook_rollback", {"base_sha": "; rm -rf /", "head_sha": "b" * 40}).verdict == "FAIL"


def test_diff_scope_holds_the_change_to_the_plan_s_declared_scope(tmp_path):
    inputs = {"scope": "services/web/src/,docs/*.md", "changed_files": "services/web/src/a.ts,docs/x.md"}
    assert _check("diff_scope", inputs).verdict == "PASS"
    out = _check("diff_scope", {**inputs, "changed_files": "services/web/src/a.ts,services/mcp/b.py"}).output
    assert out["outside_scope"] == ["services/mcp/b.py"]
    assert _check("diff_scope", {**inputs, "max_files": "1"}).verdict == "FAIL"
    assert _check("diff_scope", {"changed_files": "a"}).verdict == "FAIL"  # no declared scope
    # The planner's fenced scope, read back from the run's own steps.
    path = str(tmp_path / "r.sqlite")
    with CheckpointStore(path) as store:
        store.create_run("r", "zeroshot-loop/v1", "a" * 64, {}, changed_files=("docs/a.md",))
        store.record_step("r", 0, "plan", 1, "ok", None, {"summary": 'Plan.\n```json\n{"scope": ["docs/"]}\n```'},
                          "c" * 64)
    passed = _check("diff_scope", {}, context=OpsContext(store_factory=lambda: CheckpointStore(path)))
    assert passed.verdict == "PASS" and passed.output["scope_source"] == "step 0" and passed.output["files"] == 1


def test_counterfactual_replay_errors_fail_closed(tmp_path):
    from loop_engine.graph_evolve import counterfactual

    bad_candidate = {"format": "loop-engine-graph/v1", "graph": "broken/v1", "entry": "missing", "nodes": [], "edges": []}
    with CheckpointStore(str(tmp_path / "cf.sqlite")) as store:
        store.create_run("r-del", "broken/v1", "a" * 64, {})
        store.set_run_status("r-del", "DELIVERED", final_node="deliver", receipt_sha256="e" * 64)
        run = store.get_run("r-del")
    summary = counterfactual(bad_candidate, [(run, [])])
    assert summary["errors"] == 1 and summary["regressions"] == 0 and summary["passed"] is False

    # OpsExecutor._evolve_counterfactual must fail closed (FAIL, never PASS) when any replay errors.
    with CheckpointStore(str(tmp_path / "ops.sqlite")) as store:
        store.create_run("evo-err", "graph-evolve/v1", "a" * 64, {})
        store.create_run("r-del", "broken/v1", "b" * 64, {})
        store.set_run_status("r-del", "DELIVERED", final_node="deliver", receipt_sha256="e" * 64)
        store.record_step(
            "evo-err", 0, "evolve_candidate", 1, "ok", "PASS",
            {"check": "evolve_candidate",
             "candidates": [{"graph_id": "broken/v1", "candidate_graph_id": "broken/v2",
                             "candidate_sha256": "c" * 64, "valid": True, "candidate": bad_candidate}]},
            "d" * 64,
        )
    ctx = OpsContext(store_factory=lambda: CheckpointStore(str(tmp_path / "ops.sqlite")))
    ex = OpsExecutor(StubExecutor(), ctx, dry_run=False)
    res = ex.execute(NodeRequest(run_id="evo-err", node_id="evolve_counterfactual", kind="script", round_num=1,
                                 check="evolve_counterfactual", inputs={}))
    assert res.verdict == "FAIL" and res.output["errored"] == ["broken/v2"] and res.output["regressed"] == ["broken/v2"]

