"""Spec 0083 (PR #112): project-scoped threads, multi-agent topic rooms (`mode='room'`), sub-threads
(`parent_thread_id`), auto-updated room `participants`, turn `sender_agent_id`, per-thread `idempotency_key`
deduplication, `?project_id=` & `?mode=` filters, and additive SQLite + PostgreSQL 16 migrations.
"""

from __future__ import annotations

import datetime
import sqlite3
import threading

import psycopg
import pytest
from conftest import SERVICE
from test_workbench import Client
from test_workbench_chat import ENV, REPLIES, Recorder, seed

from loop_engine import api, chat_threads
from loop_engine.checkpoint import CheckpointStore
from loop_engine.policy_gate import PolicyGate, SqliteUsageLedger
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid
from loop_engine.workbench_chat import ChatRefused, WorkbenchChat, run_workbench_chat

NOW = datetime.datetime(2026, 12, 12, 9, 0, tzinfo=datetime.timezone.utc)
TOKEN = "rm-" + "z" * 29 + "-not-a-real-token"
RAW_KEY = "sk-ant-api03-" + "Rm9" * 20
BUILDER = "builder-core"


def clock() -> datetime.datetime:
    return NOW


def pg_exec(dsn: str, statement: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


@pytest.fixture(params=["sqlite", "pg"])
def db(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "rooms.sqlite")
        return (lambda: SqliteWorkbenchStore(path, clock=clock)), (lambda: SqliteUsageLedger(path))
    from loop_engine.pg_checkpoint import PgUsageLedger, PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    return (lambda: PgWorkbenchStore(dsn, clock=clock)), (lambda: PgUsageLedger(dsn))


@pytest.fixture
def room_env(db):
    store_factory, ledger_factory = db
    store = store_factory()
    seed(store)
    for agent_id, display_name in (("coordinator", "Project Coordinator"), ("reviewer", "Code Reviewer")):
        store.upsert_agent(
            {"agent_id": agent_id, "display_name": display_name, "primary_model": "m-1"},
            mode="create",
        )
    ledger = ledger_factory()
    gate = PolicyGate(ledger, clock)
    yield store, gate, ledger, store_factory, ledger_factory
    store.close()
    ledger.close()


@pytest.fixture
def serve():
    servers = []

    def start(workbench_factory, chat=None, token=TOKEN):
        server = api.make_server(
            CheckpointStore, "127.0.0.1", 0, token, quiet=True,
            workbench_factory=workbench_factory, chat=chat,
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], token)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_sqlite_additive_migration_upgrades_legacy_chat_tables_preserving_rows(tmp_path):
    path = tmp_path / "legacy_0043.sqlite"
    con = sqlite3.connect(path)
    con.executescript(
        """
        CREATE TABLE chat_threads (
          thread_id       TEXT PRIMARY KEY,
          agent_id        TEXT NOT NULL,
          title           TEXT NOT NULL,
          task_id         TEXT,
          run_id          TEXT,
          archived        INTEGER NOT NULL DEFAULT 0,
          message_count   INTEGER NOT NULL DEFAULT 0,
          last_message_at TEXT,
          created_at      TEXT NOT NULL,
          updated_at      TEXT NOT NULL
        );
        CREATE TABLE chat_messages (
          message_id    TEXT PRIMARY KEY,
          thread_id     TEXT NOT NULL,
          seq           INTEGER NOT NULL,
          role          TEXT NOT NULL,
          content       TEXT NOT NULL,
          provider_id   TEXT,
          model_id      TEXT,
          usage_id      TEXT,
          tokens_in     INTEGER NOT NULL DEFAULT 0,
          tokens_out    INTEGER NOT NULL DEFAULT 0,
          cost_usd      TEXT,
          status        TEXT NOT NULL DEFAULT 'ok',
          metadata_json TEXT NOT NULL DEFAULT '{}',
          created_at    TEXT NOT NULL
        );
        INSERT INTO chat_threads VALUES (
          'ct-000011112222', 'builder-core', 'Legacy thread', NULL, NULL, 0, 1,
          '2026-12-01T00:00:00+00:00', '2026-12-01T00:00:00+00:00', '2026-12-01T00:00:00+00:00'
        );
        INSERT INTO chat_messages VALUES (
          'cm-000011112222', 'ct-000011112222', 1, 'user', 'hello legacy', NULL, NULL, NULL,
          0, 0, NULL, 'ok', '{}', '2026-12-01T00:00:00+00:00'
        );
        """
    )
    con.close()

    with SqliteWorkbenchStore(str(path), clock=clock) as store:
        detail = chat_threads.thread_detail(store, "ct-000011112222")
        assert detail["thread"]["project_id"] == "general"
        assert detail["thread"]["mode"] == "direct"
        assert detail["thread"]["parent_thread_id"] is None
        assert detail["thread"]["participants"] == []
        assert detail["messages"][0]["sender_agent_id"] is None
        assert detail["messages"][0]["idempotency_key"] is None


def test_postgres_additive_migration_upgrades_pre_0083_database_via_store_and_schema(pg_server):
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg_exec(dsn, (SERVICE / "tests" / "loop_schema_before_0050.sql").read_text(encoding="utf-8"))
        pg_exec(dsn, "INSERT INTO loop.workbench_agents (agent_id, display_name, handle) VALUES ('a', 'A', '@a')")
        pg_exec(
            dsn,
            "INSERT INTO loop.chat_threads (thread_id, agent_id, title) VALUES ('ct-aaaa00001111', 'a', 'Before 0083')",
        )
        pg_exec(
            dsn,
            "INSERT INTO loop.chat_messages (message_id, thread_id, seq, role, content)"
            " VALUES ('cm-aaaa00001111', 'ct-aaaa00001111', 1, 'user', 'legacy pg row')",
        )
        # Opening PgWorkbenchStore auto-applies additive ALTER TABLE columns before loop_schema.sql is even re-run.
        with PgWorkbenchStore(dsn, clock=clock) as store:
            detail = chat_threads.thread_detail(store, "ct-aaaa00001111")
            assert (detail["thread"]["project_id"], detail["thread"]["mode"], detail["thread"]["participants"]) == (
                "general", "direct", [],
            )
            assert (detail["messages"][0]["sender_agent_id"], detail["messages"][0]["idempotency_key"]) == (None, None)
        # Re-applying sql/loop_schema.sql is 100% idempotent as well.
        pg_exec(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        with PgWorkbenchStore(dsn, clock=clock) as store:
            assert chat_threads.get_thread(store, "ct-aaaa00001111")["title"] == "Before 0083"
    finally:
        pg_server.drop_db(name)


def test_multi_agent_room_relaxes_agent_mismatch_records_senders_and_updates_participants(room_env):
    store, gate, _, _, _ = room_env
    room = chat_threads.create_thread(
        store,
        {
            "agent_id": "coordinator",
            "title": "#pr-112-studio-rooms",
            "project_id": "central-hub-app",
            "mode": "room",
        },
    )
    assert room["project_id"] == "central-hub-app"
    assert room["mode"] == "room"
    assert room["participants"] == ["coordinator"]

    # Sub-thread linked via parent_thread_id
    sub = chat_threads.create_thread(
        store,
        {
            "agent_id": "reviewer",
            "title": "Verify DnD cycle guard",
            "project_id": "central-hub-app",
            "mode": "room",
            "parent_thread_id": room["thread_id"],
            "participants": ["reviewer", BUILDER],
        },
    )
    assert sub["parent_thread_id"] == room["thread_id"]
    assert sub["participants"] == ["reviewer", BUILDER]

    # Sequential turns by human + @coordinator, then @builder-core, then external relay -> @reviewer in the SAME room!
    t1 = run_workbench_chat(
        {
            "agent_id": "coordinator",
            "thread_id": room["thread_id"],
            "messages": [{"role": "user", "content": "Coordinate PR #112 rooms and DnD"}],
        },
        store, gate, Recorder(body=REPLIES["openai"]), environ=ENV, usage_in_store=True, actor="web:operator",
    )
    t2 = run_workbench_chat(
        {
            "agent_id": BUILDER,
            "thread_id": room["thread_id"],
            "messages": [
                {"role": "user", "content": "Coordinate PR #112 rooms and DnD"},
                {"role": "assistant", "content": t1["reply"]},
                {"role": "user", "content": "@builder-core implement the SQLite + PG migration"},
            ],
            "sender_agent_id": "coordinator",
        },
        store, gate, Recorder(body=REPLIES["openai"]), environ=ENV, usage_in_store=True, actor="mcp:worker",
    )
    t3 = run_workbench_chat(
        {
            "agent_id": "reviewer",
            "thread_id": room["thread_id"],
            "messages": [
                {"role": "user", "content": "Verify the room transcript and idempotency index"},
            ],
            "sender_agent_id": "ext:hermes",
        },
        store, gate, Recorder(body=REPLIES["openai"]), environ=ENV, usage_in_store=True, actor="mcp:hermes",
    )
    assert t1["thread_id"] == t2["thread_id"] == t3["thread_id"] == room["thread_id"]

    detail = chat_threads.thread_detail(store, room["thread_id"])
    assert detail["thread"]["message_count"] == 6
    assert detail["thread"]["participants"] == [
        "coordinator", "web:operator", BUILDER, "ext:hermes", "reviewer",
    ]
    senders = [(m["seq"], m["role"], m["sender_agent_id"]) for m in detail["messages"]]
    assert senders == [
        (1, "user", None),
        (2, "assistant", "coordinator"),
        (3, "user", "coordinator"),
        (4, "assistant", BUILDER),
        (5, "user", "ext:hermes"),
        (6, "assistant", "reviewer"),
    ]

    # Meanwhile a direct thread STILL enforces 409 thread_agent_mismatch!
    direct = chat_threads.create_thread(store, {"agent_id": BUILDER, "project_id": "central-hub-app"})
    assert direct["mode"] == "direct"
    with pytest.raises(ChatRefused) as caught:
        run_workbench_chat(
            {
                "agent_id": "reviewer",
                "thread_id": direct["thread_id"],
                "messages": [{"role": "user", "content": "Should be refused on direct thread"}],
            },
            store, gate, Recorder(body=REPLIES["openai"]), environ=ENV, usage_in_store=True,
        )
    assert (caught.value.status, caught.value.code) == (409, "thread_agent_mismatch")


def test_idempotency_key_deduplicates_retries_per_thread_without_duplicate_calls_or_rows(room_env):
    store, gate, _, _, _ = room_env
    room = chat_threads.create_thread(
        store, {"agent_id": BUILDER, "project_id": "central-hub-app", "mode": "room", "title": "#idempotency"},
    )
    other_room = chat_threads.create_thread(
        store, {"agent_id": BUILDER, "project_id": "central-hub-app", "mode": "room", "title": "#other"},
    )

    transport = Recorder(body=REPLIES["openai"])
    first = run_workbench_chat(
        {
            "agent_id": BUILDER,
            "thread_id": room["thread_id"],
            "idempotency_key": "pwa-turn-001",
            "messages": [{"role": "user", "content": "Ship once even on flaky mobile retry"}],
        },
        store, gate, transport, environ=ENV, usage_in_store=True, actor="web:phone",
    )
    assert len(transport.calls) == 1

    # Retry with the exact same (thread_id, idempotency_key): provider is NOT called again!
    replay = run_workbench_chat(
        {
            "agent_id": BUILDER,
            "thread_id": room["thread_id"],
            "idempotency_key": "pwa-turn-001",
            "messages": [{"role": "user", "content": "Ship once even on flaky mobile retry"}],
        },
        store, gate, transport, environ=ENV, usage_in_store=True, actor="web:phone",
    )
    assert len(transport.calls) == 1
    assert replay["user_message_id"] == first["user_message_id"]
    assert replay["assistant_message_id"] == first["assistant_message_id"]
    assert replay["usage_id"] == first["usage_id"]
    assert replay["reply"] == first["reply"]
    assert replay["idempotent_replay"] is True

    detail = chat_threads.thread_detail(store, room["thread_id"])
    assert detail["thread"]["message_count"] == 2
    assert detail["messages"][0]["idempotency_key"] == "pwa-turn-001"
    assert detail["messages"][1]["idempotency_key"] is None

    # Direct store-level append_turn retry also deduplicates atomically.
    agent_row = store.get_agent(BUILDER)
    dup = chat_threads.append_turn(
        store,
        thread=detail["thread"],
        agent=agent_row,
        prompt="Ship once even on flaky mobile retry",
        reply={"role": "assistant", "content": "duplicate attempt", "status": "ok"},
        idempotency_key="pwa-turn-001",
    )
    assert dup["user_message_id"] == first["user_message_id"]
    assert dup["assistant_message_id"] == first["assistant_message_id"]
    assert chat_threads.thread_detail(store, room["thread_id"])["messages_total"] == 2

    # Same idempotency_key on a DIFFERENT thread is allowed (uniqueness is scoped per thread).
    second_thread_turn = run_workbench_chat(
        {
            "agent_id": BUILDER,
            "thread_id": other_room["thread_id"],
            "idempotency_key": "pwa-turn-001",
            "messages": [{"role": "user", "content": "Different thread with same client counter"}],
        },
        store, gate, transport, environ=ENV, usage_in_store=True, actor="web:phone",
    )
    assert len(transport.calls) == 2
    assert second_thread_turn["thread_id"] == other_room["thread_id"]
    assert second_thread_turn["user_message_id"] != first["user_message_id"]


def test_http_routes_filter_by_project_and_mode_and_validate_inputs(serve, room_env):
    store, _, _, store_factory, ledger_factory = room_env
    call = serve(
        store_factory,
        WorkbenchChat(ledger_factory, Recorder(body=REPLIES["openai"]), environ=ENV, clock=clock, usage_in_store=True),
    )
    actor = {"X-Central-Hub-Actor": "web:operator"}

    s1, b1, _ = call(
        "POST",
        "/workbench/chat/threads",
        {"agent_id": "coordinator", "title": "#hub-arch", "project_id": "central-hub", "mode": "room"},
        headers=actor,
    )
    assert s1 == 201 and b1["thread"]["project_id"] == "central-hub" and b1["thread"]["mode"] == "room"

    s2, b2, _ = call(
        "POST",
        "/workbench/chat/threads",
        {"agent_id": BUILDER, "title": "1:1 app build", "project_id": "central-hub-app", "mode": "direct"},
        headers=actor,
    )
    assert s2 == 201 and b2["thread"]["mode"] == "direct"

    # Turn creating a room directly via POST /workbench/chat
    s3, b3, _ = call(
        "POST",
        "/workbench/chat",
        {
            "agent_id": "reviewer",
            "project_id": "central-hub-app",
            "mode": "room",
            "parent_thread_id": b2["thread"]["thread_id"],
            "idempotency_key": "http-idem-1",
            "messages": [{"role": "user", "content": "Review PR #112"}],
        },
        headers=actor,
    )
    assert s3 == 200 and b3["thread_created"] is True

    # Query filters ?project_id= and ?mode=
    status, app_all, _ = call("GET", "/workbench/chat/threads?project_id=central-hub-app")
    assert status == 200 and app_all["count"] == 2
    assert app_all["filters"]["project_id"] == "central-hub-app"

    status, app_rooms, _ = call("GET", "/workbench/chat/threads?project_id=central-hub-app&mode=room")
    assert status == 200 and app_rooms["count"] == 1
    assert app_rooms["threads"][0]["thread_id"] == b3["thread_id"]
    assert app_rooms["filters"]["mode"] == "room"

    # PATCH upgrading direct -> room and moving project
    tid2 = b2["thread"]["thread_id"]
    sp, bp, _ = call(
        "PATCH",
        f"/workbench/chat/threads/{tid2}",
        {"mode": "room", "project_id": "central-hub", "parent_thread_id": b1["thread"]["thread_id"]},
        headers=actor,
    )
    assert sp == 200
    assert (bp["thread"]["mode"], bp["thread"]["project_id"], bp["thread"]["parent_thread_id"]) == (
        "room", "central-hub", b1["thread"]["thread_id"],
    )
    assert BUILDER in bp["thread"]["participants"]

    # Self-parent cycle and bad filters/fields refused with 400 and never leak secrets
    assert call("PATCH", f"/workbench/chat/threads/{tid2}", {"parent_thread_id": tid2}, headers=actor)[0] == 400
    assert call("GET", "/workbench/chat/threads?mode=invalid")[0] == 400
    assert call("GET", "/workbench/chat/threads?project_id=Bad%20Project")[0] == 400
    bad_status, bad_body, _ = call(
        "POST",
        "/workbench/chat/threads",
        {"agent_id": BUILDER, "project_id": "central-hub-app", "participants": [RAW_KEY[:40]]},
        headers=actor,
    )
    assert bad_status == 400 and RAW_KEY[:12] not in str(bad_body)
    with pytest.raises(WorkbenchInvalid):
        chat_threads.check_idempotency_key(RAW_KEY[:40])


def test_concurrent_idempotent_chat_turns_never_double_call_provider(room_env):
    """Two simultaneous requests with the same (thread_id, idempotency_key) must call the provider once."""
    import time

    store, gate, _ledger, store_factory, _ledger_factory = room_env
    room = chat_threads.create_thread(
        store,
        {"agent_id": BUILDER, "title": "Concurrent Room", "project_id": "central-hub-app", "mode": "room"},
    )
    entered = threading.Event()
    release = threading.Event()
    calls = 0
    calls_lock = threading.Lock()

    def slow_transport(call_req):
        import json
        from loop_engine.workbench_chat import ProviderAnswer

        nonlocal calls
        with calls_lock:
            calls += 1
        entered.set()
        release.wait(timeout=5.0)
        return ProviderAnswer(200, json.dumps(REPLIES["openai"]).encode())

    payload = {
        "agent_id": BUILDER,
        "thread_id": room["thread_id"],
        "idempotency_key": "turn-conc-1",
        "messages": [{"role": "user", "content": "Ship PR 112"}],
    }
    results: list[dict] = []
    errors: list[BaseException] = []

    def worker():
        s = store_factory()
        try:
            results.append(
                run_workbench_chat(
                    payload, s, gate, transport=slow_transport, environ=ENV, usage_in_store=True, actor="web:operator",
                )
            )
        except BaseException as exc:
            errors.append(exc)
        finally:
            s.close()

    t1 = threading.Thread(target=worker)
    t2 = threading.Thread(target=worker)
    t1.start()
    assert entered.wait(timeout=5.0)
    t2.start()
    time.sleep(0.05)
    release.set()
    t1.join(timeout=5.0)
    t2.join(timeout=5.0)

    assert not errors, errors
    assert calls == 1, f"expected 1 provider call, got {calls}"
    assert len(results) == 2
    assert results[0]["user_message_id"] == results[1]["user_message_id"]
    assert results[0]["assistant_message_id"] == results[1]["assistant_message_id"]
    assert sum(1 for r in results if r.get("idempotent_replay") is True) == 1
