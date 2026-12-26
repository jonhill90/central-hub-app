"""Spec 0043: /chat's threads and their append-only messages on SQLite and PostgreSQL 16 (conftest's `pg_server`), a chat
turn kept in its thread with its usage ledger row, the refusals kept as receipts, the migration from a spec 0042 database,
and serve's /workbench/chat/threads routes.
"""

import datetime
import json
import sqlite3
import threading

import psycopg
import pytest
from psycopg import sql
from test_workbench import Client
from test_workbench_chat import ENV, REPLIES, Recorder, seed

from conftest import SERVICE

from loop_engine import api, chat_threads
from loop_engine.checkpoint import CheckpointStore
from loop_engine.policy_gate import PolicyGate, SqliteUsageLedger
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid, WorkbenchNotFound
from loop_engine.workbench_chat import ChatRefused, WorkbenchChat, run_workbench_chat

NOW = datetime.datetime(2026, 12, 5, 12, 0, tzinfo=datetime.timezone.utc)
TOKEN = "thr-" + "z" * 28 + "-not-a-real-token"
RAW_KEY = "sk-ant-api03-" + "Qx7" * 20  # what a key looks like; never kept, echoed nowhere
AGENT = "builder-core"


def clock():
    return NOW


def pg(dsn: str, statement: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


@pytest.fixture(params=["sqlite", "pg"])
def db(request, tmp_path):
    """(a workbench store factory, a usage ledger factory) on one database: a SQLite file, or a PostgreSQL 16 one."""
    if request.param == "sqlite":
        path = str(tmp_path / "wb.sqlite")
        return (lambda: SqliteWorkbenchStore(path, clock=clock)), (lambda: SqliteUsageLedger(path))
    from loop_engine.pg_checkpoint import PgUsageLedger, PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    return (lambda: PgWorkbenchStore(dsn, clock=clock)), (lambda: PgUsageLedger(dsn))


@pytest.fixture
def chat(db):
    """A seeded store, its gate and a turn helper; `in_store` picks where the usage row is written."""
    store_factory, ledger_factory = db
    store = store_factory()
    seed(store)
    ledger = ledger_factory()
    gate = PolicyGate(ledger, clock)

    def turn(content="Plan the release notes", thread_id=None, transport=None, in_store=True, **body):
        payload = {"agent_id": AGENT, "messages": [{"role": "user", "content": content}], **body}
        if thread_id is not None:
            payload["thread_id"] = thread_id
        return run_workbench_chat(payload, store, gate, transport or Recorder(body=REPLIES["openai"]), environ=ENV,
                                  usage_in_store=in_store)

    yield store, gate, ledger, turn
    store.close()
    ledger.close()


def usage_rows(store) -> list[dict]:
    return store._rows("SELECT usage_id, principal, model, tokens_in, tokens_out, cost_usd FROM usage_ledger"
                       " ORDER BY usage_id", ()) if isinstance(store, SqliteWorkbenchStore) else [
        dict(r) for r in store._run(lambda: store._db.execute(
            "SELECT usage_id, principal, model, tokens_in, tokens_out, cost_usd FROM loop.usage_ledger ORDER BY usage_id"
        ).fetchall())]


# --- the schema ----------------------------------------------------------------------------------------------------------


def test_migrating_a_spec_0042_database_adds_the_chat_tables_keeps_every_row_and_runs_twice(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg(dsn, (SERVICE / "tests" / "loop_schema_before_0043.sql").read_text(encoding="utf-8"))
        pg(dsn, "INSERT INTO loop.workbench_agents (agent_id, display_name, handle) VALUES ('a', 'A', '@a')")
        pg(dsn, "INSERT INTO loop.usage_ledger (principal, model, tokens_in, tokens_out) VALUES ('agent:a', 'm', 1, 2)")
        assert pg(dsn, "SELECT to_regclass('loop.chat_threads') IS NULL, to_regclass('loop.chat_messages') IS NULL") == [
            (True, True)]
        for _ in range(2):
            pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        assert pg(dsn, "SELECT count(*) FROM loop.workbench_agents") == [(1,)]
        assert pg(dsn, "SELECT count(*) FROM loop.usage_ledger") == [(1,)]
        assert pg(dsn, "SELECT tgname FROM pg_trigger WHERE tgrelid = 'loop.chat_messages'::regclass AND NOT tgisinternal"
                       " ORDER BY 1") == [("chat_messages_append_only",), ("chat_messages_no_truncate",)]
        from loop_engine.pg_checkpoint import PgWorkbenchStore

        with PgWorkbenchStore(dsn, clock=clock) as store:
            made = chat_threads.create_thread(store, {"agent_id": "a"})
            assert chat_threads.list_threads(store)["threads"] == [made]
    finally:
        pg_server.drop_db(name)


def test_postgres_keeps_chat_messages_append_only_and_refuses_a_bad_row_written_around_the_store(pg_db):
    pg(pg_db, "INSERT INTO loop.chat_threads (thread_id, agent_id, title) VALUES ('ct-0000aaaa', 'a', 'T')")
    row = ("INSERT INTO loop.chat_messages (message_id, thread_id, seq, role, content, status)"
           " VALUES (%s, 'ct-0000aaaa', %s, %s, 'x', %s)")
    pg(pg_db, row, "cm-0000aaaa", 1, "user", "ok")
    for statement in ("UPDATE loop.chat_messages SET content = 'y'", "DELETE FROM loop.chat_messages",
                      "TRUNCATE loop.chat_messages", "TRUNCATE loop.chat_threads CASCADE"):
        with pytest.raises(psycopg.Error, match="append-only"):
            pg(pg_db, statement)
    for args in (("cm-0000bbbb", 1, "assistant", "ok"),  # the seq is taken in the thread
                 ("cm-0000cccc", 2, "assistant", "blocked"),  # a receipt is a system message
                 ("cm-0000dddd", 2, "tool", "ok"), ("cm-0000eeee", 2, "system", "maybe"), ("bad-id", 2, "user", "ok")):
        with pytest.raises(psycopg.Error):
            pg(pg_db, row, *args)
    with pytest.raises(psycopg.Error):
        pg(pg_db, "INSERT INTO loop.chat_messages (message_id, thread_id, seq, role, content, metadata_json)"
                  " VALUES ('cm-0000ffff', 'ct-0000aaaa', 3, 'user', 'x', '[]')")
    with pytest.raises(psycopg.Error):
        pg(pg_db, "INSERT INTO loop.chat_threads (thread_id, agent_id, title) VALUES ('ct-0000bbbb', 'a', '')")
    assert pg(pg_db, "SELECT count(*) FROM loop.chat_messages") == [(1,)]


def test_the_grants_give_facts_loader_thread_changes_and_append_only_messages_and_facts_reader_nothing(pg_server):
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
        schema = (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8")
        pg(dsn, schema)
        pg(dsn, schema)  # again: the same grants, nothing doubled
        pg(dsn, "GRANT USAGE ON SCHEMA loop TO facts_reader, facts_loader")
        rights = pg(dsn, "SELECT grantee, table_name, string_agg(privilege_type, ',' ORDER BY privilege_type)"
                         " FROM information_schema.role_table_grants WHERE table_schema = 'loop'"
                         " AND table_name IN ('chat_threads', 'chat_messages')"
                         " AND grantee IN ('facts_reader', 'facts_loader') GROUP BY 1, 2 ORDER BY 1, 2")
        assert rights == [("facts_loader", "chat_messages", "INSERT,SELECT"),
                          ("facts_loader", "chat_threads", "INSERT,SELECT,UPDATE")]

        def as_role(role, statement, *params):
            with psycopg.connect(dsn, user=role, password=password, autocommit=True) as con:
                cur = con.execute(statement, params or None)
                return cur.fetchall() if cur.description else []

        as_role("facts_loader", "INSERT INTO loop.chat_threads (thread_id, agent_id, title) VALUES ('ct-0000aaaa', 'a', 'T')")
        as_role("facts_loader", "UPDATE loop.chat_threads SET archived = true, message_count = 1")
        as_role("facts_loader", "INSERT INTO loop.chat_messages (message_id, thread_id, seq, role, content)"
                                " VALUES ('cm-0000aaaa', 'ct-0000aaaa', 1, 'user', 'x')")
        assert as_role("facts_loader", "SELECT thread_id, archived FROM loop.chat_threads") == [("ct-0000aaaa", True)]
        assert as_role("facts_loader", "SELECT message_id FROM loop.chat_messages") == [("cm-0000aaaa",)]
        for statement in ("DELETE FROM loop.chat_threads", "UPDATE loop.chat_messages SET content = 'y'",
                          "DELETE FROM loop.chat_messages", "TRUNCATE loop.chat_messages"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                as_role("facts_loader", statement)
        for table in ("chat_threads", "chat_messages"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                as_role("facts_reader", f"SELECT count(*) FROM loop.{table}")
        assert pg(dsn, "SELECT count(*) FROM loop.chat_threads") == [(1,)]
        assert pg(dsn, "SELECT count(*) FROM loop.chat_messages") == [(1,)]
    finally:
        pg_server.drop_db(name)


def test_sqlite_keeps_chat_messages_append_only_and_an_old_file_gains_the_tables(tmp_path):
    path = tmp_path / "old.sqlite"
    sqlite3.connect(path).executescript(
        "CREATE TABLE workbench_agents (agent_id TEXT PRIMARY KEY); INSERT INTO workbench_agents VALUES ('kept');")
    with SqliteWorkbenchStore(str(path), clock=clock) as store:
        assert store._db.execute("SELECT agent_id FROM workbench_agents").fetchall()[0][0] == "kept"
        store._db.execute("INSERT INTO chat_threads (thread_id, agent_id, title, created_at, updated_at)"
                          " VALUES ('ct-0000aaaa', 'a', 'T', 'x', 'x')")
        store._db.execute("INSERT INTO chat_messages (message_id, thread_id, seq, role, content, created_at)"
                          " VALUES ('cm-0000aaaa', 'ct-0000aaaa', 1, 'user', 'x', 'x')")
        for statement in ("UPDATE chat_messages SET content = 'y'", "DELETE FROM chat_messages"):
            with pytest.raises(sqlite3.DatabaseError, match="append-only"):
                store._db.execute(statement)
        with pytest.raises(sqlite3.IntegrityError):
            store._db.execute("INSERT INTO chat_messages (message_id, thread_id, seq, role, content, status, created_at)"
                              " VALUES ('cm-0000bbbb', 'ct-0000aaaa', 2, 'assistant', 'x', 'error', 'x')")


# --- the threads ---------------------------------------------------------------------------------------------------------


def test_threads_are_made_listed_by_agent_renamed_linked_archived_and_restored(chat):
    store, _, _, _ = chat
    seed_other = {"agent_id": "reviewer", "display_name": "Reviewer"}
    store.upsert_agent(seed_other, mode="create")
    first = chat_threads.create_thread(store, {"agent_id": AGENT})
    assert (first["title"], first["message_count"], first["archived"], first["task_id"]) == (
        "Chat with Builder Core", 0, False, None)
    linked = chat_threads.create_thread(store, {"agent_id": "reviewer", "title": "Review spec 0043",
                                                "task_id": "spec-0043.review", "run_id": "pr-review-1"})
    assert (linked["task_id"], linked["run_id"]) == ("spec-0043.review", "pr-review-1")
    assert {t["agent_id"] for t in chat_threads.list_threads(store)["threads"]} == {"reviewer", AGENT}
    assert [t["thread_id"] for t in chat_threads.list_threads(store, agent_id=AGENT)["threads"]] == [first["thread_id"]]

    renamed = chat_threads.update_thread(store, first["thread_id"], {"title": "  Release plan ", "task_id": "t-1"})
    assert (renamed["title"], renamed["task_id"]) == ("Release plan", "t-1")
    archived = chat_threads.update_thread(store, first["thread_id"], {"archived": True, "task_id": None})
    assert (archived["archived"], archived["task_id"]) == (True, None)
    assert chat_threads.list_threads(store, agent_id=AGENT)["total"] == 0
    listed = chat_threads.list_threads(store, agent_id=AGENT, include_archived=True)
    assert (listed["total"], listed["filters"]) == (1, {"agent_id": AGENT, "include_archived": True})
    assert chat_threads.update_thread(store, first["thread_id"], {"archived": False})["archived"] is False
    assert chat_threads.thread_detail(store, first["thread_id"]) == {
        "thread": chat_threads.get_thread(store, first["thread_id"]), "messages": [], "messages_total": 0,
        "truncated": False}
    with pytest.raises(WorkbenchNotFound):
        chat_threads.update_thread(store, "ct-0000ffff", {"archived": True})
    with pytest.raises(WorkbenchNotFound):
        chat_threads.thread_detail(store, "ct-0000ffff")


@pytest.mark.parametrize("body, field", [
    ({"agent_id": AGENT, "title": RAW_KEY[:60]}, "title"),
    ({"agent_id": AGENT, "title": "x" * 121}, "title"),
    ({"agent_id": AGENT, "title": "two\nlines"}, "title"),
    ({"agent_id": AGENT, "title": "   "}, "title"),
    ({"agent_id": AGENT, "task_id": "Not A Task"}, "task_id"),
    ({"agent_id": AGENT, "run_id": "-bad"}, "run_id"),
    ({"agent_id": "nobody"}, "agent_id"),
    ({"agent_id": "Bad Id"}, "agent_id"),
    ({"title": "no agent"}, "agent_id"),
    ({"agent_id": AGENT, RAW_KEY: 1}, "takes only"),
])
def test_a_thread_with_a_bad_field_is_refused_naming_the_field_never_the_value(chat, body, field):
    store = chat[0]
    with pytest.raises(WorkbenchInvalid) as caught:
        chat_threads.create_thread(store, body)
    assert field in str(caught.value) and RAW_KEY[:12] not in str(caught.value)
    assert chat_threads.list_threads(store, include_archived=True)["total"] == 0


def test_a_thread_change_takes_only_its_fields_each_checked(chat):
    store = chat[0]
    tid = chat_threads.create_thread(store, {"agent_id": AGENT})["thread_id"]
    for body in ({}, {"agent_id": "reviewer"}, {"archived": "yes"}, {"title": RAW_KEY[:40]}, {"message_count": 9}):
        with pytest.raises(WorkbenchInvalid) as caught:
            chat_threads.update_thread(store, tid, body)
        assert RAW_KEY[:12] not in str(caught.value)
    assert chat_threads.get_thread(store, tid)["title"] == "Chat with Builder Core"


# --- a chat turn kept in its thread -----------------------------------------------------------------------------------------


def test_a_turn_without_a_thread_makes_one_titled_from_the_prompt_and_keeps_both_messages_with_its_usage_row(chat):
    store, _, _, turn = chat
    answer = turn("Plan the spec 0043 rollout\nwith the tests first")
    assert (answer["thread_created"], answer["history_recorded"], answer["usage_recorded"]) == (True, True, True)
    rows = usage_rows(store)
    assert len(rows) == 1 and str(rows[0]["usage_id"]) == answer["usage_id"]
    detail = chat_threads.thread_detail(store, answer["thread_id"])
    assert (detail["thread"]["title"], detail["thread"]["message_count"], detail["thread"]["agent_id"]) == (
        "Plan the spec 0043 rollout", 2, AGENT)
    user, reply = detail["messages"]
    assert (user["message_id"], user["seq"], user["role"], user["status"], user["usage_id"]) == (
        answer["user_message_id"], 1, "user", "ok", None)
    assert user["content"] == "Plan the spec 0043 rollout\nwith the tests first"
    assert (reply["message_id"], reply["seq"], reply["role"], reply["status"], reply["content"]) == (
        answer["assistant_message_id"], 2, "assistant", "ok", "hello from openai")
    assert (reply["provider_id"], reply["model_id"], reply["tokens_in"], reply["tokens_out"], reply["cost_usd"],
            reply["usage_id"]) == ("openai", "m-1", 120, 30, "0.000600", answer["usage_id"])
    assert reply["metadata"]["finish_reason"] == "stop" and reply["metadata"]["redacted"] is False


def test_a_turn_with_its_thread_appends_in_order_and_a_long_prompt_is_titled_short(chat):
    store, _, _, turn = chat
    first = turn("release " * 12)
    second = turn("And the docs?", thread_id=first["thread_id"])
    assert (second["thread_id"], second["thread_created"]) == (first["thread_id"], False)
    detail = chat_threads.thread_detail(store, first["thread_id"])
    assert [(m["seq"], m["role"]) for m in detail["messages"]] == [(1, "user"), (2, "assistant"), (3, "user"),
                                                                    (4, "assistant")]
    assert detail["thread"]["message_count"] == 4 and detail["thread"]["title"] == ("release " * 8)[:59].rstrip() + "…"
    assert [int(r["usage_id"]) for r in usage_rows(store)] == [int(first["usage_id"]), int(second["usage_id"])]


@pytest.mark.parametrize("change, status, code", [
    ({"archived": True}, 409, "thread_archived"),
    (None, 404, "thread_not_found"),
    ("other", 409, "thread_agent_mismatch"),
])
def test_an_archived_missing_or_other_agents_thread_is_refused_before_any_call_and_nothing_is_kept(chat, change, status, code):
    store, _, _, turn = chat
    if change == "other":
        store.upsert_agent({"agent_id": "reviewer", "display_name": "Reviewer"}, mode="create")
        tid = chat_threads.create_thread(store, {"agent_id": "reviewer"})["thread_id"]
    elif change is None:
        tid = "ct-0000ffff"
    else:
        tid = chat_threads.create_thread(store, {"agent_id": AGENT})["thread_id"]
        chat_threads.update_thread(store, tid, change)
    transport = Recorder(body=REPLIES["openai"])
    with pytest.raises(ChatRefused) as caught:
        turn(thread_id=tid, transport=transport)
    assert (caught.value.status, caught.value.code) == (status, code)
    assert transport.calls == [] and usage_rows(store) == []
    assert sum(t["message_count"] for t in chat_threads.list_threads(store, include_archived=True)["threads"]) == 0


def test_a_bad_thread_id_is_400_and_the_body_takes_thread_id(chat):
    _, _, _, turn = chat
    with pytest.raises(ChatRefused) as caught:
        turn(thread_id="ct-NOT-HEX")
    assert (caught.value.status, caught.value.code) == (400, "bad_request")
    assert "thread_id" in caught.value.detail


def test_a_refused_or_failed_turn_is_kept_as_a_system_receipt_and_the_refusal_names_it(chat):
    store, _, _, turn = chat
    with pytest.raises(ChatRefused) as failed:
        turn("first", transport=Recorder(status=500, body={"error": {"message": f"upstream broke {RAW_KEY}"}}))
    refusal = failed.value.body()["refusal"]
    assert (failed.value.status, refusal["code"], refusal["thread_created"], refusal["history_recorded"]) == (
        502, "provider_error", True, True)
    store.upsert_agent({"agent_id": AGENT, "rpm_limit": 0}, mode="update")
    with pytest.raises(ChatRefused) as blocked:
        turn("second", thread_id=refusal["thread_id"])
    again = blocked.value.body()["refusal"]
    assert (blocked.value.status, again["code"], again["thread_id"]) == (403, "rpm_denied", refusal["thread_id"])
    messages = chat_threads.thread_detail(store, refusal["thread_id"])["messages"]
    assert [(m["seq"], m["role"], m["status"]) for m in messages] == [
        (1, "user", "ok"), (2, "system", "error"), (3, "user", "ok"), (4, "system", "blocked")]
    assert messages[1]["message_id"] == refusal["assistant_message_id"]
    assert messages[1]["metadata"] == {"code": "provider_error", "http_status": 502, "model_id": "m-1",
                                       "provider_id": "openai", "redacted": False}
    assert RAW_KEY[:12] not in json.dumps(messages) and messages[3]["usage_id"] is None
    assert usage_rows(store) == []  # a refused or failed call is not billed


def test_a_key_in_a_prompt_is_redacted_before_it_is_kept_and_never_titles_a_thread(chat):
    store, _, _, turn = chat
    transport = Recorder(body=REPLIES["openai"])
    with pytest.raises(ChatRefused) as caught:
        turn(f"Use {RAW_KEY} for the deploy", transport=transport)
    assert (caught.value.status, caught.value.code) == (403, "secret_egress_blocked")
    assert transport.calls == []
    blocked_detail = chat_threads.thread_detail(store, caught.value.extra["thread_id"])
    assert RAW_KEY[:12] not in json.dumps(blocked_detail)
    # Defense-in-depth: chat_threads.append_turn still redacts any key before storage or auto-titling.
    kept = chat_threads.append_turn(
        store,
        thread=None,
        agent=store.get_agent(AGENT),
        prompt=f"Use {RAW_KEY} for the deploy",
        reply={"role": "assistant", "content": "ok", "status": "ok"},
    )
    detail = chat_threads.thread_detail(store, kept["thread_id"])
    assert RAW_KEY[:12] not in json.dumps(detail)
    assert detail["thread"]["title"] == "Use [redacted] for the deploy"
    assert detail["messages"][0]["content"] == "Use [redacted] for the deploy"
    assert detail["messages"][0]["metadata"] == {"redacted": True}


def test_with_the_usage_in_store_the_usage_row_and_the_messages_are_kept_or_lost_together(chat, monkeypatch):
    store, gate, ledger, turn = chat
    original = store._insert

    def lose_the_reply(table, values):
        if table == "chat_messages" and values["role"] == "assistant":
            from loop_engine.workbench import WorkbenchError

            raise WorkbenchError("the store refused the change")
        return original(table, values)

    monkeypatch.setattr(store, "_insert", lose_the_reply)
    answer = turn("kept or lost together")
    # The transaction (usage row, thread, prompt) rolled back; the bill was then written alone through the gate.
    assert (answer["history_recorded"], answer["usage_recorded"], answer["thread_id"]) == (False, True, None)
    assert len(usage_rows(store)) == 1 and gate.usage_write_gaps == 0
    assert chat_threads.list_threads(store, include_archived=True)["total"] == 0


def test_without_the_usage_in_store_the_gate_writes_the_row_first_and_the_reply_names_its_usage_id(chat):
    store, _, _, turn = chat
    answer = turn(in_store=False)
    reply = chat_threads.thread_detail(store, answer["thread_id"])["messages"][1]
    assert answer["usage_id"] == reply["usage_id"] == str(usage_rows(store)[0]["usage_id"])


def test_serve_builds_its_chat_with_the_usage_row_in_the_turns_transaction(tmp_path):
    from loop_engine.cli import _chat

    class Args:
        pg_dsn_env = None
        db = str(tmp_path / "x.sqlite")

    assert _chat(Args())._usage_in_store is True


def test_two_turns_at_once_on_one_thread_on_postgres_take_turns(pg_db):
    from loop_engine.pg_checkpoint import PgUsageLedger, PgWorkbenchStore

    with PgWorkbenchStore(pg_db, clock=clock) as store:
        seed(store)
        tid = chat_threads.create_thread(store, {"agent_id": AGENT})["thread_id"]
    chat = WorkbenchChat(lambda: PgUsageLedger(pg_db), Recorder(body=REPLIES["openai"]), environ=ENV,
                         usage_in_store=True)
    errors = []

    def go(i):
        try:
            with PgWorkbenchStore(pg_db, clock=clock) as store:
                chat.run(store, {"agent_id": AGENT, "thread_id": tid,
                                 "messages": [{"role": "user", "content": f"turn {i}"}]})
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    workers = [threading.Thread(target=go, args=(i,)) for i in range(4)]
    for w in workers:
        w.start()
    for w in workers:
        w.join(60)
    assert errors == []
    with PgWorkbenchStore(pg_db, clock=clock) as store:
        detail = chat_threads.thread_detail(store, tid)
    assert [m["seq"] for m in detail["messages"]] == list(range(1, 9)) and detail["thread"]["message_count"] == 8
    assert [m["role"] for m in detail["messages"]] == ["user", "assistant"] * 4


# --- serve's routes ------------------------------------------------------------------------------------------------------


@pytest.fixture
def serve():
    servers = []

    def start(workbench_factory, chat=None, token=TOKEN):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, token, quiet=True,
                                 workbench_factory=workbench_factory, chat=chat)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], token)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_the_thread_routes_make_list_read_and_change_a_thread_and_chat_names_its_thread(serve, db):
    store_factory, ledger_factory = db
    with store_factory() as store:
        seed(store)
    call = serve(store_factory, WorkbenchChat(ledger_factory, Recorder(body=REPLIES["openai"]), environ=ENV,
                                              clock=clock, usage_in_store=True))
    actor = {"X-Central-Hub-Actor": "web:jon"}
    status, body, _ = call("POST", "/workbench/chat", {"agent_id": AGENT, "messages": [
        {"role": "user", "content": "Draft the task list"}]})
    assert (status, body["thread_created"], body["history_recorded"]) == (200, True, True)
    tid = body["thread_id"]
    status, body, _ = call("POST", "/workbench/chat", {"agent_id": AGENT, "thread_id": tid, "messages": [
        {"role": "user", "content": "Draft the task list"}, {"role": "assistant", "content": "hello from openai"},
        {"role": "user", "content": "Now the facts"}]})
    assert (status, body["thread_id"], body["thread_created"]) == (200, tid, False)

    status, body, headers = call("POST", "/workbench/chat/threads", {"agent_id": AGENT, "title": "Empty"}, headers=actor)
    assert (status, headers["Location"], body["thread"]["title"]) == (
        201, f"/workbench/chat/threads/{body['thread']['thread_id']}", "Empty")
    status, body, _ = call("GET", f"/workbench/chat/threads?agent_id={AGENT}")
    assert (status, body["count"], {t["title"] for t in body["threads"]}) == (200, 2, {"Empty", "Draft the task list"})
    status, body, _ = call("GET", f"/workbench/chat/threads/{tid}")
    assert (status, body["thread"]["message_count"], [m["content"] for m in body["messages"]]) == (
        200, 4, ["Draft the task list", "hello from openai", "Now the facts", "hello from openai"])
    status, body, _ = call("PATCH", f"/workbench/chat/threads/{tid}", {"task_id": "spec-0043.tasks", "archived": True})
    assert (status, body["thread"]["task_id"], body["thread"]["archived"]) == (200, "spec-0043.tasks", True)
    assert call("GET", f"/workbench/chat/threads?agent_id={AGENT}")[1]["count"] == 1
    assert call("GET", f"/workbench/chat/threads?agent_id={AGENT}&include_archived=true")[1]["count"] == 2
    status, body, _ = call("POST", "/workbench/chat", {"agent_id": AGENT, "thread_id": tid, "messages": [
        {"role": "user", "content": "more"}]})
    assert (status, body["refusal"]["code"]) == (409, "thread_archived")

    assert call("GET", "/workbench/chat/threads/ct-0000ffff")[0] == 404
    assert call("PATCH", "/workbench/chat/threads/ct-0000ffff", {"archived": True})[0] == 404
    assert call("GET", "/workbench/chat/threads/not-a-thread")[0] == 400
    assert call("GET", "/workbench/chat/threads?include_archived=maybe")[0] == 400
    assert call("GET", "/workbench/chat/threads?limit=0")[0] == 400
    assert call("GET", f"/workbench/chat/threads/{tid}?x=1")[0] == 400
    assert call("PATCH", f"/workbench/chat/threads/{tid}", {"title": RAW_KEY[:50]})[0] == 400
    assert call("POST", "/workbench/chat/threads", {"agent_id": AGENT}, headers={"X-Central-Hub-Actor": "bad actor"})[0] == 400
    for method, path in (("DELETE", f"/workbench/chat/threads/{tid}"), ("PUT", "/workbench/chat/threads"),
                         ("POST", f"/workbench/chat/threads/{tid}")):
        assert call(method, path, {} if method != "DELETE" else None)[0] == 405, (method, path)
    assert call("GET", f"/workbench/chat/threads/{tid}/messages")[0] == 404


def test_the_thread_routes_need_the_token_and_are_off_without_a_store():
    server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        call = Client(server.server_address[1], TOKEN)
        for path in ("/workbench/chat/threads", "/workbench/chat/threads/ct-0000aaaa"):
            assert call("GET", path)[0] == 503, path
            assert Client(server.server_address[1], None)("GET", path)[0] == 401, path
    finally:
        server.shutdown()
        server.server_close()


def test_the_log_names_the_thread_routes_and_hides_every_id():
    assert api._logged_route("/workbench/chat/threads") == "/workbench/chat/threads"
    assert api._logged_route("/workbench/chat/threads/ct-0123abcd?agent_id=x") == "/workbench/chat/threads/*"
    assert api._logged_route("/workbench/chat/secret-name") == "/workbench/chat/*"
    assert api._logged_route("/workbench/tasks/threads") == "/workbench/tasks/*"
