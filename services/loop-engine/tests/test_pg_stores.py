"""Tests for Wave 49A PG-backed operational/telemetry stores and schema parity."""

from __future__ import annotations

import inspect
import re
from pathlib import Path

import pytest

from loop_engine.harness_events import HarnessEventsStore
from loop_engine.ops_brief import (
    OpsBriefConflictError,
    OpsBriefForbiddenError,
    OpsBriefInvalidError,
    OpsBriefNotFoundError,
    OpsBriefStore,
)
from loop_engine.pg_stores import (
    ALL_PG_TABLES,
    STORE_NAMES,
    PgAgentGovernanceStore,
    PgBoxExecStore,
    PgBoxScoreStore,
    PgCapabilityGapStore,
    PgHarnessEventsStore,
    PgIntakeStore,
    PgOpsBriefStore,
    PgPreferencesStore,
    PgPrRotiStore,
    PgStepTimingStore,
    PgStoreFactory,
    PgStudioLayoutStore,
    PgToolMasteryStore,
    PgTriggerBus,
    resolve_store,
)
from loop_engine.pr_roti import PrRotiStore
from loop_engine.studio_api import StudioLayoutInvalid, StudioLayoutStore, StudioWidgetNotFound
from loop_engine.wave_spans import get_wave_spans_summary, record_wave_span

REPO_ROOT = Path(__file__).resolve().parents[3]
ENGINE_SCHEMA = REPO_ROOT / "services" / "loop-engine" / "sql" / "loop_schema.sql"
MCP_SCHEMA = REPO_ROOT / "services" / "mcp" / "tests" / "loop_schema.sql"


def test_mcp_loop_schema_byte_parity() -> None:
    """`tail -n +3 services/mcp/tests/loop_schema.sql` must match `loop_schema.sql` byte-for-byte."""
    engine_bytes = ENGINE_SCHEMA.read_bytes()
    mcp_lines = MCP_SCHEMA.read_bytes().splitlines(keepends=True)
    assert len(mcp_lines) > 2
    assert b"".join(mcp_lines[2:]) == engine_bytes


def test_all_18_loop_tables_defined_idempotently_and_balanced() -> None:
    sql = ENGINE_SCHEMA.read_text(encoding="utf-8")
    for table in ALL_PG_TABLES:
        assert re.search(
            rf"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+loop\.{re.escape(table)}\s*\(",
            sql,
        ), f"missing CREATE TABLE IF NOT EXISTS loop.{table}"
        assert re.search(rf"loop\.{re.escape(table)}\b.*facts_loader", sql, re.DOTALL), (
            f"missing facts_loader GRANT referencing loop.{table}"
        )

    # Balanced parentheses check outside SQL line comments and single-quoted strings.
    stripped_lines = [line.split("--", 1)[0] for line in sql.splitlines()]
    body = "\n".join(stripped_lines)
    depth = 0
    in_sq = False
    i = 0
    while i < len(body):
        ch = body[i]
        if ch == "'":
            if in_sq and i + 1 < len(body) and body[i + 1] == "'":
                i += 2
                continue
            in_sq = not in_sq
        elif not in_sq:
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                assert depth >= 0, f"unmatched ')' near offset {i}"
        i += 1
    assert not in_sq, "unterminated single-quoted string in loop_schema.sql"
    assert depth == 0, f"unbalanced parentheses in loop_schema.sql (depth={depth})"


def test_factory_selects_pg_classes_for_all_13_stores() -> None:
    factory = PgStoreFactory(pg_dsn="dbname=example host=localhost user=example")
    assert factory.is_postgres is True
    assert factory.backend == "postgres"

    expected = {
        "preferences": PgPreferencesStore,
        "decision_cards": PgPreferencesStore,
        "intake": PgIntakeStore,
        "capability_gaps": PgCapabilityGapStore,
        "harness_events": PgHarnessEventsStore,
        "box_exec": PgBoxExecStore,
        "step_timing": PgStepTimingStore,
        "pr_roti": PgPrRotiStore,
        "ops_brief": PgOpsBriefStore,
        "box_score": PgBoxScoreStore,
        "studio_layout": PgStudioLayoutStore,
        "tool_mastery": PgToolMasteryStore,
        "trigger_bus": PgTriggerBus,
        "agent_governance": PgAgentGovernanceStore,
    }
    assert set(STORE_NAMES) == set(expected)
    for name, cls in expected.items():
        assert factory.store_class(name) is cls


def test_factory_sqlite_fallback_and_round_trip(tmp_path: Path) -> None:
    factory = PgStoreFactory(pg_dsn=None, sqlite_dir=tmp_path)
    assert factory.is_postgres is False
    assert factory.backend == "sqlite"

    for name in STORE_NAMES:
        store = factory.open(name)
        close = getattr(store, "close", None)
        if callable(close):
            close()

    # Verify round-trip persistence across re-instantiation for intake, gaps, timing, and studio layout.
    s1 = resolve_store("intake", sqlite_path=tmp_path / "rt_intake.sqlite")
    res = s1.submit({"title": "PG store parity test", "prompt": "Verify persistence across reopen", "source_harness": "pytest"})
    intake_id = res["item"]["intake_id"]
    s1.close()

    s2 = resolve_store("intake", sqlite_path=tmp_path / "rt_intake.sqlite")
    listed = s2.list_items()
    s2.close()
    assert any(item["intake_id"] == intake_id for item in listed["items"])

    t1 = resolve_store("step_timing", sqlite_path=tmp_path / "rt_timing.sqlite")
    t1.upsert_span({"span_id": "sp-1", "step_name": "build", "category": "build", "duration_ms": 1200, "status": "completed"})
    t1.close()

    t2 = resolve_store("step_timing", sqlite_path=tmp_path / "rt_timing.sqlite")
    summary = t2.get_summary()
    t2.close()
    assert summary["total_measured_ms"] == 1200
    assert summary["by_category"]["build"]["bottleneck"] is True

    m1 = resolve_store("tool_mastery", sqlite_path=tmp_path / "rt_mastery.sqlite")
    card = m1.plan("ripgrep", description="Fast code search")
    m1.close()

    m2 = resolve_store("tool_mastery", sqlite_path=tmp_path / "rt_mastery.sqlite")
    loaded = m2.get_card(card["id"])
    m2.close()
    assert loaded is not None
    assert loaded["tool_name"] == "ripgrep"


def test_pg_store_method_signature_parity() -> None:
    """PG stores must expose matching public method signatures with their SQLite counterparts."""
    for method_name in ("build_brief", "list_candidates", "ingest_candidate", "decide_candidate", "dispatch_action"):
        sqlite_sig = inspect.signature(getattr(OpsBriefStore, method_name))
        pg_sig = inspect.signature(getattr(PgOpsBriefStore, method_name))
        assert pg_sig == sqlite_sig, f"OpsBriefStore.{method_name} signature mismatch: {pg_sig} != {sqlite_sig}"

    assert inspect.signature(PgStudioLayoutStore.dispatch_op) == inspect.signature(StudioLayoutStore.dispatch_op)
    assert inspect.signature(PgHarnessEventsStore.list_threads) == inspect.signature(HarnessEventsStore.list_threads)
    assert inspect.signature(PgPrRotiStore.query) == inspect.signature(PrRotiStore.query)
    assert hasattr(PgStepTimingStore, "list_spans")


def test_postgres_16_live_round_trip_all_stores(pg_db: str) -> None:
    """Live PG 16 round-trip using `pg_db` (temp 0600 pgpass file, zero password in DSN)."""
    factory = PgStoreFactory(pg_dsn=pg_db)

    # Preferences + Decision Cards
    prefs = factory.open("preferences", create_tables=False)
    up = prefs.upsert_item({"id": "w49a-pref", "bucket": "active_constraints", "text": "Use PG 16"})
    assert up["item"]["id"] == "w49a-pref"
    cards = prefs.list_decision_cards()
    assert isinstance(cards["cards"], list)
    demo_cards = prefs.list_decision_cards(demo=True)
    assert len(demo_cards["cards"]) >= 1
    prefs.close()

    # Intake
    intake = factory.open("intake", create_tables=False)
    sub = intake.submit({"title": "W49A PG intake", "prompt": "Live round trip check", "source_harness": "pytest"})
    intake.close()
    intake2 = factory.open("intake", create_tables=False)
    assert any(i["intake_id"] == sub["item"]["intake_id"] for i in intake2.list_items()["items"])
    intake2.close()

    # Capability Gaps
    gaps = factory.open("capability_gaps", create_tables=False)
    g = gaps.report_gap({"capability": "w49a-pg-gap", "context": "pg test", "source_harness": "pytest"})
    assert g["hit_count"] >= 1
    gaps.close()

    # Harness Events (including list_threads(needs_ack_only=True))
    he = factory.open("harness_events", create_tables=False)
    ev = he.record_event({"harness": "codex", "session_id": "s-w49a", "event_type": "note", "summary": "ok"})
    assert ev["event_id"]
    unacked = he.list_threads(limit=10, needs_ack_only=True)
    assert any(t["thread_id"] == "s-w49a" for t in unacked["threads"])
    assert unacked["needs_ack_count"] >= 1
    ack = he.ack_thread("s-w49a", action="ack", note="done")
    assert ack["action"] == "ack"
    after_ack = he.list_threads(needs_ack_only=True)
    assert all(t["thread_id"] != "s-w49a" for t in after_ack["threads"])
    he.close()

    # Box Exec Audit
    be = factory.open("box_exec", create_tables=False)
    be.record(
        exec_id="exec-w49a-1",
        box_id="bx-00000001",
        actor="pytest",
        argv_scrubbed=["echo", "ok"],
        cwd="/tmp",
        started_at="2026-12-27T00:00:00Z",
        ended_at="2026-12-27T00:00:01Z",
        duration_ms=1000,
        exit_code=0,
        timed_out=False,
        truncated=False,
        snapshot_ref=None,
        status="ok",
    )
    assert be.list_audit(box_id="bx-00000001")["count"] >= 1
    be.close()

    # Step Timing + wave_spans bridge
    # Step Timing + Wave Spans + Demo Wave Replay (including span_id/slice_id/ordering)
    from loop_engine.graph_replay import build_demo_wave_replay

    st = factory.open("step_timing", create_tables=False)
    st.upsert_span({"span_id": "sp-w49a-1", "step_name": "ci", "category": "ci", "duration_ms": 500, "status": "completed"})
    assert st.get_summary()["total_measured_ms"] >= 500
    ws = record_wave_span(st, {"stage": "parallel-build", "wave_id": "w49a", "duration_ms": 1500, "status": "completed"})
    assert ws["stage"] == "parallel-build"
    ws_summary = get_wave_spans_summary(st, wave_id="w49a")
    assert ws_summary["measured"] is True
    assert ws_summary["by_stage"]["parallel-build"]["duration_ms"] == 1500
    record_wave_span(st, {"span_id": "sp-r1", "run_id": "wave-pg-replay", "wave_id": "pg-replay", "slice_id": "intake", "stage": "brief", "duration_ms": 100, "status": "completed"})
    record_wave_span(st, {"span_id": "sp-r2", "run_id": "wave-pg-replay", "wave_id": "pg-replay", "slice_id": "brief", "stage": "brief", "duration_ms": 200, "status": "completed"})
    record_wave_span(st, {"span_id": "sp-r3", "run_id": "wave-pg-replay", "wave_id": "pg-replay", "slice_id": "parallel_build", "stage": "parallel-build", "duration_ms": 300, "status": "completed"})
    replay = build_demo_wave_replay("wave-pg-replay", timing_store=st)
    assert replay["measured"] is True
    assert replay["total_duration_ms"] == 600
    by_node = {n["node_id"]: n for n in replay["nodes"]}
    assert by_node["intake"]["duration_ms"] == 100 and by_node["intake"]["step_id"] == "sp-r1"
    assert by_node["brief"]["duration_ms"] == 200 and by_node["brief"]["step_id"] == "sp-r2"
    assert by_node["parallel_build"]["duration_ms"] == 300 and by_node["parallel_build"]["step_id"] == "sp-r3"
    st.close()

    # Preferences parity (vote=never_again -> dislikes, rule-only constraint, compiled_slice, decided_by actor)
    prefs = factory.open("preferences", create_tables=False)
    prefs.upsert_item({"vote": "never_again", "text": "no silent fallbacks"})
    prefs.upsert_item({"bucket": "active_constraints", "rule": "always verify on postgres"})
    payload = prefs.get_payload()
    assert any(i["text"] == "no silent fallbacks" for i in payload["dislikes"])
    assert any(i["rule"] == "always verify on postgres" for i in payload["active_constraints"])
    assert "no silent fallbacks" in payload["compiled_slice"]
    assert "always verify on postgres" in payload["compiled_slice"]
    assert payload["schema_version"] == 1 and "stale_count" in payload
    card_res = prefs.apply_decision_card({
        "card_id": "card-pg-actor",
        "title": "PG Actor Test",
        "context": "Verify actor persisted",
        "option_a": {"label": "A"},
        "option_b": {"label": "B"},
    })
    assert card_res["card"]["card_id"] == "card-pg-actor"
    decided_card = prefs.apply_decision_card({"card_id": "card-pg-actor", "decision": "approve_a", "actor": "mcp:alice"})
    assert decided_card["card"]["decided_by"] == "mcp:alice"
    prefs.close()

    # PR ROTI (including summary block)
    roti = factory.open("pr_roti", create_tables=False)
    r = roti.record({"pr_id": "w49a-pr-1", "harness": "codex", "model": "gpt", "effort": "low"})
    assert r["pr_id"] == "w49a-pr-1"
    rq = roti.query(harness="codex")
    assert "summary" in rq and len(rq["summary"]) == 1
    assert rq["summary"][0]["pr_count"] == 1
    assert rq["summary"][0]["missing_telemetry_count"] == 1
    roti.close()

    # Ops Brief (including native GIN FTS, build_brief, dispatch_action, list_candidates, decide_candidate safety)
    ob = factory.open("ops_brief", create_tables=False)
    ob.add_memory("node-w49a", "note", "Postgres Migration", "Wave 49A verified postgres store")
    hits = ob.search_memory("postgres")
    assert any(h["node_id"] == "node-w49a" for h in hits)
    ing = ob.ingest_candidate({"candidate_id": "cand-w49a", "summary": "Verify PG parity"}, actor="mcp:alice")
    assert ing["candidate"]["status"] == "pending_owner_confirm"
    with pytest.raises(OpsBriefConflictError):
        ob.ingest_candidate({"candidate_id": "cand-w49a", "summary": "Duplicate"}, actor="mcp:bob")
    listed = ob.list_candidates(limit=4)
    assert listed["pending_total"] == 1 and len(listed["candidates"]) == 1
    brief = ob.build_brief()
    assert brief["brief"]["quarantine_count"] == 1
    dispatched = ob.dispatch_action("quarantine_count")
    assert dispatched["executed"] is True and dispatched["data"]["quarantine_count"] == 1
    blocked = ob.dispatch_action("money")
    assert blocked["status"] == "approval_required" and blocked["executed"] is False
    with pytest.raises(OpsBriefForbiddenError):
        ob.decide_candidate("cand-w49a", "approve", actor="web:alice")
    with pytest.raises(OpsBriefInvalidError):
        ob.decide_candidate("cand-w49a", "maybe", actor="owner")
    with pytest.raises(OpsBriefNotFoundError):
        ob.decide_candidate("cand-missing", "approve", actor="owner")
    decided = ob.decide_candidate("cand-w49a", "approve", actor="owner", note="looks good")
    assert decided["candidate"]["status"] == "approved"
    with pytest.raises(OpsBriefConflictError):
        ob.decide_candidate("cand-w49a", "drop", actor="owner")
    ob.close()

    # Box Score
    bs = factory.open("box_score", create_tables=False)
    b = bs.record_receipt(
        {
            "run_id": "run-w49a-1",
            "agent_id": "builder-a",
            "config_hash": "cfg-1",
            "task_class": "code",
            "claimed_done": True,
            "verified_done": True,
            "first_pass_ci": True,
            "builder_family": "google",
            "verifier_family": "anthropic",
            "verifier_verdict": "PASS",
            "wall_clock_sec": 12.5,
        }
    )
    assert b["receipt"]["run_id"] == "run-w49a-1"
    bs.close()

    # Studio Layout (including dispatch_op)
    sl = factory.open("studio_layout", create_tables=False)
    added = sl.dispatch_op(
        "w49a-room",
        {"op": "add_widget", "widget": {"id": "w-1", "type": "stat-strip", "title": "Stats", "x": 0, "y": 0, "w": 4, "h": 2}},
    )
    assert added["revision"] == 1
    moved = sl.dispatch_op(
        "w49a-room",
        {"op": "move_resize_widget", "widget_id": "w-1", "x": 2, "y": 1, "w": 6, "h": 3},
    )
    assert moved["widgets"][0]["x"] == 2
    propped = sl.dispatch_op(
        "w49a-room",
        {"op": "set_widget_props", "widget_id": "w-1", "props": {"label": "Live"}},
    )
    assert propped["widgets"][0]["props"] == {"label": "Live"}
    with pytest.raises(StudioWidgetNotFound):
        sl.dispatch_op("w49a-room", {"op": "remove_widget", "widget_id": "w-missing"})
    with pytest.raises(StudioLayoutInvalid):
        sl.dispatch_op("w49a-room", {"op": "bogus"})
    removed = sl.dispatch_op("w49a-room", {"op": "remove_widget", "widget_id": "w-1"})
    assert removed["widgets"] == []
    undone = sl.dispatch_op("w49a-room", {"op": "undo_layout"})
    assert undone["undone"] is True and len(undone["widgets"]) == 1
    sl.close()

    # Tool Mastery
    tm = factory.open("tool_mastery", create_tables=False)
    c = tm.plan("jq-w49a", description="JSON processor")
    assert tm.get_card(c["id"]) is not None
    tm.close()

    # Trigger Bus
    tb = factory.open("trigger_bus", create_tables=False)
    em = tb.emit("gate.passed", {"wave": "49A"})
    assert em["event_id"]
    assert tb.list_recent(event_type="gate.passed")["count"] >= 1
    tb.close()


def test_pg_and_sqlite_store_signature_parity() -> None:
    """Prevent PG/SQLite store method signature drift (W57-S1a)."""
    from loop_engine.preferences import PreferencesStore

    pairs = (
        (PgHarnessEventsStore, HarnessEventsStore, ("record_event", "list_events", "ack_thread")),
        (PgPreferencesStore, PreferencesStore, ("get_payload", "get_ontology_projection", "upsert_item", "retire", "restore")),
    )
    for pg_cls, sqlite_cls, methods in pairs:
        for method in methods:
            pg_sig = inspect.signature(getattr(pg_cls, method))
            sq_sig = inspect.signature(getattr(sqlite_cls, method))
            assert list(pg_sig.parameters.keys()) == list(sq_sig.parameters.keys()), (
                f"{pg_cls.__name__}.{method} signature {pg_sig} != "
                f"{sqlite_cls.__name__}.{method} signature {sq_sig}"
            )
            for name, pg_param in pg_sig.parameters.items():
                sq_param = sq_sig.parameters[name]
                assert pg_param.kind == sq_param.kind, (
                    f"{pg_cls.__name__}.{method} param {name!r} kind {pg_param.kind} != {sq_param.kind}"
                )


def test_pg_harness_events_list_events_after_id_cursor() -> None:
    """PgHarnessEventsStore.list_events enforces strict monotonic id > after_id cursor."""
    from loop_engine.harness_events import HarnessEventInvalid

    recorded_queries: list[tuple[str, tuple]] = []
    fake_rows = [
        {
            "id": 11,
            "event_id": "ev-11",
            "harness": "claude",
            "session_id": "s-1",
            "event_type": "tool_call",
            "tool_name": "read_file",
            "summary": "read",
            "message": None,
            "metadata_json": None,
            "actor": "agent",
            "occurred_at": "2026-12-27T00:00:00Z",
            "recorded_at": "2026-12-27T00:00:01Z",
        },
        {
            "id": 12,
            "event_id": "ev-12",
            "harness": "claude",
            "session_id": "s-1",
            "event_type": "tool_call",
            "tool_name": "edit_file",
            "summary": "edit",
            "message": None,
            "metadata_json": None,
            "actor": "agent",
            "occurred_at": "2026-12-27T00:00:02Z",
            "recorded_at": "2026-12-27T00:00:03Z",
        },
    ]

    class _FakeCursor:
        def fetchall(self):
            return fake_rows

    store = object.__new__(PgHarnessEventsStore)

    def _fake_exec(sql: str, params: tuple = ()):
        recorded_queries.append((sql, params))
        return _FakeCursor()

    store._exec = _fake_exec  # type: ignore[method-assign]

    res = store.list_events(harness="claude", session_id="s-1", after_id=10, limit=25)
    assert len(recorded_queries) == 1
    sql, params = recorded_queries[0]
    assert "id > %s" in sql
    assert "ORDER BY id ASC" in sql
    assert params == ("claude", "s-1", 10, 25)
    assert res["count"] == 2
    assert res["next_after_id"] == 12
    assert res["filters"]["after_id"] == 10
    assert [ev["id"] for ev in res["events"]] == [11, 12]

    for bad in (-1, True, 1 << 63):
        with pytest.raises(HarnessEventInvalid):
            store.list_events(after_id=bad)  # type: ignore[arg-type]


def test_pg_preferences_get_ontology_projection() -> None:
    """PgPreferencesStore.get_ontology_projection projects postgres payload into graph shape."""
    store = object.__new__(PgPreferencesStore)
    store.get_payload = lambda: {  # type: ignore[method-assign]
        "source": "postgres",
        "schema_version": 1,
        "likes": [{"id": "pref-1", "bucket": "likes", "text": "Concise Mermaid diagrams", "scope": "global"}],
        "dislikes": [],
        "active_constraints": [],
        "retired_constraints": [],
        "compiled_slice": "",
        "compiled_slice_bytes": 0,
        "stale_count": 0,
        "total": 1,
    }
    proj = store.get_ontology_projection(actor="owner", default_recorded_at="2026-12-27T00:00:00Z")
    assert proj["source"] == "postgres"
    assert proj["schema_version"] == 1
    assert isinstance(proj.get("facts"), list)
    assert proj["counts"]["nodes"] >= 1
    assert proj["counts"]["edges"] >= 1


def test_pg_preferences_seed_from_yaml_idempotent_and_preserves_existing(tmp_path) -> None:
    """_seed_from_yaml seeds once when table is empty and never overwrites existing rows."""
    import contextlib
    import threading
    from pathlib import Path

    yaml_file = tmp_path / "preferences.yaml"
    yaml_file.write_text(
        'schema_version: 1\n'
        'likes:\n'
        '  - id: "like-1"\n'
        '    text: "Use neutral synthetic rules in tests"\n'
        '    scope: "global"\n'
        'dislikes: []\n'
        'active_constraints: []\n'
        'retired_constraints: []\n',
        encoding="utf-8",
    )

    class FakeResult:
        def __init__(self, row):
            self._row = row

        def fetchone(self):
            return self._row

    class FakeDB:
        def __init__(self, count: int) -> None:
            self.count = count
            self.inserted: list[tuple] = []

        @contextlib.contextmanager
        def transaction(self):
            yield

        def execute(self, sql: str, params=()):
            self.inserted.append(params)
            self.count += 1
            return FakeResult(None)

    # Empty table seeds from YAML.
    store = object.__new__(PgPreferencesStore)
    store._lock = threading.Lock()
    store._db = FakeDB(count=0)
    store._exec = lambda sql, params=(): FakeResult({"n": store._db.count})  # type: ignore[method-assign]
    inserted = store._seed_from_yaml(yaml_file)
    assert inserted == 1
    assert len(store._db.inserted) == 1
    assert store._db.inserted[0][0] == "like-1"

    # Non-empty table is untouched (idempotent).
    inserted_again = store._seed_from_yaml(yaml_file)
    assert inserted_again == 0
    assert len(store._db.inserted) == 1

    # Dockerfile copies preferences.yaml from services/loop-engine build context.
    svc_root = Path(__file__).resolve().parents[1]
    repo_root = svc_root.parents[1]
    assert (svc_root / "preferences.yaml").read_bytes() == (repo_root / "preferences.yaml").read_bytes()
    assert "COPY preferences.yaml ./" in (svc_root / "Dockerfile").read_text(encoding="utf-8")
