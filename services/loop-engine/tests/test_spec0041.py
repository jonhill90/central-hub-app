"""Spec 0041: the ontology (version 2.0), the append-only runtime facts on SQLite and PostgreSQL 16 (conftest's
`pg_server`), graph_analyze, the receipt facts a delivered run emits, and serve's /workbench/ontology, /workbench/facts and
/workbench/rag/* routes.
"""

import datetime
import hashlib
import http.client
import json
import threading

import psycopg
import pytest
from psycopg import sql

from conftest import SERVICE

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import Dispatcher
from loop_engine.graph_analyze import blast_radius, contradictions, neighbors, shortest_path
from loop_engine.ontology import (
    DEPENDENCY_PREDICATES,
    GRADE_NAMES,
    KIND_NAMES,
    ONTOLOGY,
    PREDICATE_NAMES,
    SINGLE_VALUED,
    evidence_sha256_for,
    ontology_json,
    validate_fact,
)
from loop_engine.rag_store import SqliteRagStore
from loop_engine.runtime_facts import FactInvalid, SqliteRuntimeFactsStore, receipt_fact_id
from loop_engine.workbench import WorkbenchConflict, WorkbenchError, WorkbenchInvalid

NOW = datetime.datetime(2026, 12, 5, 9, 30, tzinfo=datetime.timezone.utc)
SHA = "c0ffee" + "0" * 58
TOKEN = "kg-" + "q" * 28 + "-not-a-real-token"
RAW_KEY = "sk-ant-api03-" + "Qx7" * 20  # what a key looks like; refused everywhere, echoed nowhere
BASE = {"trust_grade": "measured_live", "evidence_kind": "probe", "evidence_ref": "probe:kubectl",
        "evidence_sha256": SHA}


def clock():
    return NOW


def fact(subject, predicate, obj, **extra):
    return {**BASE, "subject": subject, "predicate": predicate, "object": obj, **extra}


def pg(dsn: str, statement: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "facts.sqlite")
        return lambda: SqliteRuntimeFactsStore(path, clock=clock)
    from loop_engine.pg_checkpoint import PgRuntimeFactsStore

    dsn = request.getfixturevalue("pg_db")
    return lambda: PgRuntimeFactsStore(dsn, clock=clock)


# --- the ontology --------------------------------------------------------------------------------------------------------


def test_the_ontology_is_version_2_and_published_byte_for_byte():
    assert ONTOLOGY["version"] == "2.0" and ONTOLOGY["format"] == "central-hub-ontology/v2"
    assert (SERVICE / "schemas" / "ontology.json").read_text(encoding="utf-8") == ontology_json()
    assert set(KIND_NAMES) == {"system", "svc", "host", "db", "agent", "loop-run", "task", "repo", "skill", "provider",
                               "model", "connector", "spec", "decision"}
    assert set(PREDICATE_NAMES) == {"runs_on", "reads", "writes", "depends_on", "includes", "status", "version",
                                    "verdict", "ran_by", "owns", "uses", "model", "backup", "delivered_receipt",
                                    "blocked_by", "implements", "supersedes", "targets"}
    assert set(SINGLE_VALUED) == {"status", "version", "verdict", "model", "delivered_receipt"}
    assert GRADE_NAMES == ("measured_live", "sourced", "inferred", "not_tested")
    assert set(DEPENDENCY_PREDICATES) <= set(PREDICATE_NAMES)
    assert {e["kind"] for e in ONTOLOGY["evidence_kinds"]} == {"probe", "doc", "run_receipt", "test_output",
                                                               "operator_assertion", "inferred"}


@pytest.mark.parametrize("change, codes", [
    ({"subject": "nokind"}, ["unknown_entity_kind"]),
    ({"subject": "planet:earth"}, ["unknown_entity_kind"]),
    ({"subject": "svc:"}, ["unknown_entity_kind"]),
    ({"predicate": "flies"}, ["unknown_predicate"]),
    ({"subject": "host:c1", "predicate": "ran_by"}, ["domain_mismatch", "range_mismatch"]),
    ({"subject": "host:c1", "predicate": "ran_by", "object": "agent:rex"}, ["domain_mismatch"]),
    ({"object": "ready"}, ["range_mismatch"]),
    ({"object": "agent:rex"}, ["range_mismatch"]),
    ({"trust_grade": "great"}, ["unknown_trust_grade"]),
    ({"evidence_kind": "rumour"}, ["unknown_evidence_kind"]),
    ({"evidence_kind": "operator_assertion"}, ["evidence_mismatch"]),
    ({"evidence_sha256": "ABC"}, ["invalid_sha256"]),
    ({"evidence_sha256": "A" * 64}, ["invalid_sha256"]),
    ({"object": "x" * 501}, ["invalid_text"]),
    ({"evidence_ref": "a\nb"}, ["invalid_text"]),
    ({"object": f"key {RAW_KEY}"}, ["secret_like"]),
    ({"evidence_ref": "Authorization: Bearer abcdefghijkl"}, ["secret_like"]),
    ({"subject": "svc:ghp_abcdefghijklmnop", "object": "host:c1"}, ["secret_like"]),
])
def test_validate_fact_names_each_problem_by_field_and_code_never_the_value(change, codes):
    f = {**fact("svc:loop-engine", "runs_on", "host:c1-node"), **change}
    errors = validate_fact(f["subject"], f["predicate"], f["object"], f["trust_grade"], f["evidence_kind"],
                           f["evidence_ref"], f["evidence_sha256"])
    assert [e["code"] for e in errors] == codes
    assert all(RAW_KEY not in e["message"] and "ghp_" not in e["message"] for e in errors)


def test_a_commit_sha_a_long_slug_and_a_scalar_fit_and_a_trust_grade_needs_its_evidence():
    assert validate_fact("repo:central-hub-app", "version", "9373d9a84f503cf8ea7e655ad455d210663e55c1", "measured_live",
                         "probe", "probe:git-rev-parse", SHA) == []
    assert validate_fact("loop-run:spec0041-knowledge-graph-engine-and-ontology-builder-pass-2", "verdict",
                         "DELIVERED", "measured_live", "run_receipt", "run:x", SHA) == []
    assert validate_fact("agent:rex", "model", "claude-opus-5-5", "sourced", "doc", "doc:agents/rex.md", SHA) == []
    assert validate_fact("agent:rex", "model", "model:claude-opus-5-5", "inferred", "inferred", "inferred:x", SHA) == []
    assert [e["code"] for e in validate_fact("agent:rex", "model", "model:x", "measured_live", "doc", "d", SHA)] == [
        "evidence_mismatch"]
    assert evidence_sha256_for("probe output") == hashlib.sha256(b"probe output").hexdigest()


# --- the runtime facts ---------------------------------------------------------------------------------------------------


def test_facts_append_and_supersede_once_with_superseded_derived(factory):
    with factory() as store:
        first = store.assert_fact(fact("host:c1-node", "status", "ready"), actor="web:jon")
        assert first["fact_id"].startswith("rf-") and first["actor"] == "web:jon" and first["active"] is True
        assert (first["source"], first["superseded_by"], first["recorded_at"]) == ("runtime", None,
                                                                                   "2026-12-05T09:30:00.000000+00:00")
        by_text = store.assert_fact({**fact("host:c1-node", "status", "degraded", supersedes_fact_id=first["fact_id"]),
                                     "evidence_sha256": None, "evidence_text": "kubectl get node: NotReady",
                                     "actor": "agent-rex"})
        assert by_text["evidence_sha256"] == evidence_sha256_for("kubectl get node: NotReady")
        assert "NotReady" not in json.dumps(by_text)  # the evidence text is hashed, never kept
        with pytest.raises(WorkbenchConflict, match="already superseded"):
            store.assert_fact(fact("host:c1-node", "status", "ready", supersedes_fact_id=first["fact_id"]))
        with pytest.raises(FactInvalid) as caught:
            store.assert_fact(fact("host:c1-node", "version", "1", supersedes_fact_id=by_text["fact_id"]))
        assert caught.value.errors[0]["code"] == "supersede_mismatch"
        with pytest.raises(FactInvalid) as caught:
            store.assert_fact(fact("host:c1-node", "status", "x", supersedes_fact_id="rf-" + "0" * 24))
        assert caught.value.errors[0]["code"] == "unknown_fact"
        old = store.get_fact(first["fact_id"])
        assert (old["superseded_by"], old["superseded_at"], old["active"]) == (by_text["fact_id"],
                                                                               by_text["recorded_at"], False)
        shown = store.list_facts()
        assert [f["fact_id"] for f in shown["facts"]] == [by_text["fact_id"]] and shown["total"] == 1
        every = store.list_facts(include_superseded=True, subject="host:c1-node", predicate="status")
        assert every["total"] == 2 and store.list_facts(trust_grade="sourced")["total"] == 0
        ended = store.assert_fact(fact("svc:hub-mcp", "version", "1.0", valid_from="2026-12-01T00:00:00Z",
                                       valid_to="2026-12-02T00:00:00Z"))
        assert ended["active"] is False and ended["superseded_by"] is None


@pytest.mark.parametrize("body, field", [
    ({"subject": "svc:x"}, "evidence_sha256"),
    ({**fact("svc:x", "status", "up"), "evidence_text": "both"}, "evidence_sha256"),
    ({**fact("svc:x", "status", "up"), "secret": RAW_KEY}, "body"),
    (fact("svc:x", "status", "up", valid_from="yesterday"), "valid_from"),
    (fact("svc:x", "status", "up", valid_from="2026-12-02T00:00:00Z", valid_to="2026-12-01T00:00:00Z"), "valid_to"),
    (fact("svc:x", "status", "up", supersedes_fact_id="f-1"), "supersedes_fact_id"),
    (fact("svc:x", "status", "up", source_run_id="../x"), "source_run_id"),
    (fact("svc:x", "status", "up", actor="Not An Actor!"), "actor"),
    (fact("svc:x", "status", RAW_KEY), "object"),
])
def test_a_bad_assertion_is_refused_naming_the_field_and_nothing_is_written(body, field):
    with SqliteRuntimeFactsStore() as store:
        with pytest.raises(FactInvalid) as caught:
            store.assert_fact(body)
        assert caught.value.errors[0]["field"] == field and RAW_KEY not in str(caught.value)
        assert store.list_facts(include_superseded=True)["total"] == 0


def test_postgres_refuses_to_change_delete_truncate_or_supersede_twice(pg_db):
    from loop_engine.pg_checkpoint import PgRuntimeFactsStore

    with PgRuntimeFactsStore(pg_db, clock=clock) as store:
        a = store.assert_fact(fact("db:facts", "status", "ok"))
        store.assert_fact(fact("db:facts", "status", "slow", supersedes_fact_id=a["fact_id"]))
    for statement in ("UPDATE loop.runtime_facts SET object = 'x'", "DELETE FROM loop.runtime_facts",
                      "TRUNCATE loop.runtime_facts"):
        with pytest.raises(psycopg.errors.RaiseException, match="append-only"):
            pg(pg_db, statement)
    columns = ("fact_id, subject, predicate, object, trust_grade, evidence_kind, evidence_ref, evidence_sha256,"
               " supersedes_fact_id")
    with pytest.raises(psycopg.errors.UniqueViolation):  # the index holds even around the store
        pg(pg_db, f"INSERT INTO loop.runtime_facts ({columns}) VALUES ('rf-0000000000aa', 'db:facts', 'status', 'z',"
                  f" 'sourced', 'doc', 'd', %s, %s)", SHA, a["fact_id"])
    for bad in ("('rf-x', 'db:facts', 'status', 'z', 'sourced', 'doc', 'd', '" + SHA + "', NULL)",
                "('rf-0000000000bb', 'DB facts', 'status', 'z', 'sourced', 'doc', 'd', '" + SHA + "', NULL)",
                "('rf-0000000000cc', 'db:facts', 'status', 'z', 'great', 'doc', 'd', '" + SHA + "', NULL)",
                "('rf-0000000000dd', 'db:facts', 'status', 'z', 'sourced', 'doc', 'd', 'abc', NULL)",
                "('rf-0000000000ee', 'db:facts', 'status', 'z', 'sourced', 'doc', 'd', '" + SHA + "', 'rf-0000000000ee')"):
        with pytest.raises((psycopg.errors.CheckViolation, psycopg.errors.ForeignKeyViolation)):
            pg(pg_db, f"INSERT INTO loop.runtime_facts ({columns}) VALUES {bad}")


def test_two_writers_superseding_one_fact_at_once_get_one_winner_on_postgres(pg_db):
    from loop_engine.pg_checkpoint import PgRuntimeFactsStore

    with PgRuntimeFactsStore(pg_db, clock=clock) as store:
        base = store.assert_fact(fact("svc:loop-engine", "version", "0.1.0"))
    results: list[str] = []
    barrier = threading.Barrier(4)

    def write(n: int) -> None:
        with PgRuntimeFactsStore(pg_db, clock=clock) as store:
            barrier.wait()
            try:
                store.assert_fact(fact("svc:loop-engine", "version", f"0.{n}.1", supersedes_fact_id=base["fact_id"]))
                results.append("won")
            except WorkbenchConflict:
                results.append("409")

    threads = [threading.Thread(target=write, args=(n,)) for n in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert sorted(results) == ["409", "409", "409", "won"]


def test_the_grants_give_facts_reader_select_and_facts_loader_append_only(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    password = "role-" + "p" * 20
    try:
        with pg_server.admin() as con:
            for role in ("facts_reader", "facts_loader"):
                if not con.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone():
                    con.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(
                        sql.Identifier(role), sql.Literal(password)))
                else:
                    con.execute(sql.SQL("ALTER ROLE {} LOGIN PASSWORD {}").format(sql.Identifier(role), sql.Literal(password)))
        pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        pg(dsn, "GRANT USAGE ON SCHEMA loop TO facts_reader, facts_loader")

        def as_role(role, statement, *params):
            with psycopg.connect(dsn, user=role, password=password, autocommit=True) as con:
                cur = con.execute(statement, params or None)
                return cur.fetchall() if cur.description else []

        insert = ("INSERT INTO loop.runtime_facts (fact_id, subject, predicate, object, trust_grade, evidence_kind,"
                  " evidence_ref, evidence_sha256) VALUES ('rf-0000000000ab', 'svc:x', 'status', 'up', 'sourced', 'doc',"
                  " 'd', %s)")
        as_role("facts_loader", insert, SHA)
        assert as_role("facts_reader", "SELECT subject FROM loop.runtime_facts") == [("svc:x",)]
        assert as_role("facts_reader", "SELECT count(*) FROM loop.rag_chunks") == [(0,)]
        for statement in ("UPDATE loop.runtime_facts SET object = 'x'", "DELETE FROM loop.runtime_facts"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                as_role("facts_loader", statement)
        for statement in ("DELETE FROM loop.runtime_facts", "SELECT count(*) FROM loop.rag_retrievals"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                as_role("facts_reader", statement)
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            as_role("facts_reader", insert.replace("ab'", "ac'"), SHA)
    finally:
        pg_server.drop_db(name)


def test_the_pg_store_refuses_a_password_and_a_schema_without_the_table(pg_server):
    from loop_engine.pg_checkpoint import PgRuntimeFactsStore

    with pytest.raises(WorkbenchError, match="must not set password") as caught:
        PgRuntimeFactsStore("host=db.example.invalid user=u password=hunter2-secret")
    assert "hunter2" not in str(caught.value)
    old = pg_server.fresh_db(schema=False)
    try:
        pg(pg_server.dsn(old), (SERVICE / "tests" / "loop_schema_before_0035.sql").read_text(encoding="utf-8"))
        with pytest.raises(WorkbenchError, match="apply sql/loop_schema.sql first"):
            PgRuntimeFactsStore(pg_server.dsn(old))
    finally:
        pg_server.drop_db(old)


# --- graph_analyze -------------------------------------------------------------------------------------------------------


def _f(n, s, p, o, active=True, source="runtime"):
    return {"fact_id": f"f{n:02d}", "subject": s, "predicate": p, "object": o, "trust_grade": "measured_live",
            "source": source, "active": active}


GRAPH = [
    _f(1, "svc:loop-engine", "runs_on", "host:node-b"),
    _f(2, "svc:hub-mcp", "depends_on", "svc:loop-engine"),
    _f(3, "agent:builder-core", "uses", "svc:hub-mcp"),
    _f(4, "svc:web", "reads", "db:facts", source="notebook"),
    _f(5, "svc:loop-engine", "writes", "db:facts"),
    _f(6, "system:central-hub", "includes", "svc:web", source="notebook"),
    _f(7, "host:node-b", "status", "ready"),
    _f(8, "host:node-b", "status", "degraded"),
    _f(9, "host:node-b", "status", "rebooting", active=False),
    _f(10, "task:spec0041", "blocked_by", "svc:hub-mcp"),
    _f(11, "svc:web", "version", "1.4.0"),
    _f(12, "svc:web", "version", "1.4.0", source="notebook"),
    _f(13, "svc:old", "depends_on", "host:node-b", active=False),
]


def test_neighbors_path_blast_radius_and_contradictions_over_notebook_and_runtime_facts():
    hood = neighbors(GRAPH, "svc:loop-engine", 1)
    assert [n["entity"] for n in hood["nodes"]] == ["svc:loop-engine", "db:facts", "host:node-b", "svc:hub-mcp"]
    assert sorted(e["fact_id"] for e in hood["edges"]) == ["f01", "f02", "f05"]
    assert len(neighbors(GRAPH, "svc:loop-engine", 2)["nodes"]) == 7
    assert [v["object"] for v in neighbors(GRAPH, "host:node-b")["values"]] == ["degraded", "ready"]
    with pytest.raises(ValueError):
        neighbors(GRAPH, "svc:x", 3)

    path = shortest_path(GRAPH, "agent:builder-core", "system:central-hub")
    assert path["found"] and path["hops"] == 5
    assert [(s["from"], s["to"], s["predicate"], s["direction"]) for s in path["path"]] == [
        ("agent:builder-core", "svc:hub-mcp", "uses", "forward"),
        ("svc:hub-mcp", "svc:loop-engine", "depends_on", "forward"),
        ("svc:loop-engine", "db:facts", "writes", "forward"),
        ("db:facts", "svc:web", "reads", "backward"),
        ("svc:web", "system:central-hub", "includes", "backward")]
    assert path["path"][0]["source"] == "runtime" and path["path"][-1]["source"] == "notebook"
    assert shortest_path(GRAPH, "agent:builder-core", "system:central-hub", 3)["found"] is False
    assert shortest_path(GRAPH, "svc:old", "host:node-b")["found"] is False  # an inactive fact is no edge
    assert shortest_path(GRAPH, "svc:web", "svc:web")["hops"] == 0

    blast = blast_radius(GRAPH, "host:node-b")
    assert [(i["entity"], i["hops"], i["via"]["predicate"]) for i in blast["impacted"]] == [
        ("svc:loop-engine", 1, "runs_on"), ("svc:hub-mcp", 2, "depends_on"), ("agent:builder-core", 3, "uses"),
        ("task:spec0041", 3, "blocked_by")]
    # svc:web reads it and loop-engine writes it; central-hub includes svc:web, and loop-engine's dependents follow.
    assert [(i["entity"], i["hops"]) for i in blast_radius(GRAPH, "db:facts")["impacted"]] == [
        ("svc:loop-engine", 1), ("svc:web", 1), ("svc:hub-mcp", 2), ("system:central-hub", 2),
        ("agent:builder-core", 3), ("task:spec0041", 3)]
    assert blast_radius(GRAPH, "host:node-b", 1)["count"] == 1

    found = contradictions(GRAPH)
    assert [(c["subject"], c["predicate"], c["objects"]) for c in found] == [
        ("host:node-b", "status", ["degraded", "ready"])]  # an equal version twice, or a superseded one, is not one


# --- the receipt facts of a delivered run --------------------------------------------------------------------------------


def test_a_delivered_run_emits_its_three_receipt_facts_once(tmp_path):
    db = str(tmp_path / "c.sqlite")
    CheckpointStore(db).close()
    facts = lambda: SqliteRuntimeFactsStore(db, clock=clock)  # noqa: E731
    d = Dispatcher(lambda: CheckpointStore(db), SERVICE / "graphs", quiet=True, runtime_facts=facts)
    d.start({"graph": "pr-review-loop.json", "run_id": "pr-42"})
    d.join(30)
    with CheckpointStore(db) as store:
        run = store.get_run("pr-42")
    assert run.status == "DELIVERED"
    with facts() as store:
        got = store.list_facts(subject="loop-run:pr-42")
    assert sorted((f["predicate"], f["object"]) for f in got["facts"]) == [
        ("delivered_receipt", run.receipt_sha256[:16]), ("status", "delivered"), ("verdict", "DELIVERED")]
    assert {(f["trust_grade"], f["evidence_kind"], f["evidence_ref"], f["evidence_sha256"], f["source_run_id"])
            for f in got["facts"]} == {("measured_live", "run_receipt", "run:pr-42", run.receipt_sha256, "pr-42")}
    assert {f["fact_id"] for f in got["facts"]} == {receipt_fact_id("pr-42", p) for p in
                                                    ("verdict", "status", "delivered_receipt")}
    assert d.emit_receipt_facts("pr-42")["emitted"] == 0  # idempotent
    with facts() as store:
        assert store.list_facts(include_superseded=True)["total"] == 3
    assert Dispatcher(lambda: CheckpointStore(db), SERVICE / "graphs", quiet=True).emit_receipt_facts("pr-42") is None


def test_an_unfinished_run_emits_nothing_and_a_broken_store_never_fails_the_run(tmp_path):
    db = str(tmp_path / "c.sqlite")
    CheckpointStore(db).close()

    def broken():
        raise WorkbenchError("cannot open /secret/path")

    d = Dispatcher(lambda: CheckpointStore(db), SERVICE / "graphs", quiet=True, runtime_facts=broken)
    d.start({"graph": "pr-review-loop.json", "run_id": "pr-43"})
    d.start({"graph": "high-risk-security-audit-loop.json", "run_id": "audit-1", "changed_files": ["hosts/x.yaml"]})
    d.join(30)
    with CheckpointStore(db) as store:
        assert store.get_run("pr-43").status == "DELIVERED" and store.get_run("audit-1").status == "PAUSED_ASK"
    d.runtime_facts = lambda: SqliteRuntimeFactsStore(db)
    assert d.emit_receipt_facts("audit-1") is None and d.emit_receipt_facts("ghost") is None


# --- serve's routes ------------------------------------------------------------------------------------------------------


class Client:
    def __init__(self, port: int, token: str | None) -> None:
        self.port, self.token = port, token

    def __call__(self, method: str, path: str, body=None, raw: bytes | None = None, headers=None):
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        hdrs = dict(headers or {})
        if self.token:
            hdrs.setdefault("Authorization", f"Bearer {self.token}")
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        if data is not None:
            hdrs.setdefault("Content-Type", "application/json")
        con.request(method, path, body=data, headers=hdrs)
        res = con.getresponse()
        text = res.read().decode()
        con.close()
        return res.status, json.loads(text), dict(res.getheaders())


@pytest.fixture
def serve():
    servers = []

    def start(facts_factory, rag_factory=None, token=TOKEN):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, token, quiet=True, facts_factory=facts_factory,
                                 rag_factory=rag_factory)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], token)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_the_routes_serve_the_ontology_assert_list_and_analyze(serve, factory):
    call = serve(factory)
    status, body, _ = call("GET", "/workbench/ontology")
    # Spec 0045: the ontology as published, and beside it what the store's projection holds.
    projection = body.pop("projection")
    assert (body.pop("db_projected"), body.pop("db_sha256"), body.pop("synced_at")) == (
        projection["db_projected"], projection["db_sha256"], projection["synced_at"])
    assert status == 200 and body == json.loads(ontology_json())
    status, body, headers = call("POST", "/workbench/facts", fact("svc:loop-engine", "runs_on", "host:node-b"),
                                 headers={"X-Central-Hub-Actor": "web:jon"})
    assert status == 201 and body["fact"]["actor"] == "web:jon" and headers["Location"].startswith("/workbench/facts?")
    for f in (fact("svc:hub-mcp", "depends_on", "svc:loop-engine"), fact("host:node-b", "status", "ready"),
              fact("host:node-b", "status", "degraded")):
        assert call("POST", "/workbench/facts", f)[0] == 201
    status, body, _ = call("GET", "/workbench/facts?subject=host%3Anode-b&predicate=status&limit=5")
    assert status == 200 and body["total"] == 2 and body["limit"] == 5 and body["facts"][0]["source"] == "runtime"
    assert {f["actor"] for f in call("GET", "/workbench/facts")[1]["facts"]} == {"web:jon", "api"}
    status, body, _ = call("GET", "/workbench/facts/analyze?op=blast_radius&entity=host%3Anode-b")
    assert status == 200 and [i["entity"] for i in body["impacted"]] == ["svc:loop-engine", "svc:hub-mcp"]
    status, body, _ = call("GET", "/workbench/facts/analyze?op=contradictions")
    assert (status, body["count"], body["contradictions"][0]["subject"]) == (200, 1, "host:node-b")
    status, body, _ = call("GET", "/workbench/facts/analyze?op=path&entity=svc%3Ahub-mcp&target=host%3Anode-b")
    assert (status, body["hops"]) == (200, 2)
    status, body, _ = call("GET", "/workbench/facts/analyze?op=neighbors&entity=svc%3Aloop-engine&depth=2")
    assert status == 200 and body["depth"] == 2 and body["facts_read"] == 4
    first = call("GET", "/workbench/facts?predicate=status")[1]["facts"][-1]
    sup = fact("host:node-b", "status", "ready", supersedes_fact_id=first["fact_id"])
    assert call("POST", "/workbench/facts", sup)[0] == 201
    status, body, _ = call("POST", "/workbench/facts", sup)
    assert (status, body["error"]) == (409, "the fact is already superseded; supersede the fact that replaced it")


def test_the_routes_refuse_bad_facts_queries_and_bodies_without_echoing_them(serve, tmp_path):
    path = str(tmp_path / "f.sqlite")
    call = serve(lambda: SqliteRuntimeFactsStore(path))
    status, body, _ = call("POST", "/workbench/facts", fact("planet:earth", "flies", RAW_KEY, trust_grade="great"))
    assert status == 400 and RAW_KEY not in json.dumps(body)
    assert [e["code"] for e in body["errors"]] == ["secret_like", "unknown_entity_kind", "unknown_predicate",
                                                   "unknown_trust_grade"]
    for query in ("?owner=x", "?limit=0", "?limit=1001", "?trust_grade=great", "?include_superseded=yes",
                  "?subject=a&subject=b"):
        assert call("GET", "/workbench/facts" + query)[0] == 400, query
    for query in ("", "?op=walk", "?op=neighbors", "?op=path&entity=svc%3Ax", "?op=neighbors&entity=svc%3Ax&depth=3",
                  "?op=blast_radius&entity=svc%3Ax&max_hops=9", "?op=contradictions&x=1"):
        assert call("GET", "/workbench/facts/analyze" + query)[0] == 400, query
    for method, route in (("DELETE", "/workbench/facts"), ("PUT", "/workbench/facts"), ("POST", "/workbench/ontology"),
                          ("GET", "/workbench/rag/search"), ("POST", "/workbench/facts/analyze")):
        assert call(method, route, {} if method in ("POST", "PUT") else None)[:2] == (
            405, {"error": "method not allowed"}), route
    for route in ("/workbench/facts/x", "/workbench/rag", "/workbench/rag/delete", "/workbench/ontology/v1"):
        assert call("GET", route)[0] == 404, route
    assert call("GET", "/workbench/ontology?x=1")[0] == 400
    assert call("POST", "/workbench/facts", fact("svc:x", "status", "up"),
                headers={"X-Central-Hub-Actor": "bad actor!"})[0] == 400
    assert call("GET", "/workbench/facts", headers={"Authorization": "Bearer wrong"})[0] == 401
    assert call("GET", "/workbench/ontology", headers={"Authorization": "Bearer wrong"})[0] == 401
    assert call("POST", "/workbench/facts", raw=b"[1]")[0] == 400
    off = serve(None)
    assert off("GET", "/workbench/facts")[:2] == (503, {"error": api.FACTS_OFF})
    assert off("GET", "/workbench/ontology")[0] == 200  # the ontology needs no store
    assert off("POST", "/workbench/rag/search", {"query": "x"})[:2] == (503, {"error": api.RAG_OFF})

    def broken():
        raise WorkbenchError("cannot open /secret/path/f.sqlite")

    status, body, _ = serve(broken)("GET", "/workbench/facts")
    assert status == 503 and "/secret" not in json.dumps(body)


def test_rag_ingest_and_search_record_every_search_and_refuse_a_credential(serve, tmp_path):
    path = str(tmp_path / "rag.sqlite")
    call = serve(None, lambda: SqliteRagStore(path))
    text = "loop-engine runs on node-b. hub-mcp depends on loop-engine for runtime facts and retrieval."
    status, body, _ = call("POST", "/workbench/rag/ingest", {"source_ref": "doc:arch", "text": text, "title": "Arch"})
    assert status == 201 and body["created"] is True and body["chunks"] == 1
    assert call("POST", "/workbench/rag/ingest", {"source_ref": "doc:arch", "text": text})[:2][0] == 200
    status, body, _ = call("POST", "/workbench/rag/search", {"query": "what does hub-mcp depend on", "top_k": 3,
                                                              "run_id": "pr-42"})
    assert status == 200 and body["count"] == 1 and body["retrieval_recorded"] is True
    assert body["vector_search_ok"] is False and body["fallback_reason"] == "no_query_embedding"
    assert body["hits"][0]["source_ref"] == "doc:arch"
    with SqliteRagStore(path) as store:
        assert [r["run_id"] for r in store.retrievals()] == ["pr-42"]
    for route, bad in (("ingest", {"source_ref": "doc:x", "text": f"the key is {RAW_KEY}"}),
                       ("ingest", {"source_ref": "doc:x", "text": "   "}), ("ingest", {"text": "no ref"}),
                       ("ingest", {"source_ref": "doc:x", "text": "t", "target_tokens": "9"}),
                       ("ingest", {"source_ref": "doc:x", "text": "t", "extra": 1}),
                       ("search", {"query": ""}), ("search", {"query": "x", "top_k": 21}),
                       ("search", {"query": "x", "run_id": "../x"}), ("search", {"q": "x"})):
        status, body, _ = call("POST", f"/workbench/rag/{route}", bad)
        assert status == 400 and RAW_KEY not in json.dumps(body), (route, bad)
    assert call("POST", "/workbench/rag/search?x=1", {"query": "x"})[0] == 400


def test_the_log_line_keeps_the_knowledge_routes_and_hides_ids_and_queries():
    assert api._logged_line("GET /workbench/ontology HTTP/1.1") == "GET /workbench/ontology HTTP/1.1"
    assert api._logged_line("GET /workbench/facts?subject=host%3Ax HTTP/1.1") == "GET /workbench/facts HTTP/1.1"
    assert api._logged_line("GET /workbench/facts/analyze?op=path HTTP/1.1") == "GET /workbench/facts/analyze HTTP/1.1"
    assert api._logged_line("POST /workbench/rag/search HTTP/1.1") == "POST /workbench/rag/search HTTP/1.1"
    assert api._logged_line("POST /workbench/rag/secret-name HTTP/1.1") == "POST /workbench/rag/* HTTP/1.1"
    assert api._logged_line("GET /workbench/facts/search HTTP/1.1") == "GET /workbench/facts/* HTTP/1.1"
    with pytest.raises(WorkbenchInvalid):
        SqliteRuntimeFactsStore().list_facts(limit=0)
