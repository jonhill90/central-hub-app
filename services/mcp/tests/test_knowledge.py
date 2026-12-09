"""Spec 0041: the knowledge graph's tools. ontology_read answers the bundled ontology; facts_neighbors, facts_path,
facts_blast_radius and facts_contradictions read the notebook's facts and loop-engine's runtime facts together, from
SQLite files and from PostgreSQL 16 (TEST_PG_DSN, a read-only role of its own); rag_search ranks loop-engine's chunks
read-only, or asks loop-engine when loop control is on; facts_assert is an admin-only call to a stand-in for loop-engine
serve's POST /workbench/facts on loopback (this service never imports loop-engine).
"""

import contextlib
import hashlib
import json
import os
import pathlib
import secrets
import sqlite3
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

from hub_mcp import auth, graph, knowledge, loop_control, loops, server

LOOP_SCHEMA = (pathlib.Path(__file__).parent / "loop_schema.sql").read_text(encoding="utf-8")
LOOP_TOKEN = "loop-api-token-0123456789abcdef"
DSN_ENV, GRAPH_DB_ENV, LOOP_ENV = graph.GRAPH_DSN_ENV, graph.GRAPH_DB_ENV, loops.LOOP_DB_ENV
SHA = hashlib.sha256(b"evidence").hexdigest()
RAW_KEY = "sk-ant-api03-" + "Qx7" * 20
NOW = "2026-12-05T09:30:00Z"

# facts-db's three tables (the columns graph.py reads), and loop-engine's runtime_facts, rag_documents and rag_chunks as
# its SQLite stores make them.
GRAPH_TABLES = """
CREATE TABLE entities (entity_id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE evidence (evidence_id TEXT PRIMARY KEY, source_kind TEXT NOT NULL, source_ref TEXT NOT NULL,
  content_sha256 TEXT, observed_at TEXT NOT NULL, notes TEXT);
CREATE TABLE facts (fact_id TEXT PRIMARY KEY, subject_id TEXT NOT NULL, predicate TEXT NOT NULL,
  object_value TEXT NOT NULL, trust_grade TEXT NOT NULL, evidence_id TEXT NOT NULL, valid_from TEXT NOT NULL,
  valid_to TEXT, recorded_at TEXT NOT NULL, superseded_at TEXT, superseded_by TEXT);
"""
SQLITE_LOOP = """
CREATE TABLE runtime_facts (fact_id TEXT PRIMARY KEY, subject TEXT NOT NULL, predicate TEXT NOT NULL,
  object TEXT NOT NULL, trust_grade TEXT NOT NULL, evidence_kind TEXT NOT NULL, evidence_ref TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT, supersedes_fact_id TEXT,
  source_run_id TEXT, actor TEXT NOT NULL DEFAULT 'loop-engine', recorded_at TEXT NOT NULL);
CREATE TABLE rag_documents (doc_id INTEGER PRIMARY KEY AUTOINCREMENT, source_ref TEXT NOT NULL,
  content_sha256 TEXT NOT NULL UNIQUE, title TEXT, recorded_at TEXT NOT NULL);
CREATE TABLE rag_chunks (chunk_id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL, chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL, token_count INTEGER NOT NULL, chunk_sha256 TEXT NOT NULL, embedding_json TEXT);
"""
# The notebook's facts: (fact_id, subject, predicate, object, superseded_at)
NOTEBOOK = [
    ("n1", "svc:web", "reads", "db:facts", None),
    ("n2", "system:central-hub", "includes", "svc:web", None),
    ("n3", "host:node-b", "status", "ready", None),
    ("n4", "svc:web", "version", "1.3.0", "2026-12-04T00:00:00Z"),  # superseded in the notebook: not in force
]
# The runtime facts: (fact_id, subject, predicate, object, supersedes, minute)
RUNTIME = [
    ("rf-00000001", "svc:loop-engine", "runs_on", "host:node-b", None, 1),
    ("rf-00000002", "svc:hub-mcp", "depends_on", "svc:loop-engine", None, 2),
    ("rf-00000003", "agent:builder-core", "uses", "svc:hub-mcp", None, 3),
    ("rf-00000004", "svc:loop-engine", "writes", "db:facts", None, 4),
    ("rf-00000005", "host:node-b", "status", "degraded", None, 5),
    ("rf-00000006", "svc:hub-mcp", "version", "0.1.0", None, 6),
    ("rf-00000007", "svc:hub-mcp", "version", "0.2.0", "rf-00000006", 7),
    ("rf-00000008", "task:spec0041", "blocked_by", "svc:hub-mcp", None, 8),
]
CHUNKS = [("doc:arch", "loop-engine runs on node-b and writes the runtime facts"),
          ("doc:mcp", "hub-mcp depends on loop-engine for retrieval and facts; hub-mcp reads them read-only")]


def at(minute: int) -> str:
    return f"2026-12-05T09:{minute:02d}:00.000000+00:00"


def graph_rows():
    yield "evidence", ("evidence_id", "source_kind", "source_ref", "content_sha256", "observed_at", "notes"), (
        "ev1", "notebook", "note.md", SHA, NOW, None)
    for fid, s, p, o, gone in NOTEBOOK:
        yield "facts", ("fact_id", "subject_id", "predicate", "object_value", "trust_grade", "evidence_id",
                        "valid_from", "valid_to", "recorded_at", "superseded_at", "superseded_by"), (
            fid, s, p, o, "sourced", "ev1", NOW, None, NOW, gone, None)


def loop_rows():
    for fid, s, p, o, sup, minute in RUNTIME:
        yield "runtime_facts", ("fact_id", "subject", "predicate", "object", "trust_grade", "evidence_kind",
                                "evidence_ref", "evidence_sha256", "valid_from", "supersedes_fact_id", "recorded_at"), (
            fid, s, p, o, "measured_live", "probe", "probe:x", SHA, at(minute), sup, at(minute))
    for i, (ref, text) in enumerate(CHUNKS, start=1):
        sha = hashlib.sha256(text.encode()).hexdigest()
        yield "rag_documents", ("doc_id", "source_ref", "content_sha256", "recorded_at"), (i, ref, sha, at(i))
        yield "rag_chunks", ("chunk_id", "doc_id", "chunk_index", "content", "token_count", "chunk_sha256"), (
            i, i, 0, text, len(text.split()), sha)


def build(path, script, rows) -> None:
    con = sqlite3.connect(path)
    con.executescript(script)
    for table, columns, values in rows():
        con.execute(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' * len(values))})", values)
    con.commit()
    con.close()


@pytest.fixture
def clean_env(monkeypatch):
    for name in (DSN_ENV, GRAPH_DB_ENV, LOOP_ENV, "PGPASSWORD", "PGPASSFILE", loop_control.URL_ENV,
                 loop_control.TOKEN_FILE_ENV, loop_control.ADMIN_GROUPS_ENV):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(auth, "_http_app_built", False)
    return monkeypatch


@pytest.fixture
def lite(clean_env, tmp_path):
    g, lp = tmp_path / "graph.sqlite", tmp_path / "loop.sqlite"
    build(g, GRAPH_TABLES, graph_rows)
    build(lp, SQLITE_LOOP, loop_rows)
    clean_env.setenv(GRAPH_DB_ENV, str(g))
    clean_env.setenv(LOOP_ENV, str(lp))
    return g, lp


@contextlib.contextmanager
def caller(groups):
    token = auth._caller.set(frozenset(groups))
    try:
        yield
    finally:
        auth._caller.reset(token)


# ---------- the ontology ----------

def test_ontology_read_is_the_bundled_version_2_contract():
    answer = knowledge.ontology_read()
    assert answer["available"] is True and answer["version"] == "2.0"
    assert answer["ontology"] == json.loads(knowledge.ONTOLOGY_FILE.read_text(encoding="utf-8"))
    assert knowledge.SINGLE_VALUED == {"status", "version", "verdict", "model", "delivered_receipt"}
    assert knowledge.DEPENDENCY == ("runs_on", "reads", "writes", "depends_on", "uses", "blocked_by", "includes")
    assert knowledge.entity_kind("loop-run:pr-42") == "loop-run" and knowledge.entity_kind("planet:x") is None


# ---------- the reads, from SQLite ----------

def test_the_tools_read_notebook_and_runtime_facts_as_one_graph(lite):
    hood = knowledge.facts_neighbors("svc:loop-engine")
    assert hood["available"] is True and hood["sources"]["notebook"] == {"available": True, "facts": 3,
                                                                         "truncated": False}
    assert hood["sources"]["runtime"]["facts"] == 8 and hood["sources"]["runtime"]["store"] == "sqlite"
    assert [n["entity"] for n in hood["nodes"]] == ["svc:loop-engine", "db:facts", "host:node-b", "svc:hub-mcp"]
    two = knowledge.facts_neighbors("svc:loop-engine", depth=2)
    assert {"svc:web", "agent:builder-core", "task:spec0041"} <= {n["entity"] for n in two["nodes"]}
    node = knowledge.facts_neighbors("host:node-b")
    assert sorted((v["object"], v["source"]) for v in node["values"]) == [("degraded", "runtime"), ("ready", "notebook")]

    path = knowledge.facts_path("agent:builder-core", "system:central-hub")
    assert path["hops"] == 5 and [(s["predicate"], s["direction"], s["source"]) for s in path["path"]] == [
        ("uses", "forward", "runtime"), ("depends_on", "forward", "runtime"), ("writes", "forward", "runtime"),
        ("reads", "backward", "notebook"), ("includes", "backward", "notebook")]
    assert knowledge.facts_path("agent:builder-core", "system:central-hub", max_hops=4)["found"] is False

    blast = knowledge.facts_blast_radius("host:node-b")
    assert [(i["entity"], i["hops"], i["via"]["predicate"]) for i in blast["impacted"]] == [
        ("svc:loop-engine", 1, "runs_on"), ("svc:hub-mcp", 2, "depends_on"), ("agent:builder-core", 3, "uses"),
        ("task:spec0041", 3, "blocked_by")]

    found = knowledge.facts_contradictions()
    assert found["count"] == 1 and found["contradictions"][0]["objects"] == ["degraded", "ready"]
    assert {f["source"] for f in found["contradictions"][0]["facts"]} == {"notebook", "runtime"}
    # A superseded runtime version (0.1.0) and a superseded notebook one (1.3.0) contradict nothing.


def test_one_source_alone_answers_and_says_the_other_is_off(clean_env, tmp_path):
    lp = tmp_path / "loop.sqlite"
    build(lp, SQLITE_LOOP, loop_rows)
    clean_env.setenv(LOOP_ENV, str(lp))
    answer = knowledge.facts_blast_radius("host:node-b")
    assert answer["available"] is True and answer["sources"]["notebook"] == {"available": False,
                                                                             "reason": "not_configured"}
    assert answer["count"] == 4  # the same four: none of them came from the notebook
    clean_env.delenv(LOOP_ENV)
    assert knowledge.facts_contradictions() == {"available": False, "reason": "no_fact_source", "sources": {
        "notebook": {"available": False, "reason": "not_configured"},
        "runtime": {"available": False, "reason": "not_configured"}}}


@pytest.mark.parametrize("call", [
    lambda: knowledge.facts_neighbors(""), lambda: knowledge.facts_neighbors("x" * 257),
    lambda: knowledge.facts_neighbors("svc:x", depth=3), lambda: knowledge.facts_neighbors("svc:x\n"),
    lambda: knowledge.facts_path("svc:x", "svc:y", max_hops=9), lambda: knowledge.facts_blast_radius("svc:x", 0),
    lambda: knowledge.facts_contradictions(limit=0), lambda: knowledge.rag_search(""),
    lambda: knowledge.rag_search("x", top_k=21),
])
def test_bad_read_arguments_raise_before_any_store_is_opened(clean_env, call):
    def refuse(*a, **k):
        raise AssertionError("a store was opened")
    clean_env.setattr(loops.sqlite3, "connect", refuse)
    clean_env.setattr(graph.sqlite3, "connect", refuse)
    with pytest.raises(ValueError):
        call()


def test_rag_search_is_read_only_without_loop_control_and_records_nothing(lite):
    before = pathlib.Path(lite[1]).read_bytes()
    answer = knowledge.rag_search("what does hub-mcp depend on", top_k=3)
    assert (answer["mode"], answer["retrieval_recorded"], answer["store"]) == ("read_only", False, "sqlite")
    assert [h["source_ref"] for h in answer["hits"]] == ["doc:mcp"]
    assert answer["hits"][0]["content_sha256"] == hashlib.sha256(CHUNKS[1][1].encode()).hexdigest()
    assert knowledge.rag_search("zebra")["hits"] == []
    assert knowledge.rag_search("what does quantum_flux_capacitor depend on")["hits"] == []
    assert knowledge.rag_search("the of and on")["hits"] == []
    assert pathlib.Path(lite[1]).read_bytes() == before


def test_rag_search_read_only_boosts_canonical_refs_preserves_ids_and_abstains(clean_env, tmp_path):
    lp = tmp_path / "canon.sqlite"
    docs = [
        ("04-resources/04r-repos/vps-link.md", "D-0046 requires VPS secrets on host with strict permissions"),
        ("01-notes/01r-research/vps-draft.md", "D-0046 requires VPS secrets on host with strict permissions."),
        ("docs/decisions/D-0046-vps-secrets.md", "D-0046 requires VPS secrets on host with strict permissions!"),
        ("01-notes/01h-handbook/standards.md", "STD-0006 mandates strict FOSS tooling with an exit path"),
        ("03-areas/distractor.md", "Appendix D lists 0046 unrelated items"),
    ]

    def rows():
        for i, (ref, text) in enumerate(docs, start=1):
            sha = hashlib.sha256(text.encode()).hexdigest()
            yield "rag_documents", ("doc_id", "source_ref", "content_sha256", "recorded_at"), (i, ref, sha, at(i))
            yield "rag_chunks", ("chunk_id", "doc_id", "chunk_index", "content", "token_count", "chunk_sha256"), (
                i, i, 0, text, len(text.split()), sha)

    build(lp, SQLITE_LOOP, rows)
    clean_env.setenv(LOOP_ENV, str(lp))

    ranked = knowledge.rag_search("D-0046 VPS secrets", top_k=5)
    assert [h["source_ref"] for h in ranked["hits"]] == [
        "docs/decisions/D-0046-vps-secrets.md",
        "01-notes/01r-research/vps-draft.md",
        "04-resources/04r-repos/vps-link.md",
    ]
    assert [h["source_ref"] for h in knowledge.rag_search("STD-0006")["hits"]] == [
        "01-notes/01h-handbook/standards.md",
    ]
    # Adversarial OOV / missing explicit ID / stopwords-only must abstain with hits: [].
    for query in (
        "D-9999 VPS secrets",
        "what does quantum_flux_capacitor depend on",
        "the policy of quantum_unicorn on mars",
        "the of and on",
    ):
        assert knowledge.rag_search(query)["hits"] == [], query


def test_rank_pg_post_filter_abstains_on_oov_and_boosts_canonical_refs():
    pg_rows = [
        (1, 1, 0, "01-notes/01r-research/vps.md", "a" * 64, "D-0046 keeps VPS secrets on host", 0.5, 10),
        (2, 2, 0, "docs/decisions/D-0046.md", "b" * 64, "D-0046 keeps VPS secrets on host", 0.5, 10),
        (3, 3, 0, "04-resources/04r-repos/vps.md", "c" * 64, "D-0046 keeps VPS secrets on host", 0.5, 10),
        (4, 4, 0, "03-areas/distractor.md", "d" * 64, "Section D lists 0046 items", 0.4, 10),
    ]
    hits = knowledge._rank_pg(pg_rows, knowledge._terms("D-0046 VPS secrets"), top_k=5)
    assert [h["source_ref"] for h in hits] == [
        "docs/decisions/D-0046.md",
        "01-notes/01r-research/vps.md",
        "04-resources/04r-repos/vps.md",
    ]
    assert knowledge._rank_pg(pg_rows, knowledge._terms("D-9999 VPS secrets"), top_k=5) == []
    assert knowledge._rank_pg(pg_rows, knowledge._terms("what does quantum_flux_capacitor keep on"), top_k=5) == []


def test_pg_terms_strict_ascii_and_stopword_only_fallback(clean_env, tmp_path):
    assert knowledge._pg_terms(knowledge._terms("foo_bar café")) == ["foo", "bar", "caf"]
    assert knowledge._pg_terms(knowledge._terms("D-0046 quantum_flux_capacitor 証拠")) == [
        "d", "0046", "quantum", "flux", "capacitor",
    ]
    assert knowledge._pg_terms(knowledge._terms("証拠")) == []
    assert knowledge._pg_terms(knowledge._terms("what is on")) == ["what", "is", "on"]
    assert knowledge.PG_CANDIDATES_MIN == 50

    # Stopword-only queries fall back to raw query terms instead of falsely triggering OOV when terms exist.
    lp = tmp_path / "stop.sqlite"
    docs = [
        ("docs/runbooks/status.md", "what is on the schedule for node-b"),
        ("docs/runbooks/other.md", "deployment checklist without matching phrases"),
    ]

    def rows():
        for i, (ref, text) in enumerate(docs, start=1):
            sha = hashlib.sha256(text.encode()).hexdigest()
            yield "rag_documents", ("doc_id", "source_ref", "content_sha256", "recorded_at"), (i, ref, sha, at(i))
            yield "rag_chunks", ("chunk_id", "doc_id", "chunk_index", "content", "token_count", "chunk_sha256"), (
                i, i, 0, text, len(text.split()), sha)

    build(lp, SQLITE_LOOP, rows)
    clean_env.setenv(LOOP_ENV, str(lp))
    sw = knowledge.rag_search("what is on", top_k=3)
    assert [h["source_ref"] for h in sw["hits"]] == ["docs/runbooks/status.md"]

    pg_rows = [
        (1, 1, 0, "docs/runbooks/status.md", "a" * 64, "what is on the schedule for node-b", 0.5, 2),
        (2, 2, 0, "docs/runbooks/other.md", "b" * 64, "deployment checklist without matching phrases", 0.1, 2),
    ]
    pg_sw = knowledge._rank_pg(pg_rows, knowledge._terms("what is on"), top_k=3)
    assert [h["source_ref"] for h in pg_sw] == ["docs/runbooks/status.md"]
    assert knowledge._rank_pg(pg_rows, knowledge._terms("foo_bar café"), top_k=3) == []


def test_the_server_lists_and_calls_the_knowledge_tools(lite):
    import asyncio

    async def run():
        tools = {t.name for t in await server.mcp.list_tools()}
        assert {"ontology_read", "facts_neighbors", "facts_path", "facts_blast_radius", "facts_contradictions",
                "rag_search", "facts_assert"} <= tools
        res = await server.mcp.call_tool("facts_contradictions", {})
        content = res[0] if isinstance(res, tuple) else res.content
        return json.loads("".join(c.text for c in content if c.type == "text"))

    assert asyncio.run(run())["count"] == 1


# ---------- the reads, from PostgreSQL 16 ----------

ADMIN_DSN = os.environ.get("TEST_PG_DSN", "").strip()
PREFIX = "hubmcp_kg_"


@pytest.fixture(scope="module")
def pg_kg(tmp_path_factory):
    """facts-db's three tables in public and tests/loop_schema.sql, both with the rows above, and a read-only login role
    granted SELECT on facts, entities, evidence, runtime_facts, rag_documents and rag_chunks only."""
    if not ADMIN_DSN:
        if os.environ.get("HUB_MCP_REQUIRE_PG") == "1":
            pytest.fail("HUB_MCP_REQUIRE_PG=1 but TEST_PG_DSN is not set")
        pytest.skip("TEST_PG_DSN is not set (no PostgreSQL 16 server)")
    keys = conninfo_to_dict(ADMIN_DSN)
    host, port = keys.get("host", "127.0.0.1"), str(keys.get("port", "5432"))
    password = secrets.token_hex(12)
    pgpass = tmp_path_factory.mktemp("kg-pg") / "pgpass"
    pgpass.write_text(f"{host}:*:*:kg_reader:{password}\n")
    pgpass.chmod(0o600)
    db = PREFIX + secrets.token_hex(4)

    def admin(name="postgres"):
        return psycopg.connect(ADMIN_DSN, dbname=name, autocommit=True)

    with admin() as con:
        con.execute("DROP ROLE IF EXISTS kg_reader")
        con.execute(sql.SQL("CREATE ROLE kg_reader LOGIN PASSWORD {}").format(sql.Literal(password)))
        con.execute("ALTER ROLE kg_reader SET default_transaction_read_only = on")
        con.execute(sql.SQL("CREATE DATABASE {} TEMPLATE template0 ENCODING 'UTF8'").format(sql.Identifier(db)))
        con.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO kg_reader").format(sql.Identifier(db)))
    try:
        with admin(db) as con:
            con.execute(GRAPH_TABLES)
            con.execute(LOOP_SCHEMA)
            casts = {"valid_from": "::timestamptz", "recorded_at": "::timestamptz"}
            for table, columns, values in graph_rows():
                con.execute(f"INSERT INTO public.{table} ({', '.join(columns)}) VALUES ({', '.join(['%s'] * len(values))})",
                            values)
            for table, columns, values in loop_rows():
                marks = ", ".join("%s" + casts.get(c, "") for c in columns)
                con.execute(f"INSERT INTO loop.{table} ({', '.join(columns)}) OVERRIDING SYSTEM VALUE VALUES ({marks})"
                            if table.startswith("rag_") else
                            f"INSERT INTO loop.{table} ({', '.join(columns)}) VALUES ({marks})", values)
            con.execute("GRANT USAGE ON SCHEMA loop TO kg_reader")
            con.execute("GRANT SELECT ON public.facts, public.entities, public.evidence TO kg_reader")
            con.execute("GRANT SELECT ON loop.runtime_facts, loop.rag_documents, loop.rag_chunks TO kg_reader")
        yield {"dsn": f"host={host} port={port} dbname={db} user=kg_reader sslmode=disable", "pgpass": pgpass,
               "admin": lambda: admin(db)}
    finally:
        with admin() as con:
            con.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(db)))
            con.execute("DROP ROLE IF EXISTS kg_reader")


@pytest.fixture
def on_pg(pg_kg, clean_env):
    clean_env.setenv("PGPASSFILE", str(pg_kg["pgpass"]))
    clean_env.setenv(DSN_ENV, pg_kg["dsn"])
    return pg_kg


PG_CASES = [
    lambda: knowledge.facts_neighbors("svc:loop-engine", 2), lambda: knowledge.facts_neighbors("host:node-b"),
    lambda: knowledge.facts_path("agent:builder-core", "system:central-hub"),
    lambda: knowledge.facts_blast_radius("host:node-b"), lambda: knowledge.facts_blast_radius("db:facts", 2),
    lambda: knowledge.facts_contradictions(),
]


def _strip(answer: dict) -> dict:
    """An answer without what differs by store: the runtime source's store name and the facts' recorded_at text."""
    out = json.loads(json.dumps(answer))
    out.get("sources", {}).get("runtime", {}).pop("store", None)
    for c in out.get("contradictions", []):
        for f in c["facts"]:
            f.pop("recorded_at", None)
    return out


@pytest.mark.parametrize("case", range(len(PG_CASES)))
def test_pg_answers_equal_sqlite_for_the_same_rows(on_pg, clean_env, tmp_path, case):
    from_pg = PG_CASES[case]()
    assert from_pg["available"] is True and from_pg["sources"]["runtime"]["store"] == "postgres"
    g, lp = tmp_path / "graph.sqlite", tmp_path / "loop.sqlite"
    build(g, GRAPH_TABLES, graph_rows)
    build(lp, SQLITE_LOOP, loop_rows)
    clean_env.delenv(DSN_ENV)
    clean_env.setenv(GRAPH_DB_ENV, str(g))
    clean_env.setenv(LOOP_ENV, str(lp))
    assert _strip(from_pg) == _strip(PG_CASES[case]())


def test_pg_rag_search_ranks_by_full_text_and_the_reader_cannot_write(on_pg):
    answer = knowledge.rag_search("hub-mcp retrieval", top_k=2)
    assert (answer["mode"], answer["store"], answer["retrieval_recorded"]) == ("read_only", "postgres", False)
    assert answer["hits"][0]["source_ref"] == "doc:mcp"
    assert knowledge.rag_search("what does quantum_flux_capacitor depend on", top_k=3)["hits"] == []
    assert knowledge.rag_search("foo_bar café", top_k=3)["hits"] == []
    assert knowledge.rag_search("what is on", top_k=3)["hits"] == []
    assert knowledge.rag_search("the of and on", top_k=3)["hits"] == []
    with psycopg.connect(on_pg["dsn"], autocommit=True) as con:
        for statement in ("UPDATE loop.runtime_facts SET object = 'x'", "DELETE FROM loop.runtime_facts",
                          "SELECT count(*) FROM loop.rag_retrievals"):
            with pytest.raises(psycopg.Error):
                con.execute(statement)
    assert os.environ[DSN_ENV] not in json.dumps(knowledge.facts_contradictions())


def test_pg_without_runtime_facts_is_the_notebook_alone(on_pg, clean_env):
    with on_pg["admin"]() as con:
        con.execute("REVOKE SELECT ON loop.runtime_facts FROM kg_reader")
    try:
        answer = knowledge.facts_contradictions()
        assert answer["sources"]["runtime"] == {"available": False, "reason": "loop_schema_unreadable"}
        assert answer["sources"]["notebook"]["available"] is True and answer["count"] == 0
    finally:
        with on_pg["admin"]() as con:
            con.execute("GRANT SELECT ON loop.runtime_facts TO kg_reader")


# ---------- the assertion, through loop-engine ----------

class MockFacts:
    """loop-engine serve's /workbench/facts and /workbench/rag/search, scripted: a fact is checked roughly and kept."""

    def __init__(self):
        self.requests, self.facts = [], {}
        mock = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def do_POST(self):  # noqa: N802
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0") or 0))
                body = json.loads(raw) if raw else None
                mock.requests.append({"path": self.path, "headers": dict(self.headers), "body": body})
                if self.headers.get("Authorization") != f"Bearer {LOOP_TOKEN}":
                    status, answer = 401, {"error": "unauthorized"}
                else:
                    status, answer = mock.route(self.path, body)
                data = json.dumps(answer).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def route(self, path, body):
        if path == "/workbench/rag/search":
            return 200, {"query": body["query"], "hits": [], "count": 0, "retrieval_id": 7, "retrieval_recorded": True}
        if not knowledge.entity_kind(body["subject"]):
            return 400, {"error": "the fact does not fit the ontology: subject is an entity key",
                         "errors": [{"field": "subject", "code": "unknown_entity_kind", "message": "subject is ..."}]}
        old = body.get("supersedes_fact_id")
        if old and any(f.get("supersedes_fact_id") == old for f in self.facts.values()):
            return 409, {"error": "the fact is already superseded; supersede the fact that replaced it"}
        fid = f"rf-{len(self.facts) + 1:08x}"
        self.facts[fid] = {**body, "fact_id": fid}
        return 201, {"fact": self.facts[fid]}

    def __enter__(self):
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def facts_api(clean_env, tmp_path):
    token_file = tmp_path / "loop-token"
    token_file.write_text(LOOP_TOKEN + "\n")
    with MockFacts() as mock:
        clean_env.setenv(loop_control.URL_ENV, mock.url)
        clean_env.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        yield mock


ASSERT = {"subject": "host:node-b", "predicate": "status", "object": "ready", "trust_grade": "measured_live",
          "evidence_kind": "probe", "evidence_ref": "probe:kubectl", "evidence_sha256": SHA}


def test_facts_assert_is_off_unconfigured_and_admin_only(clean_env, facts_api):
    clean_env.delenv(loop_control.URL_ENV)
    assert knowledge.facts_assert(**ASSERT) == {"available": False, "reason": "loop_control_not_configured"}
    clean_env.setenv(loop_control.URL_ENV, facts_api.url)
    with caller({"lab-viewers"}):
        assert knowledge.facts_assert(**ASSERT) == {"available": False, "reason": "forbidden_admin_required"}
    assert facts_api.requests == []


def test_facts_assert_posts_the_fact_and_passes_refusals_on(facts_api):
    with caller({"lab-admins"}):
        made = knowledge.facts_assert(**ASSERT)
        assert (made["ok"], made["status"]) == (True, 201)
        sent = facts_api.requests[-1]
        assert sent["path"] == "/workbench/facts" and sent["body"] == {**ASSERT, "actor": "hub-mcp"}
        fid = made["result"]["fact"]["fact_id"]
        by_text = knowledge.facts_assert(**{**ASSERT, "evidence_sha256": None}, evidence_text="kubectl: Ready",
                                         supersedes_fact_id=fid, actor="agent-rex")
        assert by_text["ok"] is True and facts_api.requests[-1]["body"]["evidence_text"] == "kubectl: Ready"
        again = knowledge.facts_assert(**ASSERT, supersedes_fact_id=fid)
        assert (again["ok"], again["status"], again["reason"]) == (False, 409, "conflict")
        refused = knowledge.facts_assert(**{**ASSERT, "subject": "planet:earth"})
        assert (refused["status"], refused["reason"]) == (400, "bad_request") and refused["errors"]


@pytest.mark.parametrize("change", [
    {"predicate": "flies"}, {"trust_grade": "great"}, {"evidence_kind": "rumour"}, {"evidence_sha256": "abc"},
    {"evidence_sha256": None}, {"evidence_text": "both"}, {"object": "a\nb"}, {"object": "x" * 501},
    {"supersedes_fact_id": "f-1"}, {"source_run_id": "../x"}, {"actor": "bad actor"}, {"subject": ""},
])
def test_facts_assert_refuses_a_bad_shape_before_any_call(facts_api, change):
    with caller({"lab-admins"}), pytest.raises(ValueError):
        knowledge.facts_assert(**{**ASSERT, **change})
    assert facts_api.requests == []


def test_rag_search_with_loop_control_on_is_loop_engines_audited_search(facts_api):
    with caller({"lab-viewers"}):  # a read: any signed-in caller
        answer = knowledge.rag_search("hub-mcp", top_k=2)
    assert (answer["mode"], answer["ok"], answer["result"]["retrieval_recorded"]) == ("audited", True, True)
    assert facts_api.requests[-1]["body"] == {"query": "hub-mcp", "top_k": 2}
    assert RAW_KEY not in json.dumps(answer) and LOOP_TOKEN not in json.dumps(answer)
