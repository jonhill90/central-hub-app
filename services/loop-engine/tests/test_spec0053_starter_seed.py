"""Spec 0053: the starter seed. Run twice it writes the same rows once (SQLite and PostgreSQL), every row passes the
schema's CHECKs and the stores read it back, none holds a key, the eval trigger stays off and dry, `migrate` alone
writes none of them (the real-data harness's empty-workbench gate relies on that), and `seed-starter` exits 0, 1 or 2."""

from __future__ import annotations

import json
import re

import pytest

from loop_engine import cli
from loop_engine.box_templates import BoxTemplates
from loop_engine.scheduler import Scheduler
from loop_engine.skill_sources import SkillSources
from loop_engine.starter_seed import TABLES, SeedError, seed_pg, seed_sqlite, starter_rows
from loop_engine.work_store import SqliteWorkStore
from loop_engine.workbench import SqliteWorkbenchStore, looks_like_a_key

# Spec 0062 added the starter model and the three agents the research and infra graphs name.
EXPECTED = {"box_templates": 4, "skill_sources": 1, "workbench_providers": 3, "workbench_models": 1, "workbench_agents": 6,
            "scheduled_triggers": 1, "work_tasks": 4}
AGENT_IDS = ["planner", "reviewer", "builder", "researcher", "synthesizer", "operator"]
# A key's prefix at the start of a word (so `task-dag` is not one), `Bearer ` and a private key block.
KEY_SHAPE = re.compile(r"(?:^|[\s:/=\"'(\[])(sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer\s)|PRIVATE KEY",
                       re.IGNORECASE)


def _counts(con, prefix: str = "") -> dict:
    out = {t: con.execute(f"SELECT count(*) FROM {prefix}{t}").fetchone()[0] for t in TABLES}
    out["workbench_changes"] = con.execute(f"SELECT count(*) FROM {prefix}workbench_changes").fetchone()[0]
    out["work_events"] = con.execute(f"SELECT count(*) FROM {prefix}work_events").fetchone()[0]
    return out


def test_the_starter_rows_are_the_ones_the_spec_names_and_hold_no_key():
    import datetime

    rows = starter_rows(datetime.datetime(2026, 12, 6, tzinfo=datetime.timezone.utc))
    assert {t: len(r) for t, r in rows.items()} == EXPECTED
    assert [r["name"] for r in rows["box_templates"]] == ["python-research", "node-web-builder", "ops-readonly",
                                                         "playwright-box"]
    assert [r["agent_id"] for r in rows["workbench_agents"]] == AGENT_IDS
    assert all(r["status"] == "draft" and r["primary_model"] == "claude-subscription" and r["owner"] == "owner"
               for r in rows["workbench_agents"])
    assert [r["provider_id"] for r in rows["workbench_providers"]] == ["anthropic-acpx", "openai-acpx", "ollama-local"]
    assert all(r["secret_ref"] is None and r["key_hint"] is None and r["enabled"] is False
               for r in rows["workbench_providers"])
    source = rows["skill_sources"][0]
    assert source["repo_url"] == "https://github.com/jonhill90/skills" and re.fullmatch(r"[0-9a-f]{40}", source["ref"])
    trigger = rows["scheduled_triggers"][0]
    assert trigger["enabled"] is False and trigger["next_run_at"] is None
    assert json.loads(trigger["payload_json"]) == {"inputs": {}, "dry_run": True}
    assert all(t["created_by"] == "starter-seed" and json.loads(t["labels"]) == ["starter"] and "Source:" in t["description"]
               for t in rows["work_tasks"])
    for table, items in rows.items():
        for row in items:
            for column, value in row.items():
                if isinstance(value, str) and column not in ("base_image", "ref", "template_id", "source_id", "schedule_id"):
                    assert not KEY_SHAPE.search(value), (table, column)
                    assert not any(looks_like_a_key(w) for w in value.replace('"', " ").split()), (table, column)


def test_sqlite_twice_writes_each_row_once(tmp_path):
    import sqlite3

    path = str(tmp_path / "wb.db")
    first = seed_sqlite(path)
    assert {t: n["inserted"] for t, n in first.items()} == EXPECTED
    con = sqlite3.connect(path)
    after_first = _counts(con)
    second = seed_sqlite(path)
    assert {t: n["inserted"] for t, n in second.items()} == {t: 0 for t in TABLES}
    assert {t: n["present"] for t, n in second.items()} == EXPECTED
    assert _counts(con) == after_first
    assert after_first["workbench_changes"] == 16 and after_first["work_events"] == 4
    con.close()
    # The stores read every row back through their own rules.
    with SqliteWorkbenchStore(path) as store:
        assert {a["agent_id"] for a in store.list_agents()} == set(AGENT_IDS)
        assert {p["provider_id"] for p in store.list_providers()} == {"anthropic-acpx", "openai-acpx", "ollama-local"}
        assert BoxTemplates().listing(store)["count"] == 4
        assert SkillSources().listing(store)["count"] == 1
        schedules = Scheduler(workbench_factory=lambda: SqliteWorkbenchStore(path), dispatcher=None).listing(store)
        assert [s["enabled"] for s in schedules["schedules"]] == [False]
    with SqliteWorkStore(path) as board:
        assert len(board.list_tasks()["tasks"]) == 4


def test_a_dry_run_writes_nothing(tmp_path):
    import sqlite3

    path = str(tmp_path / "wb.db")
    summary = seed_sqlite(path, dry_run=True)
    assert {t: n["inserted"] for t, n in summary.items()} == EXPECTED
    con = sqlite3.connect(path)
    assert all(n == 0 for n in _counts(con).values())
    con.close()


def test_a_row_an_admin_changed_is_left_as_it_is(tmp_path):
    import sqlite3

    path = str(tmp_path / "wb.db")
    seed_sqlite(path)
    con = sqlite3.connect(path)
    con.execute("UPDATE workbench_agents SET status = 'idle', primary_model = 'claude-sonnet' WHERE agent_id = 'planner'")
    con.commit()
    seed_sqlite(path)
    assert con.execute("SELECT status, primary_model FROM workbench_agents WHERE agent_id = 'planner'").fetchone() == (
        "idle", "claude-sonnet")
    con.close()


def test_pg_twice_writes_each_row_once_and_passes_every_check(pg_db):
    import psycopg

    first = seed_pg(pg_db, "TEST_DSN")
    assert {t: n["inserted"] for t, n in first.items()} == EXPECTED
    with psycopg.connect(pg_db) as con:
        after_first = _counts(con, "loop.")
    second = seed_pg(pg_db, "TEST_DSN")
    assert {t: n["inserted"] for t, n in second.items()} == {t: 0 for t in TABLES}
    with psycopg.connect(pg_db) as con:
        assert _counts(con, "loop.") == after_first
        assert {t: after_first[t] for t in TABLES} == EXPECTED
        assert after_first["workbench_changes"] == 16 and after_first["work_events"] == 4
        assert con.execute("SELECT count(*) FROM loop.workbench_providers WHERE secret_ref IS NOT NULL"
                           " OR key_hint IS NOT NULL OR enabled").fetchone()[0] == 0
        enabled, nxt, payload = con.execute(
            "SELECT enabled, next_run_at, payload_json FROM loop.scheduled_triggers").fetchone()
        assert enabled is False and nxt is None and json.loads(payload)["dry_run"] is True
        assert con.execute("SELECT count(*) FROM loop.workbench_agents WHERE primary_model = 'claude-subscription'"
                           ).fetchone()[0] == 6
        dumped = " ".join(str(v) for t in TABLES for row in con.execute(f"SELECT * FROM loop.{t}").fetchall() for v in row)
        assert not KEY_SHAPE.search(dumped)


def test_pg_dry_run_writes_nothing(pg_db):
    import psycopg

    summary = seed_pg(pg_db, "TEST_DSN", dry_run=True)
    assert {t: n["inserted"] for t, n in summary.items()} == EXPECTED
    with psycopg.connect(pg_db) as con:
        assert all(n == 0 for n in _counts(con, "loop.").values())


def test_migrate_alone_seeds_nothing(pg_server):
    """The real-data harness's gate (spec 0051) counts zero rows in schema loop after migrate and serve: no starter
    row is written by migrate."""
    import psycopg

    from loop_engine.pg_checkpoint import migrate

    name = pg_server.fresh_db(schema=False)
    try:
        dsn = pg_server.dsn(name)
        migrate(dsn, "TEST_DSN")
        migrate(dsn, "TEST_DSN")
        with psycopg.connect(dsn) as con:
            assert all(n == 0 for n in _counts(con, "loop.").values())
    finally:
        pg_server.drop_db(name)


def test_pg_without_the_schema_is_refused(pg_server):
    name = pg_server.fresh_db(schema=False)
    try:
        with pytest.raises(SeedError, match="migrate"):
            seed_pg(pg_server.dsn(name), "TEST_DSN")
    finally:
        pg_server.drop_db(name)


def test_the_cli_exit_codes(tmp_path, monkeypatch, capsys, pg_db):
    path = str(tmp_path / "wb.db")
    assert cli.main(["seed-starter", "--db", path, "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["dry_run"] is False and out["tables"]["work_tasks"] == {"inserted": 4, "present": 4}
    assert cli.main(["seed-starter", "--db", path]) == 0
    assert "work_tasks: wrote 0, 4 present" in capsys.readouterr().out
    assert cli.main(["seed-starter"]) == 2
    monkeypatch.delenv("LOOP_ENGINE_PG_DSN", raising=False)
    assert cli.main(["seed-starter", "--pg-dsn-env"]) == 2
    monkeypatch.setenv("SEED_DSN", pg_db)
    assert cli.main(["seed-starter", "--pg-dsn-env", "SEED_DSN", "--dry-run"]) == 0
    assert cli.main(["seed-starter", "--pg-dsn-env", "SEED_DSN"]) == 0
    capsys.readouterr()
    assert cli.main(["seed-starter", "--pg-dsn-env", "SEED_DSN", "--json"]) == 0
    again = json.loads(capsys.readouterr().out)["tables"]
    assert all(n["inserted"] == 0 for n in again.values())
    # A database that refuses (no schema loop) is exit 1, and the message names no DSN.
    monkeypatch.setenv("SEED_DSN", pg_db.replace("dbname=", "dbname=nope_"))
    assert cli.main(["seed-starter", "--pg-dsn-env", "SEED_DSN"]) == 1
    assert "nope_" not in capsys.readouterr().err


def test_nothing_but_the_command_calls_the_seed():
    """Explicit only: no module imports starter_seed but the CLI's own command."""
    from pathlib import Path

    src = Path(cli.__file__).resolve().parent
    users = sorted(p.name for p in src.glob("*.py") if "starter_seed" in p.read_text(encoding="utf-8")
                   and p.name != "starter_seed.py")
    assert users == ["cli.py"]
