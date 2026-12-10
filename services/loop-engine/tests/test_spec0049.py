"""Spec 0049: the openbao, kubernetes, paperclip and tailscale connector kinds, and the skill sources (git marketplaces, plugin
repositories and custom skills) an admin registers beside the pinned catalog, on SQLite and PostgreSQL 16 (conftest's
`pg_server`): their checks (https to a named public host, no key anywhere), their routes through serve, the change
trail, the upgrade from spec 0048's file and facts_reader reading the sources only. The operational graphs describe
themselves as Central Hub's own loops, not the paper's.
"""

import json
import sqlite3
import threading

import psycopg
import pytest
from test_workbench import Client

from conftest import SERVICE

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.skill_sources import SkillSources, check_markdown, check_ref, check_repo_url, check_source_id
from loop_engine.workbench import (CHANGE_KINDS, CONNECTOR_KINDS, CONNECTOR_PROBE_PATHS, SqliteWorkbenchStore,
                                   WorkbenchInvalid, WorkbenchNotFound)

TOKEN = "spec49-" + "t" * 24 + "-not-a-real-token"
ACTOR = {"X-Central-Hub-Actor": "web:jon"}
SKILL = "---\nname: release-notes\ndescription: Write release notes from merged pull requests.\n---\n\n# Release notes\n\nRead the merged PRs, group them, cite each.\n"
# Key-shaped values built by concatenation, so no literal key or private-key header is in the repository.
FAKE_SK = "sk-" + "ant-" + "Zq9" * 12
FAKE_GHP = "gh" + "p_" + "A1b2" * 9
PEM = "-----" + "BEGIN " + "RSA PRIVATE" + " KEY-----"
OPS_GRAPHS = ("task-dag-execute", "error-recovery", "contradiction-resolve", "saga-compensate", "ontology-evolve",
              "graph-evolve", "topology-route")


def pg(dsn: str, statement, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "wb49.sqlite")
        made = lambda: SqliteWorkbenchStore(path)  # noqa: E731
        made.kind = "sqlite"
        return made
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    made = lambda: PgWorkbenchStore(dsn)  # noqa: E731
    made.kind = "pg"
    return made


@pytest.fixture
def serve():
    servers = []

    def start(workbench_factory, quiet=True):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=quiet,
                                 workbench_factory=workbench_factory)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], TOKEN)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


# --- the connector kinds ---------------------------------------------------------------------------------------------------


def test_openbao_kubernetes_paperclip_and_tailscale_are_connector_kinds_with_keyless_probe_paths():
    assert CONNECTOR_KINDS == ("proxmox", "grafana", "opnsense", "keycloak", "obsidian", "azure_tofu", "mcp_server",
                               "git_forge", "openbao", "kubernetes", "paperclip", "tailscale", "cloudflare",
                               "web_feed")  # + spec 0078, web_feed
    assert [CONNECTOR_PROBE_PATHS[k] for k in ("openbao", "kubernetes", "paperclip", "tailscale")] == [
        "/v1/sys/health", "/version", "", "/api/v2"]
    assert set(CONNECTOR_PROBE_PATHS) == set(CONNECTOR_KINDS)
    assert "skill_source" in CHANGE_KINDS


def test_the_new_connector_kinds_are_saved_through_serve(factory, serve):
    call = serve(factory)
    for cid, kind, url in (("openbao", "openbao", "https://bao.example.com"),
                           ("c1", "kubernetes", "https://k8s.example.com:6443"),
                           ("paperclip", "paperclip", "https://paperclip.example.com"),
                           ("tailnet", "tailscale", "https://api.tailscale.com")):
        status, body, _ = call("POST", "/workbench/connectors", {"id": cid, "name": cid, "kind": kind,
                                                                  "endpoint_url": url,
                                                                  "secret_ref": f"vault:connectors/{cid}"})
        assert status == 201, body
        assert body["connector"]["kind"] == kind
    assert call("POST", "/workbench/connectors", {"id": "x", "name": "x", "kind": "talos",
                                                  "endpoint_url": "https://x.example.com"})[0] == 400
    kinds = sorted(c["kind"] for c in call("GET", "/workbench/connectors")[1]["connectors"])
    assert kinds == ["kubernetes", "openbao", "paperclip", "tailscale"]


# --- the checks ----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("url", [
    "http://github.com/jonhill90/skills",  # never http
    "https://localhost/skills", "https://127.0.0.1/skills", "https://[::1]/x", "https://203.0.113.9/x",
    "https://git.svc.cluster.local/x", "https://gitea.internal/x", "https://nas.local/x", "https://gitea/x",
    "https://user@github.com/x", "https://user:pw@github.com/x", "https://github.com/x?token=1", "https://github.com/x#y",
    "https://github.com/" + FAKE_GHP, "https://github.com/a b", "ftp://github.com/x", "https://github.com/../x",
    "github.com/jonhill90/skills",
])
def test_a_repo_url_is_https_to_a_named_public_host_and_holds_no_key(url):
    with pytest.raises(WorkbenchInvalid):
        check_repo_url(url)


def test_a_good_repo_url_is_kept_without_its_trailing_slash():
    assert check_repo_url("https://github.com/anthropics/skills/") == "https://github.com/anthropics/skills"
    assert check_repo_url("https://codeberg.org") == "https://codeberg.org"


def test_a_ref_is_a_branch_tag_or_commit_and_never_a_key():
    for ok in ("main", "v1.2.0", "release/2026-12", "dc7989d", "a" * 40):
        assert check_ref(ok) == ok
    assert check_ref(None) is None
    for bad in ("", "../main", "a b", "x" * 129, FAKE_SK, "A1b2" * 12, 7):
        with pytest.raises(WorkbenchInvalid):
            check_ref(bad)


def test_a_custom_skill_s_text_holds_no_key_credential_or_private_key():
    assert check_markdown(SKILL) == SKILL
    for bad in (SKILL + f"\nexport ANTHROPIC_API_KEY={FAKE_SK}\n", SKILL + f"\n{FAKE_GHP}\n", SKILL + "\n" + PEM + "\n",
                SKILL + "\nAuthorization: Bearer abcdefgh12345678\n", "", " ", "x" * 65537):
        with pytest.raises(WorkbenchInvalid):
            check_markdown(bad)


def test_a_source_id_is_src_and_hex():
    assert check_source_id("src-0123456789abcdef") == "src-0123456789abcdef"
    for bad in ("src-XYZ", "sch-0123456789abcdef", "src-0123", None):
        with pytest.raises(WorkbenchInvalid):
            check_source_id(bad)


# --- the store -----------------------------------------------------------------------------------------------------------


def test_each_kind_is_made_changed_and_deleted_with_a_change_row(factory):
    sources = SkillSources()
    with factory() as store:
        market = sources.create(store, {"name": "Anthropic skills", "kind": "git_marketplace",
                                        "repo_url": "https://github.com/anthropics/skills", "ref": "main",
                                        "description": "The public skills marketplace"}, actor="web:jon")
        repo = sources.create(store, {"name": "One plugin", "kind": "plugin_repo",
                                      "repo_url": "https://github.com/example/plugin"}, actor="web:jon")
        mine = sources.create(store, {"name": "Release notes", "kind": "custom_skill", "skill_markdown": SKILL,
                                      "enabled": False}, actor="web:jon")
        assert market["source_id"].startswith("src-") and market["created_by"] == "web:jon"
        assert (market["kind"], market["ref"], market["skill_markdown"], market["enabled"]) == (
            "git_marketplace", "main", None, True)
        assert (repo["ref"], repo["description"]) == (None, "")
        assert (mine["repo_url"], mine["ref"], mine["skill_markdown"], mine["enabled"]) == (None, None, SKILL, False)
        assert [s["name"] for s in sources.listing(store)["skill_sources"]] == ["Anthropic skills", "One plugin",
                                                                                "Release notes"]
        changed = sources.update(store, market["source_id"], {"ref": "dc7989d", "enabled": False}, actor="web:jon")
        assert (changed["ref"], changed["enabled"]) == ("dc7989d", False)
        assert sources.update(store, mine["source_id"], {"skill_markdown": SKILL + "\nMore.\n"})["skill_markdown"].endswith("More.\n")
        for bad in ({"kind": "plugin_repo"}, {"repo_url": None}, {"skill_markdown": SKILL}, {}, {"nope": 1},
                    {"ref": "../x"}, {"name": FAKE_SK}, {"description": f"key {FAKE_SK}"}):
            with pytest.raises(WorkbenchInvalid):
                sources.update(store, market["source_id"], bad)
        with pytest.raises(WorkbenchInvalid):
            sources.update(store, mine["source_id"], {"repo_url": "https://github.com/x/y"})
        assert sources.delete(store, repo["source_id"]) == {"deleted": True, "source_id": repo["source_id"]}
        with pytest.raises(WorkbenchNotFound):
            sources.get(store, repo["source_id"])
        trail = store.list_changes(entity_kind="skill_source")["changes"]
        assert [c["op"] for c in reversed(trail)] == ["created", "created", "created", "updated", "updated", "deleted"]
        assert all(FAKE_SK not in json.dumps(c) for c in trail)
        assert trail[-1]["summary"] == "git_marketplace; https://github.com/anthropics/skills @ main; enabled"


@pytest.mark.parametrize("body", [
    {"name": "x", "kind": "git_marketplace"},  # no URL
    {"name": "x", "kind": "custom_skill"},  # no text
    {"name": "x", "kind": "custom_skill", "skill_markdown": SKILL, "repo_url": "https://github.com/x/y"},
    {"name": "x", "kind": "custom_skill", "skill_markdown": SKILL, "ref": "main"},
    {"name": "x", "kind": "plugin_repo", "repo_url": "https://github.com/x/y", "skill_markdown": SKILL},
    {"name": "x", "kind": "skills_dir", "repo_url": "https://github.com/x/y"},
    {"kind": "plugin_repo", "repo_url": "https://github.com/x/y"},
    {"name": "x", "kind": "plugin_repo", "repo_url": "https://github.com/x/y", "enabled": "yes"},
    {"name": "x", "kind": "plugin_repo", "repo_url": "https://github.com/x/y", "id": "src-0123456789abcdef"},
    {"name": "x", "kind": "custom_skill", "skill_markdown": SKILL + PEM},
])
def test_a_source_of_the_wrong_shape_is_refused_and_nothing_is_written(body):
    with SqliteWorkbenchStore() as store:
        with pytest.raises(WorkbenchInvalid):
            SkillSources().create(store, body)
        assert SkillSources().listing(store)["count"] == 0
        assert store.list_changes(entity_kind="skill_source")["count"] == 0


# --- the routes --------------------------------------------------------------------------------------------------------


def test_the_skill_source_routes_through_serve(factory, serve, capsys):
    call = serve(factory, quiet=False)
    assert call("GET", "/workbench/skill-sources")[:2] == (200, {"skill_sources": [], "count": 0})
    status, made, headers = call("POST", "/workbench/skill-sources", {
        "name": "Team marketplace", "kind": "git_marketplace", "repo_url": "https://github.com/example/marketplace",
        "ref": "v1.0.0"}, headers=ACTOR)
    sid = made["skill_source"]["source_id"]
    assert status == 201 and headers["Location"] == f"/workbench/skill-sources/{sid}"
    assert set(made["skill_source"]) == {"source_id", "name", "kind", "repo_url", "ref", "description",
                                         "skill_markdown", "enabled", "created_by", "created_at", "updated_at"}
    assert made["skill_source"]["created_by"] == "web:jon"
    status, skill, _ = call("POST", "/workbench/skill-sources", {"name": "Release notes", "kind": "custom_skill",
                                                                  "skill_markdown": SKILL})
    assert status == 201 and skill["skill_source"]["created_by"] == "api"
    status, body, _ = call("PATCH", f"/workbench/skill-sources/{sid}", {"enabled": False})
    assert status == 200 and body["skill_source"]["enabled"] is False
    for method, path, sent, code in (
            ("POST", "/workbench/skill-sources", {"name": "x", "kind": "git_marketplace", "repo_url": "http://github.com/x"}, 400),
            ("POST", "/workbench/skill-sources", {"name": "x", "kind": "plugin_repo", "repo_url": "https://192.0.2.4/x"}, 400),
            ("POST", "/workbench/skill-sources", {"name": "x", "kind": "custom_skill", "skill_markdown": f"key {FAKE_SK}"}, 400),
            ("PATCH", f"/workbench/skill-sources/{sid}", {"kind": "plugin_repo"}, 400),
            ("PATCH", "/workbench/skill-sources/src-ffffffffffffffff", {"enabled": True}, 404),
            ("PATCH", "/workbench/skill-sources/not-an-id", {"enabled": True}, 400),
            ("PUT", f"/workbench/skill-sources/{sid}", {}, 405),
            ("GET", f"/workbench/skill-sources/{sid}", None, 405),
            ("DELETE", "/workbench/skill-sources", None, 405),
            ("GET", "/workbench/skill-sources?x=1", None, 400),
            ("POST", f"/workbench/skill-sources/{sid}/sync", {}, 404)):
        assert call(method, path, sent)[0] == code, (method, path)
    assert call("POST", "/workbench/skill-sources", {"name": "x", "kind": "custom_skill", "skill_markdown": SKILL},
                headers={"X-Central-Hub-Actor": "bad actor!"})[0] == 400
    assert call("DELETE", f"/workbench/skill-sources/{sid}")[:2] == (200, {"deleted": True, "source_id": sid})
    listed = call("GET", "/workbench/skill-sources")[1]
    assert listed["count"] == 1 and listed["skill_sources"][0]["kind"] == "custom_skill"
    assert call("GET", "/workbench/skill-sources", headers={"Authorization": "Bearer wrong"})[0] == 401
    assert call("GET", "/workbench/changes?kind=skill_source")[1]["count"] == 4  # two created, updated, deleted
    log = capsys.readouterr().err
    assert "/workbench/skill-sources/*" in log and sid not in log and FAKE_SK not in log


def test_without_a_workbench_store_the_skill_sources_are_off(tmp_path):
    server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        status, body, _ = Client(server.server_address[1], TOKEN)("GET", "/workbench/skill-sources")
        assert status == 503 and body["error"]
    finally:
        server.shutdown()
        server.server_close()


# --- the schema ------------------------------------------------------------------------------------------------------------


def test_migrating_a_spec_0048_database_keeps_every_row_and_runs_twice(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg(dsn, (SERVICE / "tests" / "loop_schema_before_0049.sql").read_text(encoding="utf-8"))
        pg(dsn, "INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES"
                " ('grafana', 'Grafana', 'grafana', 'https://grafana.example.com')")
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('connector', 'grafana', 'created', 'api')")
        with pytest.raises(psycopg.errors.CheckViolation):  # before 0049: no openbao kind
            pg(dsn, "INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES"
                    " ('openbao', 'OpenBao', 'openbao', 'https://bao.example.com')")
        with pytest.raises(psycopg.errors.CheckViolation):  # nor a skill_source change
            pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('skill_source', 'x', 'created', 'api')")
        assert pg(dsn, "SELECT to_regclass('loop.skill_sources') IS NULL") == [(True,)]
        for _ in range(2):
            pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        assert pg(dsn, "SELECT id, kind FROM loop.workbench_connectors") == [("grafana", "grafana")]
        assert pg(dsn, "SELECT count(*) FROM loop.workbench_changes") == [(1,)]
        for cid in ("openbao", "kubernetes", "paperclip", "tailscale"):
            pg(dsn, "INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES (%s, %s, %s, %s)",
               cid, cid, cid, f"https://{cid}.example.com")
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('skill_source', 'src-00000000', 'created', 'api')")
        for bad in ("INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES ('t', 't', 'talos', 'https://t.example.com')",
                    "INSERT INTO loop.skill_sources (source_id, name, kind, repo_url, created_by) VALUES ('src-0000000a', 'n', 'git_marketplace', 'http://x.example.com', 'api')",
                    "INSERT INTO loop.skill_sources (source_id, name, kind, created_by) VALUES ('src-0000000b', 'n', 'plugin_repo', 'api')",
                    "INSERT INTO loop.skill_sources (source_id, name, kind, created_by) VALUES ('src-0000000c', 'n', 'custom_skill', 'api')",
                    "INSERT INTO loop.skill_sources (source_id, name, kind, skill_markdown, ref, created_by) VALUES ('src-0000000d', 'n', 'custom_skill', 'x', 'main', 'api')",
                    "INSERT INTO loop.skill_sources (source_id, name, kind, repo_url, created_by) VALUES ('nope', 'n', 'plugin_repo', 'https://x.example.com', 'api')",
                    "INSERT INTO loop.skill_sources (source_id, name, kind, repo_url, created_by) VALUES ('src-0000000e', 'n', 'skills_dir', 'https://x.example.com', 'api')"):
            with pytest.raises(psycopg.errors.CheckViolation):
                pg(dsn, bad)
        pg(dsn, "INSERT INTO loop.skill_sources (source_id, name, kind, skill_markdown, created_by) VALUES"
                " ('src-0000000f', 'mine', 'custom_skill', '# mine', 'api')")
        assert pg(dsn, "SELECT kind, enabled, description, repo_url FROM loop.skill_sources") == [
            ("custom_skill", True, "", None)]
        from loop_engine.pg_checkpoint import PgWorkbenchStore

        with PgWorkbenchStore(dsn) as store:
            assert SkillSources().listing(store)["skill_sources"][0]["name"] == "mine"
            assert [c["kind"] for c in store.list_connectors()][:1] == ["grafana"]
    finally:
        pg_server.drop_db(name)


def test_the_grants_give_facts_reader_select_only_on_skill_sources(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        with pg_server.admin() as con:
            for role in ("facts_reader", "facts_loader"):
                con.execute(f"DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN"
                            f" CREATE ROLE {role} NOLOGIN; END IF; END $$")
        pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        pg(dsn, "GRANT USAGE ON SCHEMA loop TO facts_reader, facts_loader")

        def rights(role):
            return pg(dsn, "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) FROM"
                           " information_schema.role_table_grants WHERE grantee = %s AND table_schema = 'loop'"
                           " AND table_name = 'skill_sources'", role)[0][0]

        assert rights("facts_reader") == "SELECT"
        assert rights("facts_loader") == "DELETE,INSERT,SELECT,UPDATE"
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_loader")
            con.execute("INSERT INTO loop.skill_sources (source_id, name, kind, repo_url, created_by) VALUES"
                        " ('src-0000aaaa', 'market', 'git_marketplace', 'https://github.com/example/m', 'api')")
            con.execute("UPDATE loop.skill_sources SET ref = 'main'")
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_reader")
            assert con.execute("SELECT name, ref FROM loop.skill_sources").fetchall() == [("market", "main")]
            for statement in ("UPDATE loop.skill_sources SET enabled = FALSE", "DELETE FROM loop.skill_sources"):
                with pytest.raises(psycopg.errors.InsufficientPrivilege):
                    con.execute(statement)
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_loader")
            con.execute("DELETE FROM loop.skill_sources")
    finally:
        pg_server.drop_db(name)


def test_sqlite_an_old_file_gains_the_connector_kinds_the_sources_and_the_skill_source_kind(tmp_path):
    path = str(tmp_path / "old.sqlite")
    with SqliteWorkbenchStore(path) as store:
        for cid in ("grafana", "proxmox"):
            store.create_connector({"id": cid, "name": cid, "kind": cid, "endpoint_url": f"https://{cid}.example.com"})
    con = sqlite3.connect(path)  # the file as spec 0048 left it
    connectors = con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_connectors'").fetchone()[0]
    changes = con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_changes'").fetchone()[0]
    con.executescript("PRAGMA legacy_alter_table = ON; DROP TABLE skill_sources;"
                      " ALTER TABLE workbench_connectors RENAME TO wcn_old;"
                      + connectors.replace(", 'openbao', 'kubernetes', 'paperclip',\n                                               'tailscale'", "")
                      + "; INSERT INTO workbench_connectors SELECT * FROM wcn_old; DROP TABLE wcn_old;"
                      " ALTER TABLE workbench_changes RENAME TO wc_old;"
                      + changes.replace(", 'skill_source'", "")
                      + "; INSERT INTO workbench_changes SELECT * FROM wc_old; DROP TABLE wc_old;")
    assert "'tailscale'" not in con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_connectors'").fetchone()[0]
    assert "'skill_source'" not in con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_changes'").fetchone()[0]
    con.close()
    with SqliteWorkbenchStore(path) as store:
        assert [c["id"] for c in store.list_connectors()] == ["grafana", "proxmox"]
        store.create_connector({"id": "openbao", "name": "OpenBao", "kind": "openbao",
                                "endpoint_url": "https://bao.example.com"})
        made = SkillSources().create(store, {"name": "mine", "kind": "custom_skill", "skill_markdown": SKILL})
        assert store.list_changes()["changes"][0]["entity_kind"] == "skill_source"
        assert SkillSources().get(store, made["source_id"])["skill_markdown"] == SKILL
    with SqliteWorkbenchStore(path) as store:  # opened again: nothing rebuilt twice, nothing lost
        assert [c["id"] for c in store.list_connectors()] == ["grafana", "openbao", "proxmox"]


def test_the_schema_file_and_hub_mcp_s_copy_are_the_same():
    engine = (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8")
    copy = (SERVICE.parent / "mcp" / "tests" / "loop_schema.sql").read_text(encoding="utf-8")
    assert copy.split("\n", 2)[2] == engine and "loop.skill_sources" in engine


# --- honest attribution ----------------------------------------------------------------------------------------------------


def test_the_operational_graphs_say_they_are_central_hub_s_own_loops_not_the_paper_s():
    for name in OPS_GRAPHS:
        description = json.loads((SERVICE / "graphs" / f"{name}.json").read_text(encoding="utf-8"))["description"]
        assert "Central Hub's own deterministic operational loops" in description, name
        assert "arXiv" not in description and "Layer 7" not in description, name
    assert len(list((SERVICE / "graphs").glob("*.json"))) == 19  # spec 0057 adds three delivery loops
