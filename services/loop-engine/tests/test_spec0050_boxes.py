"""Spec 0050, boxes: loop-engine's namespace from LOOP_ENGINE_NAMESPACE (never a fixed name), an argv keep-alive command so a
live box stays Running, and the box templates an admin builds on /agents, on SQLite and PostgreSQL 16 (conftest's
`pg_server`): their checks (a digest-pinned image, an argv never a shell, bounds, egress policies, public hosts, no key),
the manifests built from one, their routes through serve, a launch from a template, the change trail, the upgrade from
spec 0049's file and facts_reader reading the templates only.
"""

import copy
import ipaddress
import json
import sqlite3
import threading

import psycopg
import pytest
from test_workbench import Client

from conftest import SERVICE

from loop_engine import api
from loop_engine.box_live import BoxController
from loop_engine.box_runner import (DEFAULT_LOOP_NAMESPACE, NOT_PUBLIC, box_spec, check_command, loop_namespace,
                                    security_checklist)
from loop_engine.box_templates import BoxTemplates, check_host, check_template_id
from loop_engine.checkpoint import CheckpointStore
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchConflict, WorkbenchInvalid, WorkbenchNotFound

TOKEN = "spec50-" + "t" * 24 + "-not-a-real-token"
ACTOR = {"X-Central-Hub-Actor": "web:jon"}
IMAGE = "ghcr.io/example/agent-box@sha256:" + "a" * 64
AGENT = {"agent_id": "builder_core", "box_runtime": "k8s-job", "box_target": "c1", "box_gui_vnc": False,
         "skills": ["tdd"]}
FAKE_SK = "sk-" + "ant-" + "Zq9" * 12  # built by concatenation, so no literal key is in the repository
PEM = "-----" + "BEGIN " + "RSA PRIVATE" + " KEY-----"
TEMPLATE = {"name": "Builder box", "base_image": IMAGE, "command": ["sleep", "3600"], "cpu_millicores": 1000,
            "memory_mb": 1024, "ephemeral_mb": 2048, "timeout_seconds": 3600}


def pg(dsn: str, statement, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "wb50.sqlite")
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


def _template(**fields):
    t = {"template_id": "bt-" + "1" * 16, "description": "", "command": ["sleep", "1800"], "cpu_millicores": 500,
         "memory_mb": 512, "ephemeral_mb": 1024, "timeout_seconds": 1800, "egress_policy": "loop_engine_only",
         "allowed_hosts": [], "connector_ids": [], **TEMPLATE}
    t.update(fields)
    return t


# --- the two box_runner fixes ----------------------------------------------------------------------------------------


def test_loop_engine_s_namespace_comes_from_the_environment_never_a_fixed_name():
    assert loop_namespace({}) == DEFAULT_LOOP_NAMESPACE == "loop-engine"
    for value in ("Central_Hub", "a" * 64, "-x", "x-", "a.b", "ns with space"):
        assert loop_namespace({"LOOP_ENGINE_NAMESPACE": value}) == "loop-engine", value
    spec = box_spec(AGENT, environ={"LOOP_ENGINE_NAMESPACE": "agents-hub"})
    box = spec["manifests"]["job"]["spec"]["template"]["spec"]["containers"][0]
    env = {e["name"]: e["value"] for e in box["env"]}
    assert env["HUB_LOOP_ENGINE_URL"] == "http://loop-engine.agents-hub.svc.cluster.local:8090"
    rule = spec["manifests"]["network_policy"]["spec"]["egress"][1]
    assert rule["to"][0]["namespaceSelector"]["matchLabels"] == {"kubernetes.io/metadata.name": "agents-hub"}
    assert spec["loop_namespace"] == "agents-hub"
    assert "central-hub.svc" not in json.dumps(box_spec(AGENT, environ={}))


def test_a_box_runs_an_argv_keep_alive_so_it_stays_running_for_the_terminal():
    spec = box_spec(AGENT, environ={"LOOP_ENGINE_BOX_IMAGE": IMAGE})
    box = spec["manifests"]["job"]["spec"]["template"]["spec"]["containers"][0]
    # Spec 0058: an agent-box image runs its own entrypoint under tini; a stock image keeps the legacy sleep 1800.
    assert box["command"] == ["/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint"] and "args" not in box and spec["command"] == ["/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint"]
    stock = box_spec(AGENT, environ={"LOOP_ENGINE_BOX_IMAGE": "docker.io/library/python@sha256:" + "b" * 64})
    assert stock["command"] == ["sleep", "1800"] and stock["image_kind"] == "stock" and spec["image_kind"] == "agent-box"
    assert {c["id"]: c["ok"] for c in spec["checklist"]}["argv_command"] is True
    assert (spec["checks_passed"], spec["checks_total"]) == (15, 15)
    for bad in (["sh", "-c", "sleep 1800"], ["/bin/bash", "-lc", "x"], ["sleep", "1800; rm -rf /"]):
        job, policy = copy.deepcopy(spec["manifests"]["job"]), spec["manifests"]["network_policy"]
        job["spec"]["template"]["spec"]["containers"][0]["command"] = bad
        assert [c["id"] for c in security_checklist(job, policy) if not c["ok"]] == ["argv_command"]


@pytest.mark.parametrize("command", [
    "sleep 1800", [], ["sh", "-c", "sleep 1800"], ["/bin/sh", "x"], ["bash"], ["env", "sh"], ["busybox", "sh"],
    ["python3", "-c", "print(1)"], ["node", "-e", "1"], ["sleep", "1800 && curl x"], ["sleep", "$(id)"],
    ["sleep", "`id`"], ["echo", "a|b"], ["echo", "a>b"], ["echo", "a\nb"], ["echo", "a\\b"], ["echo", ""],
    ["echo", FAKE_SK], ["echo", PEM], ["x"] * 17, ["a" * 257], [1800],
])
def test_a_command_is_an_argv_never_a_shell_a_metacharacter_or_a_key(command):
    with pytest.raises(WorkbenchInvalid) as err:
        check_command(command)
    assert FAKE_SK not in str(err.value)


def test_a_good_argv_is_kept_as_it_is():
    for good in (["sleep", "1800"], ["/usr/bin/tail", "-f", "/dev/null"], ["python3", "/workspace/serve.py"],
                 ["sleep", "infinity"]):
        assert check_command(good) == good


# --- a template's manifests -------------------------------------------------------------------------------------------


def test_a_template_sets_the_image_command_bounds_and_deadline_and_every_check_passes():
    spec = box_spec(AGENT, environ={}, template=_template())
    job = spec["manifests"]["job"]
    box = job["spec"]["template"]["spec"]["containers"][0]
    assert box["image"] == IMAGE and box["command"] == ["sleep", "3600"]
    assert box["resources"] == {"requests": {"cpu": "1000m", "memory": "1024Mi", "ephemeral-storage": "2048Mi"},
                                "limits": {"cpu": "1000m", "memory": "1024Mi", "ephemeral-storage": "2048Mi"}}
    assert job["spec"]["activeDeadlineSeconds"] == 3600
    assert job["spec"]["template"]["spec"]["volumes"][0] == {"name": "workspace", "emptyDir": {"sizeLimit": "2048Mi"}}
    assert {e["name"]: e["value"] for e in box["env"]}["HUB_BOX_TEMPLATE_ID"] == "bt-" + "1" * 16
    assert spec["checks_passed"] == spec["checks_total"] == 15 and spec["template_id"] == "bt-" + "1" * 16
    assert "backoff 0 · 60 min deadline" in {c["id"]: c["label"] for c in spec["checklist"]}["bounded_run"]
    assert "from box template Builder box" in spec["manifest_yaml"]


def test_each_egress_policy_is_its_own_network_policy():
    deny = box_spec(AGENT, environ={}, template=_template(egress_policy="deny_all"))
    assert deny["manifests"]["network_policy"]["spec"]["egress"] == []
    assert deny["manifests"]["network_policy"]["spec"]["policyTypes"] == ["Ingress", "Egress"]
    only = box_spec(AGENT, environ={}, template=_template())
    assert [[p["port"] for p in r["ports"]] for r in only["manifests"]["network_policy"]["spec"]["egress"]] == [[53, 53], [8090]]
    allow = box_spec(AGENT, environ={}, template=_template(egress_policy="https_allowlist",
                                                            allowed_hosts=["api.github.com", "pypi.org"]),
                     allow_unbrokered_443=True)
    rules = allow["manifests"]["network_policy"]["spec"]["egress"]
    assert [[p["port"] for p in r["ports"]] for r in rules] == [[53, 53], [8090], [443]]
    block = rules[2]["to"][0]["ipBlock"]
    assert ipaddress.ip_network(block["cidr"]).prefixlen == 0
    excepted = [ipaddress.ip_network(c) for c in block["except"]]
    for probe in ("192.168.1.1", "172.16.0.1", "169.254.169.254", "127.0.0.1"):
        assert any(ipaddress.ip_address(probe) in n for n in excepted), probe
    assert any(n.is_private for n in excepted) and len(excepted) == len(NOT_PUBLIC)
    job = allow["manifests"]["job"]
    assert job["spec"]["template"]["metadata"]["annotations"]["hub-box/allowed-hosts"] == "api.github.com,pypi.org"
    for spec in (deny, only, allow):
        assert spec["checks_passed"] == spec["checks_total"], spec["egress_policy"]
    # The 443 rule must except every non-public range: dropping one fails the default-deny check.
    policy = copy.deepcopy(allow["manifests"]["network_policy"])
    policy["spec"]["egress"][2]["to"][0]["ipBlock"]["except"].pop()
    failed = [c["id"] for c in security_checklist(job, policy, egress_policy="https_allowlist", deadline=3600) if not c["ok"]]
    assert failed == ["default_deny_netpol"]
    # A loop_engine_only box that gains a 443 rule fails it too.
    failed = [c["id"] for c in security_checklist(job, allow["manifests"]["network_policy"], deadline=3600) if not c["ok"]]
    assert failed == ["default_deny_netpol"]


@pytest.mark.parametrize("host", ["192.0.2.4", "[::1]", "localhost", "intranet", "box.local", "hub.internal", "x.lan",
                                  "node.tailnet.ts" + ".net", "loop-engine.loop-engine.svc", "a.svc.cluster.local",
                                  "bad host.com", FAKE_SK + ".com", ""])
def test_an_allowed_host_is_a_public_dns_name(host):
    with pytest.raises(WorkbenchInvalid):
        check_host(host)


def test_a_template_id_is_bt_and_sixteen_hex():
    assert check_template_id("bt-0123456789abcdef") == "bt-0123456789abcdef"
    for bad in ("bt-0123", "BT-0123456789abcdef", "bt-0123456789ABCDEF", "src-0123456789abcdef", None, 1):
        with pytest.raises(WorkbenchInvalid):
            check_template_id(bad)


# --- the store --------------------------------------------------------------------------------------------------------


def test_a_template_is_made_changed_and_deleted_with_a_change_row(factory):
    templates = BoxTemplates()
    with factory() as store:
        made = templates.create(store, {"name": "Default", "base_image": IMAGE}, actor="web:jon")
        assert made["template_id"].startswith("bt-") and made["command"] == ["/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint"]  # spec 0058
        assert (made["cpu_millicores"], made["memory_mb"], made["ephemeral_mb"], made["timeout_seconds"]) == (500, 512, 1024, 1800)
        assert (made["egress_policy"], made["allowed_hosts"], made["connector_ids"]) == ("loop_engine_only", [], [])
        assert made["created_by"] == "web:jon" and made["description"] == ""
        with pytest.raises(WorkbenchConflict):
            templates.create(store, {"name": "Default", "base_image": IMAGE})
        second = templates.create(store, {**TEMPLATE, "egress_policy": "https_allowlist",
                                          "allowed_hosts": ["API.GitHub.com"], "connector_ids": ["github"]})
        assert second["allowed_hosts"] == ["api.github.com"] and second["connector_ids"] == ["github"]
        changed = templates.update(store, made["template_id"], {"memory_mb": 2048, "description": "Bigger"})
        assert changed["memory_mb"] == 2048 and changed["name"] == "Default"
        with pytest.raises(WorkbenchConflict):
            templates.update(store, made["template_id"], {"name": "Builder box"})
        with pytest.raises(WorkbenchInvalid):  # an allowlist only under https_allowlist
            templates.update(store, made["template_id"], {"allowed_hosts": ["pypi.org"]})
        assert [t["name"] for t in templates.listing(store)["box_templates"]] == ["Builder box", "Default"]
        assert templates.delete(store, made["template_id"]) == {"deleted": True, "template_id": made["template_id"]}
        with pytest.raises(WorkbenchNotFound):
            templates.get(store, made["template_id"])
        trail = store.list_changes(entity_kind="box_template")["changes"]
        assert [c["op"] for c in trail] == ["deleted", "updated", "created", "created"]
        assert trail[1]["changed_fields"] == ["description", "memory_mb"]


@pytest.mark.parametrize("body", [
    {"base_image": IMAGE},  # no name
    {"name": "x"},  # no image
    {"name": "x", "base_image": "ghcr.io/example/agent-box:latest"},
    {"name": "x", "base_image": IMAGE, "command": "sleep 1800"},
    {"name": "x", "base_image": IMAGE, "command": ["sh", "-c", "sleep 1800"]},
    {"name": "x", "base_image": IMAGE, "cpu_millicores": 99},
    {"name": "x", "base_image": IMAGE, "cpu_millicores": 4001},
    {"name": "x", "base_image": IMAGE, "memory_mb": 8193},
    {"name": "x", "base_image": IMAGE, "ephemeral_mb": 127},
    {"name": "x", "base_image": IMAGE, "timeout_seconds": 7201},
    {"name": "x", "base_image": IMAGE, "timeout_seconds": "1800"},
    {"name": "x", "base_image": IMAGE, "egress_policy": "allow_all"},
    {"name": "x", "base_image": IMAGE, "egress_policy": "https_allowlist"},  # no hosts
    {"name": "x", "base_image": IMAGE, "egress_policy": "https_allowlist", "allowed_hosts": ["a.com"] * 2},
    {"name": "x", "base_image": IMAGE, "connector_ids": ["Not A Slug!"]},
    {"name": FAKE_SK, "base_image": IMAGE},
    {"name": "x", "base_image": IMAGE, "description": f"token {FAKE_SK}"},
    {"name": "x", "base_image": IMAGE, "description": PEM},
    {"name": "x", "base_image": IMAGE, "template_id": "bt-0000000000000000"},
])
def test_a_template_of_the_wrong_shape_is_refused_and_nothing_is_written(tmp_path, body):
    with SqliteWorkbenchStore(str(tmp_path / "w.sqlite")) as store:
        with pytest.raises(WorkbenchInvalid) as err:
            BoxTemplates().create(store, body)
        assert FAKE_SK not in str(err.value)
        assert BoxTemplates().listing(store)["count"] == 0 and store.list_changes()["count"] == 0


def test_a_launch_names_a_template_and_the_box_is_built_from_it(factory):
    with factory() as store:
        store.upsert_agent({"agent_id": "builder", "display_name": "Builder", "role": "Builds specs"}, mode="create")
        t = BoxTemplates().create(store, TEMPLATE)
        detail = BoxController().launch(store, {"agent_id": "builder", "template_id": t["template_id"], "dry_run": True})
        box = detail["box"]
        assert box["status"] == "succeeded" and box["dry_run"] is True
        assert box["command_summary"] == f"{IMAGE} (sleep 3600)"[:200]
        assert any("15/15 security checks pass" in e["line"] for e in detail["events"])
        plain = BoxController().launch(store, {"agent_id": "builder", "dry_run": True})["box"]
        assert plain["command_summary"].endswith("(/usr/bin/tini -- /usr/local/bin/agent-box-entrypoint)")  # spec 0058
        with pytest.raises(WorkbenchNotFound):
            BoxController().launch(store, {"agent_id": "builder", "template_id": "bt-" + "f" * 16, "dry_run": True})
        from loop_engine.box_live import BoxRefused

        with pytest.raises(BoxRefused):
            BoxController().launch(store, {"agent_id": "builder", "template_id": "nope", "dry_run": True})
        created = [c for c in store.list_changes(entity_kind="box")["changes"] if c["op"] == "created"]
        assert any(f"template {t['template_id']}" in c["summary"] for c in created)


class _FakeK8s:
    """Records what a live launch posts; the pod is Running."""

    def __init__(self):
        self.posted = []

    def known_secrets(self):
        return ()

    def json(self, method, path, body=None):
        if method == "POST":
            self.posted.append((path, body))
            return 201, body
        return 200, {"items": []}

    def call(self, *args, **kwargs):
        return 200, b""


def test_a_live_launch_posts_a_job_that_keeps_running(tmp_path):
    client = _FakeK8s()
    with SqliteWorkbenchStore(str(tmp_path / "w.sqlite")) as store:
        store.upsert_agent({"agent_id": "builder", "display_name": "Builder", "role": "Builds specs"}, mode="create")
        t = BoxTemplates().create(store, {**TEMPLATE, "egress_policy": "deny_all"})
        BoxController(live=True, client=client).launch(store, {"agent_id": "builder", "template_id": t["template_id"]})
    (policy_path, policy), (job_path, job) = client.posted
    assert policy_path.endswith("/networkpolicies") and job_path.endswith("/jobs")
    assert job["spec"]["template"]["spec"]["containers"][0]["command"] == ["sleep", "3600"]
    assert policy["spec"]["egress"] == []


def test_the_box_template_routes_through_serve(factory, serve, capsys, monkeypatch):
    monkeypatch.setenv("HUB_BOX_EGRESS_PROXY_URL", "http://loop-engine.loop-engine.svc.cluster.local:8091")
    call = serve(factory, quiet=False)
    assert call("GET", "/workbench/box-templates")[:2] == (200, {"box_templates": [], "count": 0})
    status, made, headers = call("POST", "/workbench/box-templates", TEMPLATE, headers=ACTOR)
    tid = made["box_template"]["template_id"]
    assert status == 201 and headers["Location"] == f"/workbench/box-templates/{tid}"
    assert set(made["box_template"]) == {"template_id", "name", "description", "base_image", "command", "cpu_millicores",
                                         "memory_mb", "ephemeral_mb", "timeout_seconds", "egress_policy",
                                         "allowed_hosts", "connector_ids", "created_by", "created_at", "updated_at"}
    assert made["box_template"]["created_by"] == "web:jon"
    status, body, _ = call("PATCH", f"/workbench/box-templates/{tid}", {"timeout_seconds": 600})
    assert status == 200 and body["box_template"]["timeout_seconds"] == 600
    status, preview, _ = call("POST", "/workbench/box-templates/preview",
                              {**TEMPLATE, "name": "Unsaved", "egress_policy": "https_allowlist",
                               "allowed_hosts": ["pypi.org"]})
    assert status == 200 and preview["checks_passed"] == preview["checks_total"] == 16
    assert '"sleep"' in preview["manifest_yaml"] and "kind: \"NetworkPolicy\"" in preview["manifest_yaml"]
    assert call("GET", "/workbench/box-templates")[1]["count"] == 1  # a preview keeps nothing
    for method, path, sent, code in (
            ("POST", "/workbench/box-templates", {**TEMPLATE, "name": "Other", "command": ["sh", "-c", "x"]}, 400),
            ("POST", "/workbench/box-templates", TEMPLATE, 409),
            ("POST", "/workbench/box-templates/preview", {**TEMPLATE, "agent_id": "nobody"}, 404),
            ("GET", "/workbench/box-templates/preview", None, 405),
            ("PATCH", "/workbench/box-templates/bt-ffffffffffffffff", {"memory_mb": 256}, 404),
            ("PATCH", "/workbench/box-templates/not-an-id", {"memory_mb": 256}, 400),
            ("PUT", f"/workbench/box-templates/{tid}", {}, 405),
            ("GET", f"/workbench/box-templates/{tid}", None, 405),
            ("DELETE", "/workbench/box-templates", None, 405),
            ("GET", "/workbench/box-templates?x=1", None, 400),
            ("POST", f"/workbench/box-templates/{tid}/launch", {}, 404)):
        assert call(method, path, sent)[0] == code, (method, path)
    assert call("GET", "/workbench/box-templates", headers={"Authorization": "Bearer wrong"})[0] == 401
    assert call("DELETE", f"/workbench/box-templates/{tid}")[:2] == (200, {"deleted": True, "template_id": tid})
    assert call("GET", "/workbench/changes?kind=box_template")[1]["count"] == 3
    log = capsys.readouterr().err
    assert "/workbench/box-templates/*" in log and "/workbench/box-templates/preview" in log and tid not in log


# --- the schema -------------------------------------------------------------------------------------------------------


def test_migrating_a_spec_0049_database_keeps_every_row_and_runs_twice(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg(dsn, (SERVICE / "tests" / "loop_schema_before_0050.sql").read_text(encoding="utf-8"))
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('skill_source', 'src-00000000', 'created', 'api')")
        with pytest.raises(psycopg.errors.CheckViolation):  # before 0050: no box_template change
            pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('box_template', 'x', 'created', 'api')")
        assert pg(dsn, "SELECT to_regclass('loop.box_templates') IS NULL") == [(True,)]
        for _ in range(2):
            pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        assert pg(dsn, "SELECT count(*) FROM loop.workbench_changes") == [(1,)]
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('box_template', 'bt-0000000000000000', 'created', 'api')")
        cols = "(template_id, name, base_image, created_by"
        for bad in (f"INSERT INTO loop.box_templates {cols}) VALUES ('nope', 'n', '{IMAGE}', 'api')",
                    f"INSERT INTO loop.box_templates {cols}) VALUES ('bt-000000000000000a', 'n', 'ghcr.io/x:latest', 'api')",
                    f"INSERT INTO loop.box_templates {cols}, cpu_millicores) VALUES ('bt-000000000000000b', 'n', '{IMAGE}', 'api', 50)",
                    f"INSERT INTO loop.box_templates {cols}, memory_mb) VALUES ('bt-000000000000000c', 'n', '{IMAGE}', 'api', 9000)",
                    f"INSERT INTO loop.box_templates {cols}, ephemeral_mb) VALUES ('bt-000000000000000d', 'n', '{IMAGE}', 'api', 99999)",
                    f"INSERT INTO loop.box_templates {cols}, timeout_seconds) VALUES ('bt-000000000000000e', 'n', '{IMAGE}', 'api', 10)",
                    f"INSERT INTO loop.box_templates {cols}, egress_policy) VALUES ('bt-000000000000000f', 'n', '{IMAGE}', 'api', 'allow_all')",
                    f"INSERT INTO loop.box_templates {cols}, egress_policy) VALUES ('bt-0000000000000010', 'n', '{IMAGE}', 'api', 'https_allowlist')",
                    f"INSERT INTO loop.box_templates {cols}, command_json) VALUES ('bt-0000000000000011', 'n', '{IMAGE}', 'api', 'sleep 1800')"):
            with pytest.raises(psycopg.errors.CheckViolation):
                pg(dsn, bad)
        pg(dsn, f"INSERT INTO loop.box_templates {cols}) VALUES ('bt-00000000000000ff', 'mine', '{IMAGE}', 'api')")
        assert pg(dsn, "SELECT command_json, cpu_millicores, memory_mb, ephemeral_mb, timeout_seconds, egress_policy,"
                       " allowed_hosts_json, connector_ids_json FROM loop.box_templates") == [
            ('["sleep","1800"]', 500, 512, 1024, 1800, "loop_engine_only", "[]", "[]")]
        with pytest.raises(psycopg.errors.UniqueViolation):
            pg(dsn, f"INSERT INTO loop.box_templates {cols}) VALUES ('bt-00000000000000fe', 'mine', '{IMAGE}', 'api')")
        from loop_engine.pg_checkpoint import PgWorkbenchStore

        with PgWorkbenchStore(dsn) as store:
            assert BoxTemplates().listing(store)["box_templates"][0]["command"] == ["sleep", "1800"]
    finally:
        pg_server.drop_db(name)


def test_the_grants_give_facts_reader_select_only_on_box_templates(pg_server):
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
                           " AND table_name = 'box_templates'", role)[0][0]

        assert rights("facts_reader") == "SELECT"
        assert rights("facts_loader") == "DELETE,INSERT,SELECT,UPDATE"
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_loader")
            con.execute("INSERT INTO loop.box_templates (template_id, name, base_image, created_by) VALUES"
                        f" ('bt-000000000000aaaa', 'builder', '{IMAGE}', 'api')")
            con.execute("UPDATE loop.box_templates SET memory_mb = 1024")
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_reader")
            assert con.execute("SELECT name, memory_mb FROM loop.box_templates").fetchall() == [("builder", 1024)]
            for statement in ("UPDATE loop.box_templates SET memory_mb = 256", "DELETE FROM loop.box_templates",
                              "INSERT INTO loop.box_templates (template_id, name, base_image, created_by) VALUES"
                              f" ('bt-000000000000bbbb', 'x', '{IMAGE}', 'api')"):
                with pytest.raises(psycopg.errors.InsufficientPrivilege):
                    con.execute(statement)
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_loader")
            con.execute("DELETE FROM loop.box_templates")
    finally:
        pg_server.drop_db(name)


def test_sqlite_an_old_file_gains_the_templates_and_the_box_template_kind(tmp_path):
    path = str(tmp_path / "old.sqlite")
    with SqliteWorkbenchStore(path) as store:
        store.upsert_agent({"agent_id": "builder", "display_name": "Builder", "role": "Builds specs"}, mode="create")
    con = sqlite3.connect(path)  # the file as spec 0049 left it
    changes = con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_changes'").fetchone()[0]
    con.executescript("PRAGMA legacy_alter_table = ON; DROP TABLE box_templates;"
                      " ALTER TABLE workbench_changes RENAME TO wc_old;"
                      + changes.replace(", 'box_template'", "")
                      + "; INSERT INTO workbench_changes SELECT * FROM wc_old; DROP TABLE wc_old;")
    assert "'box_template'" not in con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_changes'").fetchone()[0]
    count = con.execute("SELECT count(*) FROM workbench_changes").fetchone()[0]
    con.close()
    with SqliteWorkbenchStore(path) as store:
        made = BoxTemplates().create(store, TEMPLATE)
        assert store.list_changes()["changes"][0]["entity_kind"] == "box_template"
        assert store.list_changes()["count"] == count + 1
        assert BoxTemplates().get(store, made["template_id"])["command"] == ["sleep", "3600"]


def test_the_schema_file_and_hub_mcp_s_copy_are_the_same():
    engine = (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8")
    copy_ = (SERVICE.parent / "mcp" / "tests" / "loop_schema.sql").read_text(encoding="utf-8")
    assert copy_.split("\n", 2)[2] == engine and "loop.box_templates" in engine
