"""graph_query / graph_stats over temporary SQLite files (spec 2026-12-hub-mcp-bitemporal-graph-read)."""

import asyncio
import hashlib
import json
import os
import sqlite3

import pytest

from hub_mcp import graph

SCHEMA_SQL = """
CREATE TABLE entities (
    entity_id  TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    label      TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE evidence (
    evidence_id    TEXT PRIMARY KEY,
    source_kind    TEXT NOT NULL,
    source_ref     TEXT NOT NULL,
    content_sha256 TEXT,
    observed_at    TEXT NOT NULL,
    notes          TEXT
);
CREATE TABLE facts (
    fact_id       TEXT PRIMARY KEY,
    subject_id    TEXT NOT NULL REFERENCES entities(entity_id),
    predicate     TEXT NOT NULL,
    object_value  TEXT NOT NULL,
    trust_grade   TEXT NOT NULL CHECK (trust_grade IN ('measured_live', 'sourced', 'inferred', 'not_tested')),
    evidence_id   TEXT NOT NULL REFERENCES evidence(evidence_id),
    valid_from    TEXT NOT NULL,
    valid_to      TEXT,
    recorded_at   TEXT NOT NULL,
    superseded_at TEXT,
    superseded_by TEXT REFERENCES facts(fact_id)
);
"""

T0, T1 = "2026-11-01T10:00:00Z", "2026-11-01T12:00:00Z"
BEFORE, AFTER = "2026-11-01T11:00:00Z", "2026-11-01T13:00:00Z"


def _fact(con, fact_id, subject, predicate, value, grade, evidence_id="ev1", valid_from=T0, recorded_at=T0,
          valid_to=None, superseded_at=None, superseded_by=None):
    con.execute(
        "INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (fact_id, subject, predicate, value, grade, evidence_id, valid_from, valid_to, recorded_at,
         superseded_at, superseded_by),
    )


def _build(path, schema=SCHEMA_SQL):
    con = sqlite3.connect(path)
    con.executescript(schema)
    con.commit()
    return con


@pytest.fixture
def db(tmp_path, monkeypatch):
    """A small graph: task:a status superseded at T1 (G3), four grades (G5), one orphan fact (G4)."""
    path = tmp_path / "graph.sqlite"
    con = _build(path)
    for eid in ("task:a", "task:b", "task:c", "task:d"):
        con.execute("INSERT INTO entities VALUES (?, 'task', ?, ?)", (eid, eid.upper(), T0))
    con.execute("INSERT INTO evidence VALUES ('ev1', 'receipt', 'run-1/receipt.json', 'aa', ?, 'first')", (T0,))
    con.execute("INSERT INTO evidence VALUES ('ev2', 'receipt', 'run-2/receipt.json', NULL, ?, NULL)", (T1,))
    _fact(con, "f1", "task:a", "status", "failed", "measured_live", valid_to=T1, superseded_at=T1,
          superseded_by="f2")
    _fact(con, "f2", "task:a", "status", "done", "measured_live", "ev2", valid_from=T1, recorded_at=T1)
    _fact(con, "f3", "task:b", "status", "done", "sourced")
    _fact(con, "f4", "task:c", "status", "done", "inferred")
    _fact(con, "f5", "task:d", "status", "done", "not_tested")
    # G4: foreign keys are off on this connection (SQLite's default), so an orphan can be written.
    _fact(con, "orphan", "task:a", "owner", "nobody", "measured_live", "ev-missing")
    con.commit()
    con.close()
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(path))
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    yield path
    assert hashlib.sha256(path.read_bytes()).hexdigest() == before, "the graph file changed"


def _ids(answer):
    return [f["fact_id"] for f in answer["facts"]]


# ---------- absent graph ----------

@pytest.mark.parametrize("value", [None, "", "   "])
def test_unset_or_empty_is_unavailable(monkeypatch, value):
    if value is None:
        monkeypatch.delenv(graph.GRAPH_DB_ENV, raising=False)
    else:
        monkeypatch.setenv(graph.GRAPH_DB_ENV, value)
    for answer in (graph.query(), graph.stats()):
        assert answer["available"] is False
        assert graph.GRAPH_DB_ENV in answer["reason"]


def test_missing_file_is_unavailable(tmp_path, monkeypatch):
    missing = tmp_path / "secret-dir" / "nothing.sqlite"
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(missing))
    for answer in (graph.query(), graph.stats()):
        assert answer["available"] is False
        assert "secret-dir" not in answer["reason"]
    assert not missing.exists()


# ---------- present but wrong: errors that never name the path ----------

def _refused(match):
    for call in (graph.query, graph.stats):
        with pytest.raises(ValueError, match=match) as exc:
            call()
        assert "secret-dir" not in str(exc.value)


def test_directory_is_refused(tmp_path, monkeypatch):
    d = tmp_path / "secret-dir"
    d.mkdir()
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(d))
    _refused("not a regular file")


@pytest.mark.skipif(not os.path.exists("/dev/null"), reason="needs /dev/null")
def test_device_is_refused(monkeypatch):
    monkeypatch.setenv(graph.GRAPH_DB_ENV, "/dev/null")
    _refused("not a regular file")


def test_symlink_counts_by_target(db, tmp_path, monkeypatch):
    link = tmp_path / "link.sqlite"
    link.symlink_to(db)
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(link))
    assert graph.stats()["facts"] == 6
    d = tmp_path / "secret-dir"
    d.mkdir()
    dir_link = tmp_path / "dir-link"
    dir_link.symlink_to(d)
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(dir_link))
    _refused("not a regular file")


def test_not_sqlite_is_refused(tmp_path, monkeypatch):
    f = tmp_path / "secret-dir" / "notes.txt"
    f.parent.mkdir()
    f.write_text("this is not a database, just text " * 200)
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(f))
    _refused("not a SQLite database")


def test_missing_table_is_named(tmp_path, monkeypatch):
    path = tmp_path / "secret-dir" / "g.sqlite"
    path.parent.mkdir()
    _build(path, SCHEMA_SQL.split("CREATE TABLE facts")[0]).close()
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(path))
    _refused("no table facts")


def test_missing_column_is_named(tmp_path, monkeypatch):
    path = tmp_path / "secret-dir" / "g.sqlite"
    path.parent.mkdir()
    _build(path, SCHEMA_SQL.replace("    notes          TEXT\n", "    other          TEXT\n")).close()
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(path))
    _refused("table evidence has no column notes")


def test_extra_tables_and_columns_are_ignored(tmp_path, monkeypatch):
    path = tmp_path / "g.sqlite"
    _build(path, SCHEMA_SQL.replace("    notes          TEXT\n", "    notes          TEXT,\n    extra TEXT\n")
           + "CREATE TABLE other (x TEXT); CREATE INDEX facts_extra ON facts (recorded_at);").close()
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(path))
    assert graph.stats()["facts"] == 0


# ---------- read-only (D-0046 rule 21) ----------

@pytest.mark.parametrize("sql", [
    "INSERT INTO entities VALUES ('x', 'k', 'l', '2026-11-01T00:00:00Z')",
    "UPDATE facts SET object_value = 'x'",
    "DELETE FROM facts",
    "DROP TABLE facts",
    "CREATE TEMP TABLE t (x TEXT)",
])
def test_connection_refuses_writes(db, sql):
    con = graph.connect(str(db))
    try:
        with pytest.raises(sqlite3.OperationalError):
            con.execute(sql)
        assert con.execute("PRAGMA query_only").fetchone()[0] == 1
        assert con.execute("PRAGMA trusted_schema").fetchone()[0] == 0
    finally:
        con.close()


def test_mode_ro_refuses_writes_without_query_only(db):
    con = graph.connect(str(db))
    try:
        con.execute("PRAGMA query_only = OFF")
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            con.execute("DELETE FROM facts")
    finally:
        con.close()


def test_path_with_uri_characters_opens_read_only(tmp_path, monkeypatch):
    path = tmp_path / "a dir?mode=rwc#x%20" / "g.sqlite"
    path.parent.mkdir()
    _build(path).close()
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(path))
    assert graph.stats()["facts"] == 0
    con = graph.connect(str(path))
    try:
        with pytest.raises(sqlite3.OperationalError):
            con.execute("DELETE FROM facts")
    finally:
        con.close()


# ---------- G3: bi-temporal time travel ----------

def test_g3_default_returns_only_current_fact(db):
    answer = graph.query(subject="task:a", predicate="status")
    assert _ids(answer) == ["f2"]
    assert answer["facts"][0]["object_value"] == "done"
    assert answer["filters"]["recorded_at"] is not None
    assert answer["filters"]["valid_at"] is None


def test_g3_valid_at_before_and_after_supersession(db):
    assert _ids(graph.query(subject="task:a", predicate="status", valid_at=BEFORE)) == ["f1"]
    assert _ids(graph.query(subject="task:a", predicate="status", valid_at=AFTER)) == ["f2"]
    assert _ids(graph.query(subject="task:a", predicate="status", valid_at=T1)) == ["f2"]


def test_g3_recorded_at_before_and_after_supersession(db):
    assert _ids(graph.query(subject="task:a", predicate="status", recorded_at=BEFORE)) == ["f1"]
    answer = graph.query(subject="task:a", predicate="status", recorded_at=AFTER)
    assert _ids(answer) == ["f2"]
    assert _ids(graph.query(subject="task:a", predicate="status", recorded_at=T1)) == ["f2"]
    assert answer["filters"]["recorded_at"] == AFTER


def test_g3_superseded_fact_keeps_its_closing_columns(db):
    fact = graph.query(subject="task:a", predicate="status", recorded_at=BEFORE)["facts"][0]
    assert (fact["valid_to"], fact["superseded_at"], fact["superseded_by"]) == (T1, T1, "f2")


def test_g3_both_times_combine(db):
    assert _ids(graph.query(subject="task:a", predicate="status", valid_at=BEFORE, recorded_at=AFTER)) == []
    assert _ids(graph.query(subject="task:a", predicate="status", valid_at=AFTER, recorded_at=BEFORE)) == []


def test_offset_time_is_normalised_to_utc(db):
    answer = graph.query(subject="task:a", predicate="status", valid_at="2026-11-01T13:00:00+02:00")
    assert answer["filters"]["valid_at"] == BEFORE
    assert _ids(answer) == ["f1"]
    assert graph.utc_time("t", "2026-11-01T06:30:00-05:30") == "2026-11-01T12:00:00Z"


@pytest.mark.parametrize("bad", [
    "2026-11-01T10:00:00", "2026-11-01T10:00:00.5Z", "2026-12-01", "not a time", "2026-13-01T10:00:00Z",
    "2026-11-01T10:00:00+24:00", "2026-12-01 10:00:00Z", "2026-11-01T10:00:00z", 5, "",
])
def test_bad_time_is_refused(db, bad):
    for name in ("valid_at", "recorded_at"):
        with pytest.raises(ValueError, match=name):
            graph.query(**{name: bad})


# ---------- G4: evidence required ----------

def test_g4_each_fact_carries_its_evidence_row(db):
    answer = graph.query(subject="task:a", predicate="status", valid_at=BEFORE)
    assert answer["facts"][0]["evidence"] == {
        "evidence_id": "ev1", "source_kind": "receipt", "source_ref": "run-1/receipt.json",
        "content_sha256": "aa", "observed_at": T0, "notes": "first",
    }
    assert set(answer["facts"][0]) == set(graph.FACT_COLUMNS) | {"evidence"}


def test_g4_orphan_fact_is_never_returned(db):
    assert _ids(graph.query(subject="task:a", predicate="owner")) == []
    assert "orphan" not in _ids(graph.query(limit=200))
    assert "orphan" not in _ids(graph.query(valid_at=AFTER, limit=200))
    assert graph.stats()["facts"] == 6  # graph_stats counts every fact row


# ---------- G5: trust grades ----------

def test_g5_order_is_by_grade_first(db):
    answer = graph.query(predicate="status", limit=200)
    assert _ids(answer) == ["f2", "f3", "f4", "f5"]
    assert [f["trust_grade"] for f in answer["facts"]] == list(graph.TRUST_GRADES)


@pytest.mark.parametrize("grade,expected", [
    ("measured_live", ["f2"]), ("sourced", ["f2", "f3"]), ("inferred", ["f2", "f3", "f4"]),
    ("not_tested", ["f2", "f3", "f4", "f5"]),
])
def test_g5_min_trust_keeps_grades_at_or_above(db, grade, expected):
    answer = graph.query(predicate="status", min_trust=grade)
    assert _ids(answer) == expected
    assert answer["filters"]["min_trust"] == grade


@pytest.mark.parametrize("bad", ["measured-live", "MEASURED_LIVE", "", "trusted", 1])
def test_g5_unknown_grade_is_refused(db, bad):
    with pytest.raises(ValueError, match="min_trust"):
        graph.query(min_trust=bad)


# ---------- limit ----------

@pytest.mark.parametrize("bad", [0, 201, -1, True, False, "5", 1.5, None])
def test_limit_out_of_range_is_refused(db, bad):
    with pytest.raises(ValueError, match="limit"):
        graph.query(limit=bad)


def test_limit_bounds_and_truncated(db):
    one = graph.query(predicate="status", limit=1)
    assert (one["count"], one["truncated"], one["limit"], _ids(one)) == (1, True, 1, ["f2"])
    four = graph.query(predicate="status", limit=4)
    assert (four["count"], four["truncated"]) == (4, False)
    three = graph.query(predicate="status", limit=3)
    assert (three["count"], three["truncated"]) == (3, True)
    most = graph.query(limit=200)
    assert (most["count"], most["truncated"], most["available"]) == (4, False, True)


# ---------- strings and SQL injection ----------

@pytest.mark.parametrize("bad", ["", "x" * 257, "a\x00b", 7])
def test_bad_strings_are_refused(db, bad):
    for name in ("subject", "predicate"):
        with pytest.raises(ValueError, match=name):
            graph.query(**{name: bad})


def test_string_of_256_is_accepted(db):
    assert graph.query(subject="x" * 256)["count"] == 0


@pytest.mark.parametrize("value", [
    "x' OR '1'='1", "x'; DROP TABLE facts; --", "task:a' --", "%", "task:%", "* ", "\" OR 1=1 --",
])
def test_sql_injection_matches_nothing_and_changes_nothing(db, value):
    for name in ("subject", "predicate"):
        assert graph.query(**{name: value})["facts"] == []
    assert graph.stats()["facts"] == 6


# ---------- graph_stats ----------

def test_stats_counts(db):
    assert graph.stats() == {
        "available": True, "entities": 4, "evidence": 2, "facts": 6, "active_facts": 5, "superseded_facts": 1,
        "by_trust": {"measured_live": 3, "sourced": 1, "inferred": 1, "not_tested": 1},
    }


def test_stats_on_empty_graph_lists_every_grade(tmp_path, monkeypatch):
    path = tmp_path / "g.sqlite"
    _build(path).close()
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(path))
    assert graph.stats()["by_trust"] == dict.fromkeys(graph.TRUST_GRADES, 0)


def test_overview_counts_kinds_and_newest_active_facts(db):
    view = graph.overview(8)
    assert {k: view[k] for k in ("entities", "facts", "active_facts", "by_trust")} == {
        "entities": 4, "facts": 6, "active_facts": 5,
        "by_trust": {"measured_live": 3, "sourced": 1, "inferred": 1, "not_tested": 1},
    }
    assert view["by_kind"] == {"task": 4}
    # Newest recorded first, then fact_id; the superseded f1 (G3) and the orphan (G4) are not there.
    assert [(f["subject_id"], f["object_value"], f["recorded_at"]) for f in view["recent_facts"]] == [
        ("task:a", "done", T1), ("task:b", "done", T0), ("task:c", "done", T0), ("task:d", "done", T0)]
    assert set(view["recent_facts"][0]) == set(graph.RECENT_COLUMNS)
    assert len(graph.overview(2)["recent_facts"]) == 2


def test_overview_spreads_recent_facts_over_subjects(db, tmp_path, monkeypatch):
    """One busy subject with 10 newer facts takes one slot per round: each subject's newest first, newest subject
    first, then second newest, and so on."""
    busy = tmp_path / "busy.sqlite"
    busy.write_bytes(db.read_bytes())
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(busy))
    con = sqlite3.connect(busy)
    con.execute("INSERT INTO entities VALUES ('note:busy', 'note', 'BUSY', ?)", (T0,))
    for i in range(10):
        _fact(con, f"busy{i}", "note:busy", f"p{i}", "v", "sourced", recorded_at=f"2026-11-02T00:00:{i:02d}Z")
    con.commit()
    con.close()
    view = graph.overview(8)
    assert [(f["subject_id"], f["predicate"]) for f in view["recent_facts"]] == [
        ("note:busy", "p9"), ("task:a", "status"), ("task:b", "status"), ("task:c", "status"),
        ("task:d", "status"), ("note:busy", "p8"), ("note:busy", "p7"), ("note:busy", "p6")]
    assert [f["subject_id"] for f in graph.overview(5)["recent_facts"]] == [
        "note:busy", "task:a", "task:b", "task:c", "task:d"]


@pytest.mark.parametrize("recent", [-1, graph.RECENT_MAX + 1, "8", 2.0, True])
def test_overview_refuses_a_bad_count(db, recent):
    with pytest.raises(ValueError, match="recent must be"):
        graph.overview(recent)


# ---------- MCP server ----------

def test_server_registers_graph_tools(db):
    from hub_mcp import server

    async def run():
        names = {t.name for t in await server.mcp.list_tools()}
        assert {"graph_query", "graph_stats"} <= names
        assert len(names) == 39  # 29, spec 0078's six, spec 0080's two and ASK-25's two
        res = await server.mcp.call_tool("graph_stats", {})
        text = "".join(c.text for c in res.content if c.type == "text")
        assert json.loads(text)["facts"] == 6
        res = await server.mcp.call_tool("graph_query", {"subject": "task:a", "valid_at": BEFORE})
        text = "".join(c.text for c in res.content if c.type == "text")
        assert [f["fact_id"] for f in json.loads(text)["facts"]] == ["f1"]

    asyncio.run(run())
