"""Spec 0039: the shared task board, its rules on SQLite and PostgreSQL 16 (conftest's `pg_server`), its append-only
events and least-privilege grants on PostgreSQL, and serve's /workbench/tasks/* routes.
"""

import argparse
import datetime
import http.client
import json
import threading

import psycopg
import pytest
from psycopg import sql

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.work_store import (
    EVENT_KINDS,
    TASK_STATUSES,
    SqliteWorkStore,
    check_new_task,
    check_patch,
    looks_like_a_credential,
    slug_from_title,
)
from loop_engine.workbench import WorkbenchConflict, WorkbenchError, WorkbenchInvalid, WorkbenchNotFound

NOW = datetime.datetime(2026, 12, 5, 9, 30, tzinfo=datetime.timezone.utc)
TOKEN = "wk-" + "z" * 28 + "-not-a-real-token"
RAW_KEY = "sk-ant-api03-" + "Qx7" * 20  # what a key looks like; refused everywhere, echoed nowhere
ENV = "LOOP_ENGINE_TEST_DSN"
TASK = {"id": "board-ui", "title": "Build the /work board", "repo": "central-hub-app", "spec_ref": "SPEC-0039",
        "labels": ["ui", "web"], "acceptance": [{"text": "Kanban renders", "done": False}, {"text": "Inspector"}]}


def clock():
    return NOW


def pg(dsn: str, statement: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


# --- the checks ----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("change", [
    {"id": "Bad Id"}, {"id": "-x"}, {"id": "a" * 81}, {"title": ""}, {"title": "   "}, {"title": "a\nb"},
    {"title": "a" * 201}, {"description": "x\x07"}, {"description": "d" * 16_001}, {"status": "doing"},
    {"status": "done"}, {"priority": "p4"}, {"assignee_agent_id": "Rex"}, {"assignee_agent_id": ""},
    {"run_id": "../x"}, {"repo": "/etc"}, {"repo": "a b"}, {"spec_ref": "x" * 65}, {"labels": "ui"},
    {"labels": ["UI"]}, {"labels": [f"l{i}" for i in range(21)]}, {"acceptance": [{"text": ""}]},
    {"acceptance": [{"text": "a", "done": "yes"}]}, {"acceptance": [{"text": "a", "owner": "x"}]},
    {"acceptance": [{"text": "a"}] * 31}, {"actor": "Not An Actor"}, {"secret": "x"},
    {"description": f"use {RAW_KEY}"}, {"title": "token ghp_abcdefghijklmnop"},
    {"acceptance": [{"text": "Authorization: Bearer abcdefghijkl"}]},
])
def test_a_task_with_a_bad_field_is_refused_naming_the_field_not_the_value(change):
    with pytest.raises(WorkbenchInvalid) as caught:
        check_new_task({**TASK, **change})
    text = str(caught.value)
    assert RAW_KEY not in text and "ghp_" not in text and "Bad Id" not in text and "secret" not in text


def test_a_commit_sha_or_a_secret_reference_is_not_taken_for_a_credential():
    for text in ("fixed in " + "a1b2c3d4" * 5, "key at openbao:c1/providers/anthropic", "env:ANTHROPIC_API_KEY",
                 "the sk- prefix is refused", "see task-skills"):
        assert not looks_like_a_credential(text), text
    for text in (RAW_KEY, "x ghp_abc", "Bearer abcdefghijk", "-----BEGIN OPENSSH " + "PRIVATE KEY-----", "xoxb-1"):
        assert looks_like_a_credential(text), text


def test_a_new_task_takes_its_defaults_and_a_change_needs_the_version_it_read():
    fields, actor = check_new_task({"title": "One"})
    assert actor == "owner" and fields["status"] == "ready" and fields["priority"] == "p1"
    assert fields["labels"] == [] and fields["acceptance"] == [] and fields["run_id"] is None
    with pytest.raises(WorkbenchInvalid, match="names its title"):
        check_new_task({})
    with pytest.raises(WorkbenchInvalid, match="expected_version"):
        check_patch({"status": "done"})
    with pytest.raises(WorkbenchInvalid, match="expected_version"):
        check_patch({"status": "done", "expected_version": 0})
    assert check_patch({"expected_version": 3, "actor": "neon", "status": "review"}) == ({"status": "review"}, 3, "neon")
    made = slug_from_title("Fix: the /work board!")
    assert made.startswith("fix-the-work-board-") and len(made) == len("fix-the-work-board-") + 6


# --- the rules, on SQLite and PostgreSQL 16 ------------------------------------------------------------------------------


@pytest.fixture(params=["sqlite", "pg"])
def board(request, tmp_path):
    if request.param == "sqlite":
        store = SqliteWorkStore(str(tmp_path / "board.sqlite"), clock=clock)
    else:
        from loop_engine.pg_checkpoint import PgWorkStore

        store = PgWorkStore(request.getfixturevalue("pg_db"), clock=clock)
    yield store
    store.close()


def test_a_task_is_made_with_its_created_event_and_read_back(board):
    made = board.create_task({**TASK, "actor": "rex"})
    task = made["task"]
    assert (task["id"], task["status"], task["priority"], task["version"], task["created_by"]) == (
        "board-ui", "ready", "p1", 1, "rex")
    assert task["labels"] == ["ui", "web"] and task["acceptance"][1] == {"text": "Inspector", "done": False}
    assert task["created_at"] == task["updated_at"] == NOW.isoformat(timespec="microseconds")
    assert task["claimed_by"] is None and task["claimed_at"] is None
    (event,) = made["events"]
    assert (event["kind"], event["actor"], event["task_id"], event["meta"]) == (
        "created", "rex", "board-ui", {"priority": "p1", "status": "ready"})
    with pytest.raises(WorkbenchConflict, match="the id is taken"):
        board.create_task(TASK)
    with pytest.raises(WorkbenchInvalid, match="parent_task_id names no task"):
        board.create_task({"title": "child", "parent_task_id": "ghost"})
    child = board.create_task({"title": "child", "parent_task_id": "board-ui"})["task"]
    assert child["id"].startswith("child-") and child["parent_task_id"] == "board-ui"
    detail = board.task_detail("board-ui")
    assert detail["task"] == task and detail["events_total"] == 1
    assert board.task_detail("ghost") is None and board.get_task("ghost") is None


def test_the_list_filters_orders_p0_first_and_counts_every_status(board):
    board.create_task({"id": "a", "title": "A", "priority": "p2", "repo": "central-hub-app", "labels": ["ui"]})
    board.create_task({"id": "b", "title": "B", "priority": "p0", "status": "blocked", "assignee_agent_id": "neon"})
    board.create_task({"id": "c", "title": "C", "priority": "p1", "status": "backlog", "labels": ["ui", "docs"]})
    listed = board.list_tasks()
    assert [t["id"] for t in listed["tasks"]] == ["b", "c", "a"] and listed["total"] == 3
    assert listed["counts_by_status"] == {**{s: 0 for s in TASK_STATUSES}, "ready": 1, "blocked": 1, "backlog": 1}
    assert [t["id"] for t in board.list_tasks(label="ui")["tasks"]] == ["c", "a"]
    assert [t["id"] for t in board.list_tasks(assignee="neon")["tasks"]] == ["b"]
    assert [t["id"] for t in board.list_tasks(repo="central-hub-app")["tasks"]] == ["a"]
    assert [t["id"] for t in board.list_tasks(status="backlog", priority="p1")["tasks"]] == ["c"]
    limited = board.list_tasks(limit=1)
    assert (limited["count"], limited["total"], limited["counts_by_status"]["ready"]) == (1, 3, 1)
    for bad in ({"status": "doing"}, {"limit": 0}, {"limit": 501}, {"label": "UI"}, {"assignee": "x y"},
                {"label": "ui' OR 1=1 --"}):
        with pytest.raises(WorkbenchInvalid):
            board.list_tasks(**bad)


def test_a_change_with_a_stale_version_is_refused_and_nothing_is_written(board):
    board.create_task(TASK)
    first = board.update_task("board-ui", {"expected_version": 1, "priority": "p0", "actor": "rex"})
    assert first["task"]["version"] == 2
    with pytest.raises(WorkbenchConflict, match="changed since the version you read"):
        board.update_task("board-ui", {"expected_version": 1, "priority": "p3", "actor": "neon"})
    assert board.get_task("board-ui")["priority"] == "p0" and board.task_detail("board-ui")["events_total"] == 2
    unchanged = board.update_task("board-ui", {"expected_version": 2, "priority": "p0"})
    assert unchanged["events"] == [] and unchanged["task"]["version"] == 2
    with pytest.raises(WorkbenchNotFound):
        board.update_task("ghost", {"expected_version": 1, "title": "x"})
    with pytest.raises(WorkbenchInvalid, match="its own parent"):
        board.update_task("board-ui", {"expected_version": 2, "parent_task_id": "board-ui"})


def test_a_change_writes_a_status_a_run_link_and_one_updated_event_naming_fields_not_values(board):
    board.create_task(TASK)
    done = [{"text": "Kanban renders", "done": True}, {"text": "Inspector", "done": False}]
    answer = board.update_task("board-ui", {"expected_version": 1, "actor": "codex", "status": "review",
                                            "run_id": "run-42", "acceptance": done, "description": "notes"})
    assert answer["task"]["acceptance"] == done and answer["task"]["run_id"] == "run-42"
    assert [(e["kind"], e["actor"], e["meta"]) for e in answer["events"]] == [
        ("status_changed", "codex", {"from": "ready", "to": "review"}),
        ("run_linked", "codex", {"previous": None, "run_id": "run-42"}),
        ("updated", "codex", {"fields": ["acceptance", "description"]}),
    ]
    assert "notes" not in json.dumps(answer["events"])
    unlinked = board.update_task("board-ui", {"expected_version": 2, "run_id": None})
    assert [(e["kind"], e["meta"]) for e in unlinked["events"]] == [("updated", {"fields": ["run_id"]})]


def test_a_claim_is_atomic_refuses_a_second_agent_and_a_force_keeps_its_reason(board):
    board.create_task(TASK)
    claimed = board.claim("board-ui", {"actor": "neon", "expected_version": 1})
    task = claimed["task"]
    assert (task["claimed_by"], task["assignee_agent_id"], task["status"], task["version"]) == (
        "neon", "neon", "in_progress", 2)
    assert task["claimed_at"] == NOW.isoformat(timespec="microseconds")
    (event,) = claimed["events"]
    assert (event["kind"], event["from_agent"], event["to_agent"], event["meta"]["forced"]) == (
        "claimed", None, "neon", False)
    again = board.claim("board-ui", {"actor": "neon"})
    assert again["events"] == [] and again["task"]["version"] == 2
    with pytest.raises(WorkbenchConflict, match="claimed by another agent"):
        board.claim("board-ui", {"actor": "codex"})
    with pytest.raises(WorkbenchConflict, match="changed since the version you read"):
        board.claim("board-ui", {"actor": "codex", "expected_version": 1, "force": True, "force_reason": "stalled"})
    with pytest.raises(WorkbenchInvalid, match="needs a force_reason"):
        board.claim("board-ui", {"actor": "codex", "force": True})
    with pytest.raises(WorkbenchInvalid, match="goes with force"):
        board.claim("board-ui", {"actor": "codex", "force_reason": "x"})
    forced = board.claim("board-ui", {"actor": "codex", "force": True, "force_reason": "  neon stalled 2 h  "})
    assert forced["task"]["claimed_by"] == "codex"
    assert forced["events"][0]["meta"] == {"forced": True, "force_reason": "neon stalled 2 h",
                                           "previous_claimant": "neon", "status_from": "in_progress",
                                           "status_to": "in_progress"}
    assert forced["events"][0]["from_agent"] == "neon"
    board.update_task("board-ui", {"expected_version": 3, "status": "done"})
    assert board.get_task("board-ui")["claimed_by"] is None  # done clears the hold
    with pytest.raises(WorkbenchConflict, match="reopen it"):
        board.claim("board-ui", {"actor": "rex"})


def test_two_agents_claiming_at_once_get_one_holder(board, tmp_path, request):
    board.create_task(TASK)
    if isinstance(board, SqliteWorkStore):
        path = str(tmp_path / "board.sqlite")
        stores = [SqliteWorkStore(path, clock=clock) for _ in range(6)]
    else:
        from loop_engine.pg_checkpoint import PgWorkStore

        stores = [PgWorkStore(request.getfixturevalue("pg_db"), clock=clock) for _ in range(6)]
    won, lost = [], []
    gate = threading.Barrier(len(stores))

    def go(i, store):
        gate.wait()
        try:
            won.append(store.claim("board-ui", {"actor": f"agent-{i}", "expected_version": 1})["task"]["claimed_by"])
        except WorkbenchConflict:
            lost.append(i)

    threads = [threading.Thread(target=go, args=(i, s)) for i, s in enumerate(stores)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    for s in stores:
        s.close()
    assert len(won) == 1 and len(lost) == 5
    assert board.get_task("board-ui")["claimed_by"] == won[0]
    kinds = [e["kind"] for e in board.task_detail("board-ui")["events"]]
    assert kinds == ["created", "claimed"]


def test_a_release_is_its_holders_or_forced(board):
    board.create_task(TASK)
    with pytest.raises(WorkbenchConflict, match="not claimed"):
        board.release("board-ui", {"actor": "neon"})
    board.claim("board-ui", {"actor": "neon"})
    with pytest.raises(WorkbenchConflict, match="claimed by another agent"):
        board.release("board-ui", {"actor": "codex"})
    released = board.release("board-ui", {"actor": "neon", "note": "blocked on CI"})
    assert (released["task"]["claimed_by"], released["task"]["status"]) == (None, "ready")
    assert (released["events"][0]["kind"], released["events"][0]["body"]) == ("released", "blocked on CI")
    board.claim("board-ui", {"actor": "neon"})
    forced = board.release("board-ui", {"actor": "owner", "force": True, "force_reason": "agent is down"})
    assert forced["events"][0]["meta"]["force_reason"] == "agent is down"


def test_a_handoff_moves_the_task_to_another_agent_with_its_note_on_the_audit_trail(board):
    board.create_task(TASK)
    board.claim("board-ui", {"actor": "rex"})
    with pytest.raises(WorkbenchConflict, match="only its holder"):
        board.handoff("board-ui", {"actor": "neon", "to_agent": "codex", "note": "take it"})
    with pytest.raises(WorkbenchInvalid, match="another agent"):
        board.handoff("board-ui", {"actor": "rex", "to_agent": "rex", "note": "me"})
    with pytest.raises(WorkbenchInvalid, match="names its note"):
        board.handoff("board-ui", {"actor": "rex", "to_agent": "codex"})
    with pytest.raises(WorkbenchInvalid, match="does not close"):
        board.handoff("board-ui", {"actor": "rex", "to_agent": "codex", "note": "n", "status": "done"})
    with pytest.raises(WorkbenchInvalid):
        board.handoff("board-ui", {"actor": "rex", "to_agent": "codex", "note": f"key {RAW_KEY}"})
    handed = board.handoff("board-ui", {"actor": "rex", "to_agent": "codex", "status": "review",
                                        "note": "Built the board; please review the inspector.\nTests green."})
    task = handed["task"]
    assert (task["assignee_agent_id"], task["claimed_by"], task["claimed_at"], task["status"]) == (
        "codex", None, None, "review")
    (event,) = handed["events"]
    assert (event["kind"], event["actor"], event["from_agent"], event["to_agent"]) == ("handoff", "rex", "rex", "codex")
    assert event["body"].startswith("Built the board") and event["meta"] == {
        "previous_assignee": "rex", "status_from": "in_progress", "status_to": "review"}
    board.claim("board-ui", {"actor": "codex"})
    assert board.get_task("board-ui")["status"] == "review"  # a claim moves only backlog and ready on
    board.update_task("board-ui", {"expected_version": 4, "status": "in_progress", "actor": "codex"})
    back = board.handoff("board-ui", {"actor": "codex", "to_agent": "rex", "note": "two nits"})
    assert back["task"]["status"] == "ready"  # in progress, with no status named, goes back to ready
    board.comment("board-ui", {"actor": "owner", "body": "Looks good."})
    trail = board.task_detail("board-ui")["events"]
    assert [(e["kind"], e["from_agent"], e["to_agent"]) for e in trail] == [
        ("created", None, None), ("claimed", None, "rex"), ("handoff", "rex", "codex"), ("claimed", None, "codex"),
        ("status_changed", None, None), ("handoff", "codex", "rex"), ("comment", None, None),
    ]
    assert [e["seq"] for e in trail] == sorted(e["seq"] for e in trail)


def test_a_comment_appends_an_event_and_leaves_the_task_alone(board):
    board.create_task(TASK)
    answer = board.comment("board-ui", {"actor": "neon", "body": "Starting after lunch."})
    assert answer["task"]["version"] == 1 and answer["events"][0]["kind"] == "comment"
    for bad in ({"actor": "neon"}, {"actor": "neon", "body": " "}, {"actor": "neon", "body": "b" * 8001},
                {"actor": "neon", "body": "x", "extra": 1}):
        with pytest.raises(WorkbenchInvalid):
            board.comment("board-ui", bad)
    with pytest.raises(WorkbenchNotFound):
        board.comment("ghost", {"actor": "neon", "body": "x"})


def test_the_sqlite_board_refuses_to_change_or_delete_an_event(tmp_path):
    path = str(tmp_path / "b.sqlite")
    with SqliteWorkStore(path) as store:
        store.create_task(TASK)
        for statement in ("UPDATE work_events SET body = 'x'", "DELETE FROM work_events",
                          "DELETE FROM work_tasks"):
            with pytest.raises(Exception, match="append-only|FOREIGN KEY"):
                store._db.execute(statement)
    with CheckpointStore(path) as cp:  # the board shares a checkpoint file without touching its tables
        cp.create_run("r-1", "g/v1", "a" * 64, {})
    with SqliteWorkStore(path) as store:
        assert store.get_task("board-ui")["title"] == "Build the /work board"
    with pytest.raises(WorkbenchError, match="cannot be opened"):
        SqliteWorkStore(str(tmp_path / "no" / "such" / "dir.sqlite"))


# --- PostgreSQL 16's own rules ------------------------------------------------------------------------------------------


def test_postgres_refuses_to_change_delete_or_truncate_an_event(pg_db):
    from loop_engine.pg_checkpoint import PgWorkStore

    with PgWorkStore(pg_db) as store:
        store.create_task(TASK)
        store.comment("board-ui", {"actor": "neon", "body": "hello"})
    for statement in ("UPDATE loop.work_events SET body = 'rewritten'", "DELETE FROM loop.work_events",
                      "TRUNCATE loop.work_events", "TRUNCATE loop.work_tasks CASCADE"):
        with pytest.raises(psycopg.Error, match="append-only"):
            pg(pg_db, statement)
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        pg(pg_db, "DELETE FROM loop.work_tasks")
    assert pg(pg_db, "SELECT count(*) FROM loop.work_events") == [(2,)]
    # The task row changes in place: no trigger guards it.
    pg(pg_db, "UPDATE loop.work_tasks SET priority = 'p0', version = version + 1")
    assert pg(pg_db, "SELECT priority, version FROM loop.work_tasks") == [("p0", 2)]


@pytest.mark.parametrize("statement", [
    "INSERT INTO loop.work_tasks (id, title) VALUES ('Bad Id', 'x')",
    "INSERT INTO loop.work_tasks (id, title) VALUES ('t', '')",
    "INSERT INTO loop.work_tasks (id, title, status) VALUES ('t', 'x', 'doing')",
    "INSERT INTO loop.work_tasks (id, title, priority) VALUES ('t', 'x', 'p9')",
    "INSERT INTO loop.work_tasks (id, title, claimed_by) VALUES ('t', 'x', 'neon')",
    "INSERT INTO loop.work_tasks (id, title, labels) VALUES ('t', 'x', '{}')",
    "INSERT INTO loop.work_tasks (id, title, version) VALUES ('t', 'x', 0)",
    "INSERT INTO loop.work_tasks (id, title, run_id) VALUES ('t', 'x', '../etc')",
    "INSERT INTO loop.work_events (task_id, kind, actor) VALUES ('ghost', 'comment', 'neon')",
])
def test_postgres_checks_refuse_a_bad_task_or_event_row(pg_db, statement):
    with pytest.raises(psycopg.Error):
        pg(pg_db, statement)


def test_postgres_refuses_an_event_of_an_unknown_kind(pg_db):
    pg(pg_db, "INSERT INTO loop.work_tasks (id, title) VALUES ('t', 'x')")
    for kind in EVENT_KINDS:
        pg(pg_db, "INSERT INTO loop.work_events (task_id, kind, actor) VALUES ('t', %s, 'neon')", kind)
    with pytest.raises(psycopg.errors.CheckViolation):
        pg(pg_db, "INSERT INTO loop.work_events (task_id, kind, actor) VALUES ('t', 'deleted', 'neon')")


def test_the_grants_give_facts_reader_reads_and_facts_loader_no_delete(pg_server):
    """Least privilege, where the platform's two roles exist when the schema is applied."""
    from conftest import SERVICE

    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    password = "role-" + "p" * 20
    roles = ("facts_reader", "facts_loader")
    try:
        with pg_server.admin() as con:
            for role in roles:
                if not con.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone():
                    con.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(
                        sql.Identifier(role), sql.Literal(password)))
                else:
                    con.execute(sql.SQL("ALTER ROLE {} LOGIN PASSWORD {}").format(sql.Identifier(role), sql.Literal(password)))
        pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))  # again: the same grants
        pg(dsn, "GRANT USAGE ON SCHEMA loop TO facts_reader, facts_loader")  # the platform's part
        pg(dsn, "INSERT INTO loop.work_tasks (id, title) VALUES ('t', 'x')")

        def as_role(role, statement):
            with psycopg.connect(dsn, user=role, password=password, autocommit=True) as con:
                cur = con.execute(statement)
                return cur.fetchall() if cur.description else []

        assert as_role("facts_reader", "SELECT id FROM loop.work_tasks") == [("t",)]
        assert as_role("facts_reader", "SELECT count(*) FROM loop.work_events") == [(0,)]
        for statement in ("UPDATE loop.work_tasks SET title = 'y'", "INSERT INTO loop.work_events (task_id, kind,"
                          " actor) VALUES ('t', 'comment', 'r')", "SELECT run_id FROM loop.runs"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                as_role("facts_reader", statement)
        as_role("facts_loader", "UPDATE loop.work_tasks SET title = 'y', version = version + 1")
        as_role("facts_loader", "INSERT INTO loop.work_events (task_id, kind, actor) VALUES ('t', 'comment', 'l')")
        assert as_role("facts_loader", "SELECT title FROM loop.work_tasks") == [("y",)]
        for statement in ("DELETE FROM loop.work_tasks", "DELETE FROM loop.work_events",
                          "UPDATE loop.work_events SET body = 'x'", "SELECT run_id FROM loop.runs"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                as_role("facts_loader", statement)
    finally:
        pg_server.drop_db(name)  # the roles stay, as they would on facts-db; a later schema grants them the same


def test_the_pg_board_refuses_a_password_a_schema_without_its_tables_and_a_lost_connection(pg_server, pg_db):
    from conftest import SERVICE

    from loop_engine.pg_checkpoint import PgWorkStore

    with pytest.raises(WorkbenchError, match="must not set password") as caught:
        PgWorkStore("host=db.example.invalid user=u password=hunter2-secret")
    assert "hunter2" not in str(caught.value)
    with pytest.raises(WorkbenchError, match="LOOP_ENGINE_PG_DSN is not set"):
        PgWorkStore.from_env(environ={})
    old = pg_server.fresh_db(schema=False)
    try:
        pg(pg_server.dsn(old), (SERVICE / "tests" / "loop_schema_before_0035.sql").read_text(encoding="utf-8"))
        with pytest.raises(WorkbenchError, match="apply sql/loop_schema.sql first"):
            PgWorkStore(pg_server.dsn(old))
    finally:
        pg_server.drop_db(old)
    half = pg_server.fresh_db()  # the events table without the tasks table is not the board either
    try:
        pg(pg_server.dsn(half), "DROP TABLE loop.work_tasks CASCADE")
        assert pg(pg_server.dsn(half), "SELECT to_regclass('loop.work_events') IS NOT NULL") == [(True,)]
        with pytest.raises(WorkbenchError, match="apply sql/loop_schema.sql first"):
            PgWorkStore(pg_server.dsn(half))
    finally:
        pg_server.drop_db(half)
    store = PgWorkStore(pg_db)
    assert "dsn=<from LOOP_ENGINE_PG_DSN>" in repr(store)
    store._db.close()
    with pytest.raises(WorkbenchError, match="cannot be reached"):
        store.list_tasks()


# --- serve's /workbench/tasks/* ------------------------------------------------------------------------------------------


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

    def start(work_factory, token=TOKEN):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, token, quiet=True, work_factory=work_factory)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], token)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "board.sqlite")
        return lambda: SqliteWorkStore(path, clock=clock)
    from loop_engine.pg_checkpoint import PgWorkStore

    dsn = request.getfixturevalue("pg_db")
    return lambda: PgWorkStore(dsn, clock=clock)


def test_the_task_routes_create_claim_handoff_comment_and_read_the_trail(serve, factory):
    call = serve(factory)
    assert call("GET", "/workbench/tasks")[:2] == (200, {
        "tasks": [], "count": 0, "total": 0, "limit": 200, "counts_by_status": {s: 0 for s in TASK_STATUSES}})
    status, body, headers = call("POST", "/workbench/tasks", {**TASK, "actor": "owner"})
    assert (status, headers["Location"], body["task"]["version"], body["events"][0]["kind"]) == (
        201, "/workbench/tasks/board-ui", 1, "created")
    assert call("POST", "/workbench/tasks", TASK)[:2] == (409, {"error": "the id is taken"})
    status, body, _ = call("POST", "/workbench/tasks/board-ui/claim", {"actor": "neon", "expected_version": 1})
    assert (status, body["task"]["claimed_by"], body["task"]["status"]) == (200, "neon", "in_progress")
    status, body, _ = call("POST", "/workbench/tasks/board-ui/claim", {"actor": "codex"})
    assert (status, body["error"]) == (409, "the task is claimed by another agent; claim it with force and a force_reason")
    status, body, _ = call("PATCH", "/workbench/tasks/board-ui", {"expected_version": 1, "priority": "p0"})
    assert (status, body) == (409, {"error": "the task changed since the version you read; read it again"})
    status, body, _ = call("PATCH", "/workbench/tasks/board-ui",
                           {"expected_version": 2, "run_id": "run-7", "actor": "neon"})
    assert (status, body["task"]["run_id"], body["events"][0]["kind"]) == (200, "run-7", "run_linked")
    status, body, _ = call("POST", "/workbench/tasks/board-ui/handoff",
                           {"actor": "neon", "to_agent": "rex", "note": "ready for review", "status": "review"})
    assert (status, body["task"]["assignee_agent_id"], body["events"][0]["from_agent"]) == (200, "rex", "neon")
    status, body, _ = call("POST", "/workbench/tasks/board-ui/comment", {"actor": "rex", "body": "on it"})
    assert (status, body["events"][0]["kind"]) == (201, "comment")
    status, body, _ = call("POST", "/workbench/tasks/board-ui/claim", {"actor": "rex"})
    status, body, _ = call("POST", "/workbench/tasks/board-ui/release", {"actor": "rex"})
    assert (status, body["task"]["claimed_by"]) == (200, None)
    status, body, _ = call("GET", "/workbench/tasks/board-ui")
    assert status == 200 and body["events_total"] == 7
    assert [e["kind"] for e in body["events"]] == ["created", "claimed", "run_linked", "handoff", "comment", "claimed",
                                                   "released"]
    status, body, _ = call("GET", "/workbench/tasks?status=review&limit=5&label=ui")
    assert (status, body["total"], body["limit"], body["tasks"][0]["id"]) == (200, 1, 5, "board-ui")
    assert call("GET", "/workbench/tasks?status=ready")[1]["total"] == 0
    assert call("GET", "/workbench/tasks/ghost")[:2] == (404, {"error": "no such task"})


def test_the_task_routes_refuse_bad_paths_methods_queries_and_bodies_without_echoing_them(serve, factory):
    call = serve(factory)
    call("POST", "/workbench/tasks", TASK)
    for method, path in [("GET", "/workbench/tasks/board-ui/events"), ("POST", "/workbench/tasks/board-ui/delete"),
                         ("GET", "/workbench/tasks/a/b/c"), ("GET", "/workbench/tasks/")]:
        assert call(method, path, {} if method == "POST" else None)[0] == 404, path
    for method, path in [("DELETE", "/workbench/tasks/board-ui"), ("PUT", "/workbench/tasks/board-ui"),
                         ("DELETE", "/workbench/tasks"), ("GET", "/workbench/tasks/board-ui/claim"),
                         ("PATCH", "/workbench/tasks")]:
        assert call(method, path, {} if method in ("PUT", "PATCH") else None)[:2] == (
            405, {"error": "method not allowed"}), path
    assert call("GET", "/workbench/tasks/Not%20An%20Id")[0] == 400
    assert call("GET", "/workbench/tasks?owner=x")[0] == 400
    assert call("GET", "/workbench/tasks?status=ready&status=done")[0] == 400
    assert call("GET", "/workbench/tasks?limit=0")[0] == 400
    assert call("GET", "/workbench/tasks/board-ui?x=1")[0] == 400
    assert call("GET", "/workbench/tasks", headers={"Authorization": "Bearer wrong"})[0] == 401
    for body in ({"title": "x", "description": f"key {RAW_KEY}"}, {"title": "x", RAW_KEY: 1},
                 {"title": "x", "labels": [RAW_KEY]}):
        status, answer, _ = call("POST", "/workbench/tasks", body)
        assert status == 400 and RAW_KEY not in json.dumps(answer)
    assert call("POST", "/workbench/tasks", raw=b"[1]")[0] == 400
    assert call("POST", "/workbench/tasks", raw=b"x" * (64 * 1024 + 1))[0] == 413
    assert call("POST", "/workbench/tasks", raw=b"{}", headers={"Content-Type": "text/plain"})[0] == 415
    assert call("PATCH", "/workbench/tasks/board-ui", {"title": "no version"})[0] == 400


def test_the_task_board_needs_the_token_is_off_without_a_store_and_hides_store_errors(serve, tmp_path):
    call = serve(None)
    assert call("GET", "/workbench/tasks")[:2] == (503, {"error": api.TASKS_OFF})
    path = str(tmp_path / "b.sqlite")
    call = serve(lambda: SqliteWorkStore(path))
    status, _, headers = Client(call.port, None)("GET", "/workbench/tasks")
    assert (status, headers["WWW-Authenticate"]) == (401, 'Bearer realm="loop-engine"')

    def broken():
        raise WorkbenchError("cannot open /secret/path/b.sqlite")

    call = serve(broken)
    assert call("GET", "/workbench/tasks")[:2] == (503, {"error": "the workbench store is unavailable"})


def test_the_log_keeps_the_task_routes_names_and_hides_ids():
    assert api._logged_line("POST /workbench/tasks/board-ui/claim HTTP/1.1") == "POST /workbench/tasks/*/claim HTTP/1.1"
    assert api._logged_line("GET /workbench/tasks?assignee=neon HTTP/1.1") == "GET /workbench/tasks HTTP/1.1"
    assert api._logged_line("PATCH /workbench/tasks/claim HTTP/1.1") == "PATCH /workbench/tasks/* HTTP/1.1"
    assert api._logged_line("POST /workbench/tasks/x/test HTTP/1.1") == "POST /workbench/tasks/*/* HTTP/1.1"
    assert api._logged_line("POST /workbench/providers/p/claim HTTP/1.1") == "POST /workbench/providers/*/* HTTP/1.1"


def test_serve_opens_the_task_board_on_its_own_database(tmp_path, pg_db, monkeypatch):
    from loop_engine.cli import _work_factory
    from loop_engine.pg_checkpoint import PgWorkStore

    path = str(tmp_path / "runs.sqlite")
    with _work_factory(argparse.Namespace(pg_dsn_env=None, db=path))() as store:
        assert isinstance(store, SqliteWorkStore)
    monkeypatch.setenv(ENV, pg_db)
    with _work_factory(argparse.Namespace(pg_dsn_env=ENV, db=None))() as store:
        assert isinstance(store, PgWorkStore) and store.list_tasks()["total"] == 0
