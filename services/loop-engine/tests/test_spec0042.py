"""Spec 0042: connectors and installed plugins on SQLite and PostgreSQL 16 (conftest's `pg_server`), their probe, secret
status and change trail; the pinned skills catalog and the marketplace; the agent box's Job and NetworkPolicy; and serve's
/workbench/connectors, /workbench/plugins, /workbench/marketplace and /workbench/agents/<id>/box-spec routes.
"""

import copy
import datetime
import http.client
import json
import sqlite3
import threading

import psycopg
import pytest

from conftest import SERVICE

from loop_engine import api
from loop_engine.box_runner import IMAGE_ENV, UNPINNED_IMAGE, box_name, box_spec, security_checklist, to_yaml
from loop_engine.checkpoint import CheckpointStore
from loop_engine.marketplace import catalog, catalog_items, catalog_text, marketplace
from loop_engine.safe_fetch import FetchError
from loop_engine.secret_resolver import describe_connector_secret_status
from loop_engine.workbench import (
    CHANGE_KINDS,
    SqliteWorkbenchStore,
    WorkbenchConflict,
    WorkbenchInvalid,
    WorkbenchNotFound,
    check_connector,
    check_endpoint_url,
    check_plugin,
    connector_probe_target,
    probe_connector,
)

NOW = datetime.datetime(2026, 12, 5, 9, 30, tzinfo=datetime.timezone.utc)
TOKEN = "cap-" + "q" * 28 + "-not-a-real-token"
RAW_KEY = "sk-ant-api03-" + "Qx7" * 20  # what a key looks like; refused everywhere, echoed nowhere
SHA = "ab" * 32
GRAFANA = {"id": "grafana", "name": "Grafana", "kind": "grafana", "endpoint_url": "https://grafana.example.com/",
           "secret_ref": "openbao:c1/connectors/grafana", "key_hint": "••••7Q2f"}
PROXMOX = {"id": "proxmox", "name": "Proxmox VE", "kind": "proxmox", "endpoint_url": "https://pve.example.com:8006",
           "access_mode": "approval_gated", "secret_ref": "env:HUB_CONNECTOR_PROXMOX_TOKEN"}
AGENT = {"agent_id": "builder_core", "display_name": "Builder", "skills": ["tdd", "spec", "not-a-real-skill"],
         "box_runtime": "k8s-job", "box_target": "c1", "box_gui_vnc": False}


def clock():
    return NOW


def pg(dsn: str, statement: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "wb.sqlite")
        return lambda: SqliteWorkbenchStore(path, clock=clock)
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    return lambda: PgWorkbenchStore(dsn, clock=clock)


# --- the checks ----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("url, secret_ref, stored", [
    ("https://grafana.example.com/", "openbao:c1/connectors/grafana", "https://grafana.example.com"),
    ("https://sso.example.com/realms/lab/", None, "https://sso.example.com/realms/lab"),
    ("http://localhost:27123", None, "http://localhost:27123"),
    ("http://grafana.monitoring.svc.cluster.local:3000", None, "http://grafana.monitoring.svc.cluster.local:3000"),
    ("https://grafana.monitoring.svc.cluster.local", "env:HUB_CONNECTOR_GRAFANA", "https://grafana.monitoring.svc.cluster.local"),
])
def test_an_endpoint_is_https_or_a_keyless_local_http(url, secret_ref, stored):
    assert check_endpoint_url(url, secret_ref) == stored


@pytest.mark.parametrize("url, secret_ref, rule", [
    ("http://grafana.example.com", None, "http is only for a keyless connector"),
    ("http://localhost:8080", "openbao:c1/connectors/x", "a key never goes in plaintext"),
    ("http://grafana.monitoring.svc.cluster.local", "env:HUB_CONNECTOR_GRAFANA", "a key never goes in plaintext"),
    ("https://192.168.1.10", None, "names a host, not an address"),
    ("https://169.254.169.254/latest", None, "names a host, not an address"),
    ("https://1.1.1.1", None, "names a host, not an address"),
    ("https://grafana.example.com/sk-" + "Q" * 30, None, "endpoint_url holds no key"),
    ("https://grafana.example.com/hook/" + "a" * 40, None, "endpoint_url holds no key"),
    ("https://user:pw@grafana.example.com", None, "no user, password"),
    ("https://grafana.example.com/?token=x", None, "no user, password, query"),
    ("ftp://grafana.example.com", None, "an https URL with a host"),
    ("https://grafana.example.com:0", None, "port"),
])
def test_an_endpoint_that_could_leak_a_key_or_reach_the_inside_is_refused(url, secret_ref, rule):
    with pytest.raises(WorkbenchInvalid, match=rule) as caught:
        check_endpoint_url(url, secret_ref)
    assert url not in str(caught.value)


@pytest.mark.parametrize("change, rule", [
    ({"secret_ref": RAW_KEY}, "never the key itself"),
    ({"key_hint": RAW_KEY[:16]}, "key_hint"),
    ({"key_hint": "abcdefgh"}, "at most 6 letters or digits"),
    ({"secret_ref": "env:ANTHROPIC_API_KEY"}, "LOOP_ENGINE_CONNECTOR_ or HUB_CONNECTOR_"),
    ({"secret_ref": "env:HUB_CONNECTOR_SECRETS_DIR"}, "LOOP_ENGINE_CONNECTOR_ or HUB_CONNECTOR_"),
    ({"secret_ref": "openbao:c1/../root"}, "no '.' or '..' segment"),
    ({"kind": "ssh"}, "kind is one of"),
    ({"access_mode": "admin"}, "access_mode is one of"),
    ({"notes": "token " + RAW_KEY}, "notes holds no key"),
    ({"notes": "n" * 1001}, "notes is a string of 0 to 1000"),
    ({"name": ""}, "name is a string of 1 to 120"),
    ({"id": "Grafana!"}, "id is 1 to 64"),
    ({"password": "x"}, "unknown field: password"),
])
def test_a_connector_with_a_bad_field_is_refused_naming_the_field_never_the_value(change, rule):
    with pytest.raises(WorkbenchInvalid, match=rule) as caught:
        check_connector({**GRAFANA, **change}, partial=False)
    assert RAW_KEY not in str(caught.value) and RAW_KEY[:16] not in str(caught.value)


@pytest.mark.parametrize("data, rule", [
    ({"id": "skill:tdd", "name": "tdd", "kind": "plugin"}, "kind is the id's prefix"),
    ({"id": "tdd", "name": "tdd"}, "id is <kind>:<name>"),
    ({"id": "skill:tdd", "name": "tdd", "sha256": "abc"}, "sha256 is empty or 64"),
    ({"id": "skill:tdd", "name": "tdd", "source_repo": "not a repo"}, "source_repo is empty or <owner>/<repository>"),
    ({"id": "skill:tdd", "name": "tdd", "pinned_ref": "dc7989d; rm -rf /"}, "pinned_ref is a commit or tag"),
    ({"id": "skill:tdd", "name": "tdd", "category": "Big Category"}, "category is 1 to 40"),
    ({"id": "skill:tdd", "name": "tdd", "description": "use " + RAW_KEY}, "description holds no key"),
])
def test_a_plugin_with_a_bad_field_is_refused(data, rule):
    with pytest.raises(WorkbenchInvalid, match=rule):
        check_plugin(data, partial=False)


# --- the stores ----------------------------------------------------------------------------------------------------------


def test_connectors_are_made_changed_at_their_version_and_deleted_each_with_a_change_row(factory):
    with factory() as store:
        made = store.create_connector(GRAFANA, actor="web:jon")
        assert made["endpoint_url"] == "https://grafana.example.com" and made["status"] == "not_tested"
        assert (made["version"], made["access_mode"], made["has_secret_ref"]) == (1, "read_only", True)
        with pytest.raises(WorkbenchConflict):
            store.create_connector(GRAFANA)
        changed = store.update_connector({"id": "grafana", "access_mode": "approval_gated", "version": 1}, actor="web:jon")
        assert (changed["access_mode"], changed["version"]) == ("approval_gated", 2)
        with pytest.raises(WorkbenchConflict, match="changed since the version you read"):
            store.update_connector({"id": "grafana", "enabled": False, "version": 1})
        store.record_connector_probe("grafana", "connected", 41)
        assert store.get_connector("grafana")["status"] == "connected"
        moved = store.update_connector({"id": "grafana", "endpoint_url": "https://grafana2.example.com"})
        assert (moved["status"], moved["last_latency_ms"], moved["last_checked_at"]) == ("not_tested", None, None)
        with pytest.raises(WorkbenchInvalid, match="a key never goes in plaintext"):
            store.update_connector({"id": "grafana", "endpoint_url": "http://localhost:3000"})
        with pytest.raises(WorkbenchNotFound):
            store.update_connector({"id": "ghost", "name": "G"})
        store.create_connector(PROXMOX)
        assert [c["id"] for c in store.list_connectors()] == ["grafana", "proxmox"]
        store.delete_connector("grafana", actor="web:jon")
        with pytest.raises(WorkbenchNotFound):
            store.delete_connector("grafana")
        trail = store.list_changes(entity_kind="connector")["changes"]
        assert [(c["entity_id"], c["op"]) for c in trail] == [
            ("grafana", "deleted"), ("proxmox", "created"), ("grafana", "updated"), ("grafana", "updated"),
            ("grafana", "created")]
        assert trail[-1]["summary"] == ("kind grafana; endpoint host grafana.example.com; access_mode read_only;"
                                        " secret_ref openbao:c1/connectors/grafana")
        assert trail[2]["summary"] == "endpoint host grafana.example.com -> grafana2.example.com"
        assert trail[-1]["actor"] == "web:jon" and "7Q2f" not in json.dumps(trail)


def test_a_refused_change_writes_neither_the_row_nor_its_change(factory):
    with factory() as store:
        store.create_connector(GRAFANA)
        with pytest.raises(WorkbenchInvalid):
            store.update_connector({"id": "grafana", "key_hint": RAW_KEY[:16]})
        assert store.get_connector("grafana")["version"] == 1
        assert store.list_changes(entity_kind="connector")["count"] == 1


def test_plugins_are_installed_toggled_at_their_version_and_uninstalled_with_a_change_row(factory):
    with factory() as store:
        made = store.create_plugin({"id": "skill:tdd", "name": "tdd", "source_repo": "jonhill90/skills",
                                    "pinned_ref": "dc7989d", "sha256": SHA, "category": "engineering"}, actor="web:jon")
        assert (made["kind"], made["installed_by"], made["enabled"], made["version"]) == ("skill", "web:jon", True, 1)
        off = store.update_plugin({"id": "skill:tdd", "enabled": False, "version": 1})
        assert (off["enabled"], off["version"]) == (False, 2)
        with pytest.raises(WorkbenchConflict):
            store.update_plugin({"id": "skill:tdd", "enabled": True, "version": 1})
        with pytest.raises(WorkbenchInvalid, match="cannot be changed"):
            store.update_plugin({"id": "skill:tdd", "kind": "plugin"})
        store.create_plugin({"id": "mcp_bundle:hub-mcp", "name": "hub-mcp"})
        assert [p["id"] for p in store.list_plugins()] == ["mcp_bundle:hub-mcp", "skill:tdd"]
        store.delete_plugin("skill:tdd")
        assert store.get_plugin("skill:tdd") is None
        trail = store.list_changes(entity_kind="plugin")["changes"]
        assert [(c["entity_id"], c["op"], c["summary"]) for c in trail] == [
            ("skill:tdd", "deleted", ""), ("mcp_bundle:hub-mcp", "created", "kind mcp_bundle; pinned_ref none; enabled true"),
            ("skill:tdd", "updated", "enabled false"), ("skill:tdd", "created", "kind skill; pinned_ref dc7989d; enabled true")]
    assert set(CHANGE_KINDS) == {"agent", "provider", "model", "connector", "plugin", "secret", "box", "schedule",
                                 "skill_source", "box_template"}  # spec 0045, 0046, 0047, 0049, 0050


def test_postgres_refuses_a_key_or_a_mismatched_kind_written_around_the_store(pg_db):
    insert = ("INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url, secret_ref, key_hint)"
              " VALUES ('c', 'C', 'grafana', 'https://x', %s, %s)")
    for ref, hint in ((f"openbao:{'a' * 40}", None), ("env:sk-abc", None), (None, "sk-abcdef"), (None, "abcdefgh"),
                      ("openbao:c1/../x", None)):
        with pytest.raises(psycopg.errors.CheckViolation):
            pg(pg_db, insert, ref, hint)
    for url in ("https://x/sk-abcdef", "https://x/" + "a" * 40, "https://x/" + "0f" * 16):
        with pytest.raises(psycopg.errors.CheckViolation):
            pg(pg_db, "INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES ('u', 'U', 'grafana', %s)", url)
    pg(pg_db, insert, "openbao:c1/connectors/grafana", "••••7Q2f")
    with pytest.raises(psycopg.errors.CheckViolation):
        pg(pg_db, "INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES ('d', 'D', 'grafana', 'ftp://x')")
    with pytest.raises(psycopg.errors.CheckViolation):
        pg(pg_db, "INSERT INTO loop.workbench_plugins (id, kind, name) VALUES ('skill:tdd', 'plugin', 'tdd')")
    with pytest.raises(psycopg.errors.CheckViolation):
        pg(pg_db, "INSERT INTO loop.workbench_plugins (id, kind, name, sha256) VALUES ('skill:tdd', 'skill', 'tdd', 'abc')")
    pg(pg_db, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('plugin', 'skill:tdd', 'created', 'api')")
    with pytest.raises(psycopg.errors.CheckViolation):
        pg(pg_db, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('vault', 'x', 'created', 'api')")


def test_the_grants_give_facts_reader_select_and_facts_loader_change_rights_on_connectors_and_plugins(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        with pg_server.admin() as con:
            for role in ("facts_reader", "facts_loader"):
                con.execute(f"DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN"
                            f" CREATE ROLE {role} NOLOGIN; END IF; END $$")
        schema = (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8")
        pg(dsn, schema)
        pg(dsn, schema)  # again: the same grants, nothing doubled
        rights = pg(dsn, "SELECT grantee, table_name, string_agg(privilege_type, ',' ORDER BY privilege_type)"
                         " FROM information_schema.role_table_grants WHERE table_schema = 'loop'"
                         " AND table_name IN ('workbench_connectors', 'workbench_plugins')"
                         " AND grantee IN ('facts_reader', 'facts_loader') GROUP BY 1, 2 ORDER BY 1, 2")
        assert rights == [("facts_loader", "workbench_connectors", "DELETE,INSERT,SELECT,UPDATE"),
                          ("facts_loader", "workbench_plugins", "DELETE,INSERT,SELECT,UPDATE"),
                          ("facts_reader", "workbench_connectors", "SELECT"),
                          ("facts_reader", "workbench_plugins", "SELECT")]
    finally:
        pg_server.drop_db(name)


def test_migrating_a_spec_0041_database_adds_both_tables_keeps_every_row_and_runs_twice(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg(dsn, (SERVICE / "tests" / "loop_schema_before_0042.sql").read_text(encoding="utf-8"))
        pg(dsn, "INSERT INTO loop.workbench_agents (agent_id, display_name, handle) VALUES ('a', 'A', '@a')")
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('agent', 'a', 'created', 'api')")
        assert pg(dsn, "SELECT to_regclass('loop.workbench_connectors') IS NULL") == [(True,)]
        for _ in range(2):
            pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        assert pg(dsn, "SELECT count(*) FROM loop.workbench_agents") == [(1,)]
        assert pg(dsn, "SELECT entity_kind, entity_id FROM loop.workbench_changes") == [("agent", "a")]
        from loop_engine.pg_checkpoint import PgWorkbenchStore

        with PgWorkbenchStore(dsn, clock=clock) as store:
            store.create_connector(GRAFANA)
            store.create_plugin({"id": "skill:tdd", "name": "tdd"})
            assert store.list_changes()["count"] == 3
    finally:
        pg_server.drop_db(name)


def test_an_old_sqlite_file_gains_the_new_change_kinds_keeps_its_trail_and_its_guards(tmp_path):
    path = tmp_path / "old.sqlite"
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE workbench_changes (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          entity_kind TEXT NOT NULL CHECK (entity_kind IN ('agent', 'provider', 'model')),
          entity_id TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 256),
          op TEXT NOT NULL CHECK (op IN ('created', 'updated', 'deleted')),
          actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
          changed_fields TEXT NOT NULL DEFAULT '[]' CHECK (json_type(changed_fields) = 'array'),
          summary TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 1000),
          created_at TEXT NOT NULL);
        INSERT INTO workbench_changes (entity_kind, entity_id, op, actor, created_at)
          VALUES ('agent', 'a', 'created', 'api', '2026-12-01T00:00:00.000000+00:00');
    """)
    db.close()
    for _ in range(2):  # opening it again changes nothing more
        with SqliteWorkbenchStore(str(path), clock=clock) as store:
            store.create_plugin({"id": f"skill:s{_}", "name": "s"})
            assert [c["entity_kind"] for c in store.list_changes()["changes"]][-1] == "agent"
            with pytest.raises(sqlite3.DatabaseError, match="append-only"):
                store._db.execute("DELETE FROM workbench_changes")
    with SqliteWorkbenchStore(str(path)) as store:
        assert store.list_changes()["count"] == 3


# --- the probe and the key's status ------------------------------------------------------------------------------------


def _probe_with(result):
    def probe(url, local):
        if isinstance(result, Exception):
            raise result
        return result
    return probe


@pytest.mark.parametrize("result, status, reason", [
    (200, "connected", None),
    (204, "connected", None),
    (401, "auth_required", "auth_required"),
    (403, "auth_required", "auth_required"),
    (404, "error", "client_error"),
    (503, "error", "server_error"),
    (302, "error", "unexpected_status"),
    ("200", "error", "probe_error"),
    (FetchError("blocked", "ssrf_blocked"), "unreachable", "ssrf_blocked"),
    (FetchError("timed out", "timeout"), "unreachable", "timeout"),
    (RuntimeError("boom https://grafana.example.com"), "error", "probe_error"),
])
def test_a_connector_probe_is_honest_and_never_names_its_url(result, status, reason):
    with SqliteWorkbenchStore(clock=clock) as store:
        store.create_connector(GRAFANA)
        answer = probe_connector(store, "grafana", _probe_with(result), timer=iter([1.0, 1.042]).__next__)
        assert (answer["status"], answer["reason"]) == (status, reason)
        assert "grafana.example.com" not in json.dumps(answer)
        row = store.get_connector("grafana")
        assert row["status"] == status and row["last_checked_at"] == NOW.isoformat(timespec="microseconds")
        assert row["last_latency_ms"] == (None if isinstance(result, Exception) else 42)
        with pytest.raises(WorkbenchNotFound):
            probe_connector(store, "ghost", _probe_with(200))


def test_each_kind_asks_its_keyless_path_and_only_loopback_or_a_cluster_service_is_local():
    assert connector_probe_target({"kind": "proxmox", "endpoint_url": "https://pve.example.com:8006",
                                   "secret_ref": None}) == ("https://pve.example.com:8006/api2/json/version", False)
    assert connector_probe_target({"kind": "keycloak", "endpoint_url": "https://sso.example.com/realms/lab",
                                   "secret_ref": None}) == (
        "https://sso.example.com/realms/lab/.well-known/openid-configuration", False)
    assert connector_probe_target({"kind": "obsidian", "endpoint_url": "http://localhost:27123",
                                   "secret_ref": None}) == ("http://localhost:27123/", True)
    assert connector_probe_target({"kind": "grafana", "endpoint_url": "http://grafana.monitoring.svc.cluster.local",
                                   "secret_ref": None}) == ("http://grafana.monitoring.svc.cluster.local/api/health", True)


def test_a_connectors_secret_status_says_where_its_key_is_never_the_key(tmp_path):
    env = {"HUB_CONNECTOR_PROXMOX_TOKEN": "pve-token-value", "ANTHROPIC_API_KEY": "x"}
    assert describe_connector_secret_status(None, environ=env) == "not_required"
    assert describe_connector_secret_status("env:HUB_CONNECTOR_PROXMOX_TOKEN", environ=env) == "ready"
    assert describe_connector_secret_status("env:HUB_CONNECTOR_GRAFANA", environ=env) == "not_mounted"
    assert describe_connector_secret_status("env:ANTHROPIC_API_KEY", environ=env) == "disallowed"
    assert describe_connector_secret_status(RAW_KEY, environ=env) == "disallowed"
    (tmp_path / "c1").mkdir()
    (tmp_path / "c1" / "grafana").write_text("glsa_value\n")
    assert describe_connector_secret_status("openbao:c1/grafana", environ={}, secrets_dir=tmp_path) == "ready"
    assert describe_connector_secret_status("openbao:c1/opnsense", environ={}, secrets_dir=tmp_path) == "not_mounted"
    # The providers' directory is never read for a connector.
    assert describe_connector_secret_status(
        "openbao:c1/grafana", environ={"LOOP_ENGINE_PROVIDER_SECRETS_DIR": str(tmp_path)}) == "not_mounted"
    assert describe_connector_secret_status(
        "openbao:c1/grafana", environ={"LOOP_ENGINE_CONNECTOR_SECRETS_DIR": str(tmp_path)}) == "ready"


# --- the catalog and the marketplace -------------------------------------------------------------------------------------


def test_the_catalog_is_44_skills_pinned_at_dc7989d_and_published_byte_for_byte():
    assert (SERVICE / "schemas" / "skills_catalog.json").read_text(encoding="utf-8") == catalog_text()
    data = catalog()
    assert (data["source_repo"], data["pinned_ref"], len(data["skills"])) == ("jonhill90/skills", "dc7989d", 44)
    items = catalog_items(data)
    assert len(items) == 47 and [i["kind"] for i in items[-3:]] == ["plugin", "mcp_bundle", "plugin"]
    for item in items:
        check_plugin({k: item[k] for k in ("id", "kind", "name", "source_repo", "pinned_ref", "sha256", "category",
                                           "description")}, partial=False)


def test_the_marketplace_merges_the_catalog_with_what_is_installed_and_hides_nothing():
    items = {i["id"]: i for i in catalog_items()}
    tdd = items["skill:tdd"]
    rows = [
        {"id": "skill:tdd", "kind": "skill", "name": "tdd", "source_repo": "jonhill90/skills", "pinned_ref": "dc7989d",
         "sha256": tdd["sha256"], "category": "engineering", "description": "", "enabled": True, "version": 1},
        {"id": "skill:spec", "kind": "skill", "name": "spec", "source_repo": "jonhill90/skills", "pinned_ref": "0000000",
         "sha256": "", "category": "planning", "description": "", "enabled": False, "version": 3},
        {"id": "skill:homegrown", "kind": "skill", "name": "homegrown", "source_repo": "", "pinned_ref": "",
         "sha256": "", "category": "general", "description": "", "enabled": True, "version": 1},
    ]
    m = marketplace(rows)
    got = {i["id"]: i for i in m["items"]}
    assert (m["count"], m["skills"], m["installed"], m["enabled"]) == (48, 44, 3, 2)
    assert (got["skill:tdd"]["installed"], got["skill:tdd"]["enabled"], got["skill:tdd"]["pin_matches"]) == (True, True, True)
    assert (got["skill:spec"]["enabled"], got["skill:spec"]["pin_matches"], got["skill:spec"]["installed_version"]) == (False, False, 3)
    assert got["skill:homegrown"]["listed"] is False and got["skill:homegrown"]["pin_matches"] is None
    assert got["skill:prd"]["installed"] is False and got["skill:prd"]["pin_matches"] is None


# --- the agent box -------------------------------------------------------------------------------------------------------


def parse_yaml(text: str) -> list:
    """The subset box_runner.to_yaml writes: block mappings and sequences, JSON scalars, '---' between documents."""
    docs, current = [], []
    for line in text.splitlines():
        if line.startswith("#"):
            continue
        if line == "---":
            if current:
                docs.append(current)
            current = []
        elif line.strip():
            current.append(line)
    docs.append(current)
    return [_block(lines, 0, 0)[0] for lines in docs]


def _indent(line):
    return len(line) - len(line.lstrip(" "))


def _block(lines, i, indent):
    if lines[i][indent:].startswith("- "):
        out = []
        while i < len(lines) and _indent(lines[i]) == indent and lines[i][indent:].startswith("- "):
            rest = lines[i][indent + 2:]
            if ": " in rest or rest.endswith(":"):
                lines[i] = " " * (indent + 2) + rest
                value, i = _block(lines, i, indent + 2)
            else:
                value, i = json.loads(rest), i + 1
            out.append(value)
        return out, i
    out = {}
    while i < len(lines) and _indent(lines[i]) == indent and not lines[i][indent:].startswith("- "):
        text = lines[i][indent:]
        key, _, rest = text.partition(":")
        key = json.loads(key) if key.startswith('"') else key
        if rest.strip():
            out[key], i = json.loads(rest.strip()), i + 1
        else:
            out[key], i = _block(lines, i + 1, indent + 2)
    return out, i


def test_the_box_is_a_hardened_job_and_a_default_deny_policy_its_yaml_the_same_manifests():
    spec = box_spec(AGENT, environ={})
    job, policy = spec["manifests"]["job"], spec["manifests"]["network_policy"]
    assert parse_yaml(spec["manifest_yaml"]) == [job, policy]
    assert box_spec(copy.deepcopy(AGENT), environ={}) == spec  # deterministic: no time, no randomness
    pod = job["spec"]["template"]["spec"]
    box = pod["containers"][0]
    assert job["metadata"]["name"] == "hub-box-builder-core"
    assert (job["spec"]["backoffLimit"], job["spec"]["activeDeadlineSeconds"], job["spec"]["ttlSecondsAfterFinished"]) == (0, 1800, 3600)
    assert pod["automountServiceAccountToken"] is False and pod["securityContext"]["runAsUser"] == 1000
    assert pod["securityContext"]["seccompProfile"] == {"type": "RuntimeDefault"}
    assert box["securityContext"] == {
        "runAsNonRoot": True, "runAsUser": 1000, "readOnlyRootFilesystem": True, "allowPrivilegeEscalation": False,
        "privileged": False, "capabilities": {"drop": ["ALL"]}, "seccompProfile": {"type": "RuntimeDefault"}}
    assert {e["name"]: e["value"] for e in box["env"]} == {
        "HUB_AGENT_ID": "builder_core", "HUB_BOX_TARGET": "c1", "HUB_BOX_SKILLS_COUNT": "3",
        "HUB_LOOP_ENGINE_URL": "http://loop-engine.loop-engine.svc.cluster.local:8090"}  # spec 0050: LOOP_ENGINE_NAMESPACE
    # Spec 0050: an argv keep-alive; spec 0058: for the agent-box image, its own entrypoint under tini.
    assert box["command"] == ["/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint"]
    assert [v["name"] for v in pod["volumes"]] == ["workspace", "tmp"] and all("emptyDir" in v for v in pod["volumes"])
    assert [m["mountPath"] for m in box["volumeMounts"]] == ["/workspace", "/tmp"]
    assert "ports" not in box
    assert policy["spec"]["policyTypes"] == ["Ingress", "Egress"] and policy["spec"]["ingress"] == []
    assert [[p["port"] for p in r["ports"]] for r in policy["spec"]["egress"]] == [[53, 53], [8090]]
    assert policy["spec"]["egress"][0]["to"][0]["namespaceSelector"]["matchLabels"] == {"kubernetes.io/metadata.name": "kube-system"}
    # Unpinned image: every check passes but the image's, and the readiness says to pin it.
    failed = [c["id"] for c in spec["checklist"] if not c["ok"]]
    assert failed == ["image_pinned_by_digest"] and spec["image"] == UNPINNED_IMAGE
    assert "Pin the image by digest" in spec["readiness"]["detail"]
    pinned = box_spec(AGENT, environ={IMAGE_ENV: "ghcr.io/example/agent-box@sha256:" + "0" * 64})
    assert (pinned["checks_passed"], pinned["checks_total"], pinned["image_pinned"]) == (15, 15, True)  # spec 0050: argv_command
    for text in (spec["manifest_yaml"], json.dumps(spec)):
        assert "secretKeyRef" not in text and "sk-" not in text


@pytest.mark.parametrize("target, runtime, status, label", [
    ("c1", "k8s-job", "manifest_ready_manual_apply", "Manifest ready · c1"),
    ("talos", "k8s-job", "target_cluster_not_attached", "Talos cluster not attached"),
    ("azure", "container", "tofu_provider_not_attached", "Azure OpenTofu not attached"),
    ("c1", "none", "no_box_configured", "No box configured"),
])
def test_the_readiness_is_honest_for_each_target(target, runtime, status, label):
    spec = box_spec({**AGENT, "box_target": target, "box_runtime": runtime}, environ={})
    assert (spec["target_status"], spec["readiness"]["label"]) == (status, label)
    assert spec["readiness"]["apply"] == ("manual" if status == "manifest_ready_manual_apply" else "none")
    assert (spec["manifests"] is None) == (runtime == "none") and (spec["manifest_yaml"] is None) == (runtime == "none")


def test_vnc_is_an_opt_in_loopback_profile_that_exposes_nothing():
    spec = box_spec({**AGENT, "box_gui_vnc": True}, environ={})
    assert spec["vnc"]["vncProfile"] == "opt-in-sidecar-required" and spec["vnc"]["exposed"] is False
    job = spec["manifests"]["job"]
    assert job["spec"]["template"]["metadata"]["annotations"]["hub-box/vnc-bind"] == "loopback:5900"
    assert "ports" not in job["spec"]["template"]["spec"]["containers"][0]
    assert spec["manifests"]["network_policy"]["spec"]["ingress"] == []
    assert {c["id"]: c["ok"] for c in spec["checklist"]}["vnc_loopback_only"] is True
    assert box_spec(AGENT, environ={})["vnc"] is None


@pytest.mark.parametrize("break_it, check", [
    (lambda j, p: j["spec"]["template"]["spec"]["containers"][0]["securityContext"].update(readOnlyRootFilesystem=False), "read_only_rootfs"),
    (lambda j, p: j["spec"]["template"]["spec"].update(automountServiceAccountToken=True), "no_service_account_token"),
    (lambda j, p: j["spec"]["template"]["spec"]["securityContext"].update(runAsUser=0), "non_root"),
    (lambda j, p: j["spec"]["template"]["spec"]["containers"][0]["securityContext"]["capabilities"].update(add=["NET_ADMIN"]), "drop_all_capabilities"),
    (lambda j, p: p["spec"].update(ingress=[{}]), "default_deny_netpol"),
    (lambda j, p: p["spec"]["egress"].append({"ports": [{"protocol": "TCP", "port": 443}]}), "default_deny_netpol"),
    (lambda j, p: j["spec"]["template"]["spec"]["containers"][0]["env"].append({"name": "K", "value": RAW_KEY}), "no_raw_keys_in_env"),
    (lambda j, p: j["spec"]["template"]["spec"]["containers"][0]["env"].append({"name": "K", "valueFrom": {}}), "no_raw_keys_in_env"),
    (lambda j, p: j["spec"]["template"]["spec"]["containers"][0].update(ports=[{"containerPort": 5900}]), "no_exposed_ports"),
    (lambda j, p: j["spec"]["template"]["spec"]["volumes"].append({"name": "h", "hostPath": {"path": "/"}}), "writable_only_emptydir"),
    (lambda j, p: j["spec"].update(backoffLimit=3), "bounded_run"),
])
def test_the_checklist_is_read_from_the_manifests_so_breaking_one_property_fails_its_check(break_it, check):
    spec = box_spec(AGENT, environ={IMAGE_ENV: "ghcr.io/example/agent-box@sha256:" + "0" * 64})
    job, policy = copy.deepcopy(spec["manifests"]["job"]), copy.deepcopy(spec["manifests"]["network_policy"])
    break_it(job, policy)
    assert [c["id"] for c in security_checklist(job, policy) if not c["ok"]] == [check]


def test_a_long_agent_id_still_makes_a_dns_name_and_the_yaml_quotes_every_string():
    name = box_name("a" * 64)
    assert len(name) <= 63 and name.startswith("hub-box-a") and not name.endswith("-")
    assert to_yaml({"a": "yes", "b": ["1", True, 1], "c": {}, "d": [], "e": None}) == (
        'a: "yes"\nb:\n  - "1"\n  - true\n  - 1\nc: {}\nd: []\ne: null\n')


# --- the routes ----------------------------------------------------------------------------------------------------------


class Client:
    def __init__(self, port: int, token: str | None) -> None:
        self.port, self.token = port, token

    def __call__(self, method: str, path: str, body=None, headers=None):
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        hdrs = dict(headers or {})
        if self.token:
            hdrs.setdefault("Authorization", f"Bearer {self.token}")
        data = None if body is None else json.dumps(body).encode()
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

    def start(workbench_factory, probe=None):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True, workbench_factory=workbench_factory,
                                 connector_probe=probe or (lambda url, local: 200))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], TOKEN)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_the_spec_0042_routes_connect_test_install_list_and_build_a_box(serve, factory, monkeypatch):
    monkeypatch.setenv("HUB_CONNECTOR_PROXMOX_TOKEN", "pve-token-value")
    seen = []
    call = serve(factory, probe=lambda url, local: seen.append((url, local)) or 401)
    actor = {"X-Central-Hub-Actor": "web:jon"}
    status, body, headers = call("POST", "/workbench/connectors", PROXMOX, actor)
    assert (status, headers["Location"], body["connector"]["secret_status"]) == (201, "/workbench/connectors/proxmox", "ready")
    status, body, _ = call("POST", "/workbench/connectors", GRAFANA)
    assert (status, body["connector"]["secret_status"]) == (201, "not_mounted")
    assert call("POST", "/workbench/connectors", GRAFANA)[:2] == (409, {"error": "the id is taken"})
    status, body, _ = call("POST", "/workbench/connectors/proxmox/test", {})
    assert (status, body["status"], body["reason"], body["http_status"]) == (200, "auth_required", "auth_required", 401)
    assert seen == [("https://pve.example.com:8006/api2/json/version", False)] and "pve.example.com" not in json.dumps(body)
    status, body, _ = call("PATCH", "/workbench/connectors/proxmox", {"enabled": False, "version": 1}, actor)
    assert (status, body["connector"]["enabled"], body["connector"]["version"]) == (200, False, 2)
    assert call("PATCH", "/workbench/connectors/proxmox", {"enabled": True, "version": 1})[0] == 409
    assert call("PATCH", "/workbench/connectors/proxmox", {"id": "other"})[0] == 400
    status, body, _ = call("GET", "/workbench/connectors")
    assert (status, [c["id"] for c in body["connectors"]], body["connectors"][1]["status"]) == (
        200, ["grafana", "proxmox"], "auth_required")
    for bad in ({**GRAFANA, "id": "g2", "secret_ref": RAW_KEY}, {**GRAFANA, "id": "g3", "key_hint": RAW_KEY[:16]},
                {**GRAFANA, "id": "g4", "endpoint_url": "https://172.16.0.5"}):
        status, body, _ = call("POST", "/workbench/connectors", bad)
        assert status == 400 and RAW_KEY[:12] not in json.dumps(body) and "172.16.0.5" not in json.dumps(body)
    assert call("DELETE", "/workbench/connectors/grafana")[:2] == (200, {"deleted": True, "id": "grafana"})
    assert call("DELETE", "/workbench/connectors/grafana")[0] == 404

    tdd = next(i for i in catalog_items() if i["id"] == "skill:tdd")
    install = {k: tdd[k] for k in ("id", "kind", "name", "source_repo", "pinned_ref", "sha256", "category", "description")}
    status, body, headers = call("POST", "/workbench/plugins", install, actor)
    assert (status, headers["Location"], body["plugin"]["installed_by"]) == (201, "/workbench/plugins/skill%3Atdd", "web:jon")
    status, body, _ = call("PATCH", "/workbench/plugins/skill%3Atdd", {"enabled": False})
    assert (status, body["plugin"]["enabled"], body["plugin"]["version"]) == (200, False, 2)
    status, body, _ = call("GET", "/workbench/marketplace")
    item = next(i for i in body["items"] if i["id"] == "skill:tdd")
    assert (status, body["pinned_ref"], body["skills"], body["installed"]) == (200, "dc7989d", 44, 1)
    assert (item["installed"], item["enabled"], item["pin_matches"]) == (True, False, True)
    assert call("GET", "/workbench/plugins")[1]["count"] == 1
    assert call("DELETE", "/workbench/plugins/skill%3Atdd")[:2] == (200, {"deleted": True, "id": "skill:tdd"})
    assert call("GET", "/workbench/plugins/skill%3Atdd")[0] == 405
    assert call("PATCH", "/workbench/plugins/tdd", {"enabled": True})[0] == 400

    assert call("POST", "/workbench/agents", AGENT)[0] == 201
    status, body, _ = call("GET", "/workbench/agents/builder_core/box-spec")
    assert (status, body["target_status"], body["manifests"]["job"]["metadata"]["name"]) == (
        200, "manifest_ready_manual_apply", "hub-box-builder-core")
    assert call("GET", "/workbench/agents/ghost/box-spec")[:2] == (404, {"error": "no such agent"})
    assert call("POST", "/workbench/agents/builder_core/box-spec", {})[0] == 405
    assert call("GET", "/workbench/marketplace?q=x")[0] == 400

    kinds = [c["entity_kind"] for c in call("GET", "/workbench/changes?limit=50")[1]["changes"]]
    assert {"connector", "plugin", "agent"} <= set(kinds)
    assert call("GET", "/workbench/changes?kind=connector")[1]["count"] == 4


def test_the_routes_need_the_token_and_are_off_without_a_store(serve):
    server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        call = Client(server.server_address[1], TOKEN)
        for path in ("/workbench/connectors", "/workbench/plugins", "/workbench/marketplace", "/workbench/agents/a/box-spec"):
            assert call("GET", path)[0] == 503, path
            assert Client(server.server_address[1], None)("GET", path)[0] == 401, path
    finally:
        server.shutdown()
        server.server_close()


def test_the_log_names_the_new_routes_and_hides_every_id():
    assert api._logged_route("/workbench/connectors/proxmox/test") == "/workbench/connectors/*/test"
    assert api._logged_route("/workbench/agents/secret-name/box-spec") == "/workbench/agents/*/box-spec"
    assert api._logged_route("/workbench/plugins/skill%3Atdd") == "/workbench/plugins/*"
    assert api._logged_route("/workbench/marketplace?token=x") == "/workbench/marketplace"
    assert api._logged_route("/workbench/runs/x/box-spec") == "/workbench/*/*/box-spec"
