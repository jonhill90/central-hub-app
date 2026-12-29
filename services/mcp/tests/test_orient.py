"""hub_orient: the compact boot answer (spec 0017)."""

import asyncio
import json

import psycopg
import pytest

from hub_mcp import c1, graph, graph_pg, orient, remote
from test_graph_pg import DRIVER_TEXT, FAKE_DSN, LEAKS
from test_graph_read import T0, T1, _build, _fact

SHA = "0123456789abcdef0123456789abcdef01234567"
SHA2 = "fedcba9876543210fedcba9876543210fedcba98"
ENV = ("HUB_MCP_NOTEBOOK_DIR", graph.GRAPH_DB_ENV, graph.GRAPH_DSN_ENV, "HUB_MCP_C1_MODE", "HUB_MCP_JUMPBOX_HOST",
       "HUB_MCP_SSH_KEY", "HUB_MCP_KNOWN_HOSTS", "PGPASSFILE", "PGPASSWORD")


@pytest.fixture
def env(monkeypatch):
    for name in ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HUB_MCP_C1_MODE", "disabled")
    return monkeypatch


def _checkout(root, head="ref: refs/heads/main\n", loose=SHA, packed=None):
    git = root / ".git"
    (git / "refs/heads").mkdir(parents=True)
    (git / "HEAD").write_text(head)
    if loose:
        (git / "refs/heads/main").write_text(loose + "\n")
    if packed:
        (git / "packed-refs").write_text("# pack-refs with: peeled fully-peeled sorted\n" + packed)
    return root


@pytest.fixture
def nb(tmp_path, env):
    root = _checkout(tmp_path / "nb")
    env.setenv("HUB_MCP_NOTEBOOK_DIR", str(root))
    return root


@pytest.fixture
def db(tmp_path, env):
    path = tmp_path / "graph.sqlite"
    con = _build(path)
    for eid, kind in (("task:a", "task"), ("task:b", "task"), ("svc:web", "service")):
        con.execute("INSERT INTO entities VALUES (?, ?, ?, ?)", (eid, kind, eid, T0))
    con.execute("INSERT INTO evidence VALUES ('ev1', 'receipt', 'r.json', NULL, ?, NULL)", (T0,))
    _fact(con, "f1", "task:a", "status", "failed", "measured_live", valid_to=T1, superseded_at=T1, superseded_by="f2")
    _fact(con, "f2", "task:a", "status", "done", "measured_live", valid_from=T1, recorded_at=T1)
    _fact(con, "f3", "svc:web", "health", "x" * 500, "sourced")
    _fact(con, "orphan", "task:b", "owner", "nobody", "measured_live", "ev-missing")
    con.commit()
    con.close()
    env.setenv(graph.GRAPH_DB_ENV, str(path))
    return path


APPS = {"items": [
    {"kind": "Application", "metadata": {"name": "web", "namespace": "argocd"},
     "spec": {"source": {"repoURL": "SENSITIVE-REPO"}},
     "status": {"sync": {"status": "Synced", "revision": SHA}, "health": {"status": "Healthy"}}},
    {"kind": "Application", "metadata": {"name": "api", "namespace": "argocd"},
     "status": {"sync": {"status": "OutOfSync", "revision": "not a sha"}, "health": {"status": "Degraded"}}},
]}


@pytest.fixture
def incluster(env):
    calls = []

    def fake(path):
        calls.append(path)
        return {"exit_code": 0, "data": APPS}

    env.setenv("HUB_MCP_C1_MODE", "incluster")
    env.setattr(c1, "_api_get", fake)
    return calls


def _check(payload):
    """Every answer, whatever failed: the fixed shape, valid JSON, within the budget."""
    assert payload["schema_version"] == "hub-orient/v1" and payload["mode"] == "read-only"
    assert {"notebook", "graph", "c1", "working_contract", "tools"} <= set(payload)
    assert json.loads(json.dumps(payload)) == payload
    assert orient.size(payload) <= orient.rendered_size(payload) <= orient.BUDGET_BYTES
    for key in ("notebook", "graph", "c1"):
        section = payload[key].get("stats", payload[key]) if key == "graph" else payload[key]
        assert section.get("reason") in orient.REASONS | {None}
    return payload


def _refuse_processes(monkeypatch):
    import subprocess

    def refuse(*a, **k):
        raise AssertionError("a process was started")
    monkeypatch.setattr(subprocess, "run", refuse)
    monkeypatch.setattr(subprocess, "Popen", refuse)


def _mcp_text():
    """The text content an MCP client is sent for hub_orient."""
    from hub_mcp import server

    res = asyncio.run(server.mcp.call_tool("hub_orient", {}))
    return "".join(c.text for c in res.content if c.type == "text")


# ---------- happy path ----------

def test_happy_path_sqlite_notebook_and_incluster_c1(nb, db, incluster):
    p = _check(orient.orient())
    assert p["notebook"] == {
        "configured": True, "available": True, "head_sha": SHA[:12],
        "authoritative_roots": ["01-notes/01a-atomic/", "01-notes/01r-research/", "01-notes/01h-handbook/",
                                "02-projects/", "03-areas/", "04-resources/04r-repos/"],
        "frozen_roots": ["01-notes/01t-tasks/", "01-notes/01w-worklogs/", "01-notes/01i-incidents/"],
        "searchable_roots": ["01-notes/01a-atomic/", "01-notes/01h-handbook/", "01-notes/01r-research/",
                             "02-projects/", "03-areas/", "04-resources/04r-repos/"],
    }
    assert p["graph"]["configured"] is True and p["graph"]["store"] == "sqlite"
    assert p["graph"]["stats"] == {
        "available": True, "entities": 3, "evidence": 1, "facts": 4, "active_facts": 3,
        "by_kind": {"task": 2, "service": 1},
        "by_trust_grade": {"measured_live": 3, "sourced": 1, "inferred": 0, "not_tested": 0},
    }
    # Newest first; the superseded f1 and the evidence-less orphan are never shown.
    assert p["graph"]["recent_facts"] == [
        {"subject_id": "task:a", "predicate": "status", "object_value": "done", "trust_grade": "measured_live",
         "valid_from": T1},
        {"subject_id": "svc:web", "predicate": "health", "object_value": "x" * 119 + "…",
         "trust_grade": "sourced", "valid_from": T0},
    ]
    assert p["c1"] == {"configured": True, "mode": "incluster", "available": True, "total": 2, "synced": 1,
                       "healthy": 1, "attention_total": 1,
                       "attention": [{"name": "api", "sync": "OutOfSync", "health": "Degraded", "revision": None}],
                       "core": [], "apps": ["api", "web"]}
    assert incluster == ["/apis/argoproj.io/v1alpha1/applications"]
    assert "SENSITIVE" not in json.dumps(p)
    assert p["working_contract"] == [
        "FOSS only (STD-0006)", "Tag claims [measured live]/[sourced]/[not tested]",
        "Never read or print secrets", "WIP = 1", "c1 prod is sandbox: false",
        "DNS: Split->Unbound; DNS-01 *.<zone>; plain naming",
    ]
    contract_json = json.dumps(p["working_contract"])
    assert ("ts" + ".net") not in contract_json and not any(
        f"{p}." in contract_json for p in ("100", "10")
    )
    assert set(p["tools"]) == {"hub_orient", "notebook_search", "notebook_read", "graph_stats", "graph_query",
                               "c1_read", "github_read", "loop_runs", "loop_run_detail", "work_list", "work_get"}
    assert "trimmed" not in p


def test_answer_is_deterministic(nb, db, incluster):
    assert json.dumps(orient.orient()) == json.dumps(orient.orient())


@pytest.mark.parametrize("configured", [True, False])
def test_jumpbox_mode_is_skipped_and_starts_no_process(env, configured):
    if configured:
        for name in ("HUB_MCP_JUMPBOX_HOST", "HUB_MCP_SSH_KEY", "HUB_MCP_KNOWN_HOSTS"):
            env.setenv(name, "jump.internal.example" if name.endswith("HOST") else "/keys/x")
    env.setenv("HUB_MCP_C1_MODE", "jumpbox")
    _refuse_processes(env)

    def refuse(*a, **k):
        raise AssertionError("the jumpbox was read")
    env.setattr(remote, "_run", refuse)
    env.setattr(remote, "c1_read", refuse)
    env.setattr(c1, "c1_read", refuse)
    p = _check(orient.orient())
    assert p["c1"] == {"configured": configured, "mode": "jumpbox", "available": False,
                       "reason": "jumpbox_mode_skipped"}
    assert "internal" not in json.dumps(p) and "/keys" not in json.dumps(p)


# ---------- the notebook's HEAD, read from git's files ----------

@pytest.mark.parametrize("head,loose,packed,want", [
    ("ref: refs/heads/main\n", SHA, None, SHA[:12]),
    ("ref: refs/heads/main\n", None, f"{SHA2} refs/heads/main\n^{SHA}\n", SHA2[:12]),  # packed only
    ("ref: refs/heads/main\n", SHA, f"{SHA2} refs/heads/main\n", SHA[:12]),  # a loose ref wins over a packed one
    (SHA + "\n", None, None, SHA[:12]),  # detached
    ("ref: refs/heads/other\n", SHA, None, None),  # unborn branch
    ("ref: refs/../../../etc/passwd\n", SHA, None, None),
    ("ref: /etc/passwd\n", SHA, None, None),
    ("garbage\n", SHA, None, None),
    ("ref: refs/heads/main\n", "not-a-sha secret", None, None),
])
def test_head_sha(tmp_path, head, loose, packed, want):
    assert orient.head_sha(_checkout(tmp_path / "c", head, loose, packed)) == want


def test_head_sha_of_a_worktree_follows_gitdir_and_commondir(tmp_path):
    main = _checkout(tmp_path / "main", loose=None, packed=f"{SHA2} refs/heads/feature\n")
    wt_git = main / ".git/worktrees/wt"
    wt_git.mkdir(parents=True)
    (wt_git / "HEAD").write_text("ref: refs/heads/feature\n")
    (wt_git / "commondir").write_text("../..\n")
    wt = tmp_path / "wt"
    wt.mkdir()
    (wt / ".git").write_text(f"gitdir: {wt_git}\n")
    assert orient.head_sha(wt) == SHA2[:12]


def test_head_sha_without_git_or_with_an_oversized_head(tmp_path):
    (tmp_path / "plain").mkdir()
    assert orient.head_sha(tmp_path / "plain") is None
    big = _checkout(tmp_path / "big", head="ref: refs/heads/main" + " " * 10000)
    assert orient.head_sha(big) is None


def test_head_sha_starts_no_process(nb, monkeypatch):
    _refuse_processes(monkeypatch)
    assert orient.orient()["notebook"]["head_sha"] == SHA[:12]


# ---------- one part failing never fails the call ----------

def test_nothing_configured(env):
    p = _check(orient.orient())
    assert p["notebook"]["configured"] is False and p["notebook"]["head_sha"] is None
    assert p["notebook"]["reason"] == "not_configured"
    assert p["graph"] == {"configured": False, "store": "none", "recent_facts": [],
                          "stats": {"available": False, "reason": "not_configured"}}
    assert p["c1"] == {"configured": False, "mode": "disabled", "available": False, "reason": "not_configured"}


def test_missing_notebook_dir_names_no_path(tmp_path, env):
    env.setenv("HUB_MCP_NOTEBOOK_DIR", str(tmp_path / "private-place"))
    p = _check(orient.orient())
    assert (p["notebook"]["configured"], p["notebook"]["available"]) == (True, False)
    assert p["notebook"]["reason"] == "notebook_unavailable"
    assert "private-place" not in json.dumps(p)


def test_graph_path_that_is_a_directory_names_no_path(tmp_path, env):
    (tmp_path / "private-dir").mkdir()
    env.setenv(graph.GRAPH_DB_ENV, str(tmp_path / "private-dir"))
    p = _check(orient.orient())
    assert p["graph"]["stats"] == {"available": False, "reason": "graph_unavailable"}
    assert "private-dir" not in json.dumps(p)


def test_both_graph_variables_set(tmp_path, env, db):
    env.setenv(graph.GRAPH_DSN_ENV, FAKE_DSN)
    p = _check(orient.orient())
    assert p["graph"]["store"] == "both" and p["graph"]["stats"]["available"] is False
    assert p["graph"]["stats"]["reason"] == "graph_misconfigured"
    assert not [s for s in LEAKS if s in json.dumps(p)]


@pytest.mark.parametrize("where", ["connect", "query"])
def test_broken_postgres_leaks_no_dsn_host_user_or_password(env, where):
    env.setenv(graph.GRAPH_DSN_ENV, FAKE_DSN)
    env.setenv("PGPASSFILE", "/run/secrets/pgpass")

    class Broken:
        read_only = True

        def execute(self, *a):
            raise psycopg.OperationalError(DRIVER_TEXT)

        def rollback(self):
            pass

        def close(self):
            pass

    def connect(*a, **k):
        if where == "connect":
            raise psycopg.OperationalError(DRIVER_TEXT)
        return Broken()

    env.setattr(graph_pg.psycopg, "connect", connect)
    p = _check(orient.orient())
    assert p["graph"]["store"] == "postgres" and p["graph"]["stats"]["available"] is False
    assert p["graph"]["stats"] == {"available": False, "reason": "graph_unavailable"}
    text = json.dumps(p)
    assert not [s for s in LEAKS if s in text]


SECRET_TEXT = "password=hunter2 driver-says: near secret_table_xyz at /srv/private/graph.sqlite"


@pytest.mark.parametrize("exc", [RuntimeError, ValueError, OSError])
def test_unexpected_graph_error_text_never_appears(env, db, exc):
    def boom(recent):
        raise exc(f"{SECRET_TEXT} {FAKE_DSN}")
    env.setattr(graph, "overview", boom)
    p = _check(orient.orient())
    assert p["graph"]["stats"] == {"available": False, "reason": "graph_unavailable"}
    assert exc.__name__ not in json.dumps(p)


def test_sqlite_driver_error_text_never_appears(env, db):
    import sqlite3

    class Leaky:
        def execute(self, *a, **k):
            raise sqlite3.OperationalError(SECRET_TEXT)

        def close(self):
            pass
    env.setattr(graph, "connect", lambda path: Leaky())
    env.setattr(graph, "check_schema", lambda con: None)
    with pytest.raises(ValueError, match="hunter2"):  # graph.py itself passes the driver's text on
        graph.overview(orient.RECENT_FACTS)
    p = _check(orient.orient())
    assert p["graph"]["stats"] == {"available": False, "reason": "graph_unavailable"}
    text = json.dumps(p) + _mcp_text()
    for fragment in ("hunter2", "driver-says", "secret_table_xyz", "/srv/private", "OperationalError", str(db)):
        assert fragment not in text


@pytest.mark.parametrize("failure", ["http", "raise"])
def test_c1_failing_is_a_note(env, failure):
    env.setenv("HUB_MCP_C1_MODE", "incluster")

    def fake(path):
        if failure == "raise":
            raise OSError("api.internal.example refused token=abc")
        return {"exit_code": 403, "stdout": "", "stderr": "API server returned HTTP 403"}
    env.setattr(c1, "_api_get", fake)
    p = _check(orient.orient())
    assert p["c1"] == {"configured": True, "mode": "incluster", "available": False, "reason": "c1_unavailable"}
    assert "internal" not in json.dumps(p) and "token" not in json.dumps(p)


@pytest.mark.parametrize("mode,want,reason", [("jumpbox", "jumpbox", "jumpbox_mode_skipped"),
                                              ("bogus-private-name", "unknown", "not_configured")])
def test_c1_not_configured_modes(env, mode, want, reason):
    env.setenv("HUB_MCP_C1_MODE", mode)
    p = _check(orient.orient())
    assert p["c1"]["configured"] is False and p["c1"]["mode"] == want and p["c1"]["reason"] == reason
    assert "bogus-private-name" not in json.dumps(p)


# ---------- the size budget ----------

def test_oversized_data_is_trimmed_within_budget(tmp_path, nb, env):
    path = tmp_path / "big.sqlite"
    con = _build(path)
    con.execute("INSERT INTO evidence VALUES ('ev1', 'receipt', 'r', NULL, ?, NULL)", (T0,))
    for i in range(100):
        kind = f"kind-{i % 60:02d}-" + "k" * 300
        con.execute("INSERT INTO entities VALUES (?, ?, ?, ?)", (f"e{i}", kind, "l", T0))
        _fact(con, f"f{i:03d}", f"subject-{i:03d}-" + "s" * 5000, "p" * 5000, "é中" * 5000, "sourced",
              recorded_at=f"2026-11-{1 + i % 28:02d}T00:00:00Z")
    con.commit()
    con.close()
    env.setenv(graph.GRAPH_DB_ENV, str(path))
    env.setenv("HUB_MCP_C1_MODE", "incluster")
    apps = {"items": [{"metadata": {"name": f"app-{i:02d}-" + "n" * 200},
                       "status": {"sync": {"status": "Synced", "revision": SHA}, "health": {"status": "Healthy"}}}
                      for i in range(50)]}
    env.setattr(c1, "_api_get", lambda p: {"exit_code": 0, "data": apps})

    p = _check(orient.orient())
    assert p["trimmed"] is True and p["c1"]["apps"] == []
    assert p["c1"]["total"] == p["c1"]["synced"] == p["c1"]["healthy"] == 50 and p["c1"]["attention_total"] == 0
    assert len(p["graph"]["recent_facts"]) < orient.RECENT_FACTS
    assert len(p["graph"]["stats"]["by_kind"]) <= orient.KINDS_MAX
    for f in p["graph"]["recent_facts"]:
        assert all(len(f[k]) <= orient.TEXT_MAX for k in ("subject_id", "predicate", "object_value"))
    assert p["graph"]["stats"]["facts"] == 100
    text = _mcp_text()
    assert json.loads(text) == p and len(text.encode("utf-8")) <= orient.BUDGET_BYTES


def _argo(name, sync="Synced", health="Healthy"):
    return {"metadata": {"name": name, "namespace": "argocd"},
            "status": {"sync": {"status": sync, "revision": SHA}, "health": {"status": health}}}


def test_c1_summary_covers_every_application(nb, db, env):
    """27 applications: the counts cover them all, every one not Synced and Healthy is listed in full, the hub's
    own are given whatever their state, and every name is there, untrimmed within the budget."""
    items = [_argo(f"app-{i:02d}") for i in range(21)] + [
        _argo("zz-late-out-of-sync", sync="OutOfSync"), _argo("zz-late-degraded", health="Degraded"),
        _argo("zz-late-progressing", health="Progressing"),
        _argo("hub-mcp"), _argo("facts-db", sync="OutOfSync", health="Missing"), _argo("central-hub-app")]
    env.setenv("HUB_MCP_C1_MODE", "incluster")
    env.setattr(c1, "_api_get", lambda path: {"exit_code": 0, "data": {"items": items}})
    p = _check(orient.orient())
    c = p["c1"]
    assert (c["total"], c["synced"], c["healthy"], c["attention_total"]) == (27, 25, 24, 4)
    assert [a["name"] for a in c["attention"]] == [
        "facts-db", "zz-late-degraded", "zz-late-out-of-sync", "zz-late-progressing"]
    assert c["core"] == [
        {"name": "central-hub-app", "sync": "Synced", "health": "Healthy", "revision": SHA[:12]},
        {"name": "facts-db", "sync": "OutOfSync", "health": "Missing", "revision": SHA[:12]},
        {"name": "hub-mcp", "sync": "Synced", "health": "Healthy", "revision": SHA[:12]},
    ]
    assert c["apps"] == sorted(a["metadata"]["name"] for a in items)
    assert "trimmed" not in p and len(p["graph"]["recent_facts"]) == 2


@pytest.mark.parametrize("heavy", [False, True])
def test_27_apps_and_8_facts_from_8_subjects(tmp_path, nb, env, heavy):
    """A live-sized hub: 12 subjects' newest facts and 27 applications, 4 needing attention. With typical facts
    nothing is dropped; with heavy ones (about 100-character values) only application names go, never a fact, a
    count, an application needing attention or a core one."""
    path = tmp_path / "live.sqlite"
    con = _build(path)
    con.execute("INSERT INTO evidence VALUES ('ev1', 'receipt', 'r', NULL, ?, NULL)", (T0,))
    for i in range(12):
        if heavy:
            subject, predicate, value = (f"project:central-hub-subject-{i:02d}", "status-of-the-most-recent-slice",
                                         "merged and verified live; receipts in the notebook " + "x" * 40)
        else:
            subject, predicate, value = f"project:slice-{i:02d}", "status", "merged, CI green"
        _fact(con, f"f{i:02d}", subject, predicate, value, "measured_live",
              recorded_at=f"2026-12-{1 + i:02d}T00:00:00Z")
    con.commit()
    con.close()
    env.setenv(graph.GRAPH_DB_ENV, str(path))
    items = [_argo(f"platform-application-{i:02d}") for i in range(20)] + [
        _argo(f"platform-application-{i:02d}", sync="OutOfSync", health="Degraded") for i in range(20, 24)] + [
        _argo(n) for n in orient.CORE_APPS]
    env.setenv("HUB_MCP_C1_MODE", "incluster")
    env.setattr(c1, "_api_get", lambda p: {"exit_code": 0, "data": {"items": items}})
    p = _check(orient.orient())
    assert len({f["subject_id"] for f in p["graph"]["recent_facts"]}) == orient.RECENT_FACTS
    c = p["c1"]
    assert (c["total"], c["synced"], c["healthy"], c["attention_total"]) == (27, 23, 23, 4)
    assert len(c["attention"]) == 4 and len(c["core"]) == 3
    if heavy:
        assert p["trimmed"] is True and len(c["apps"]) < 27
    else:
        assert "trimmed" not in p and len(c["apps"]) == 27
    assert len(_mcp_text().encode("utf-8")) <= orient.BUDGET_BYTES


def test_c1_summary_counts_apps_beyond_the_list_caps():
    apps = [orient._app(f"a{i:03d}", "OutOfSync", "Degraded", None) for i in range(orient.APPS_MAX + 5)]
    out = orient.summarize_apps(apps)
    assert out["total"] == out["attention_total"] == orient.APPS_MAX + 5 and out["synced"] == out["healthy"] == 0
    assert len(out["attention"]) == orient.ATTENTION_MAX and len(out["apps"]) == orient.APPS_MAX


def test_trimming_keeps_c1_counts_and_core(env):
    payload = {"graph": {"recent_facts": [{"x": "y" * 500}] * 8},
               "c1": {"total": 99, "synced": 1, "healthy": 2, "attention_total": 8,
                      "attention": [{"x": "a" * 1000}] * 8, "core": [{"x": "c"}], "apps": ["n" * 100] * 60},
               "notebook": {}}
    out = orient._fit(payload)
    assert out["trimmed"] is True and out["graph"]["recent_facts"] == [] and out["c1"]["apps"] == []
    assert 0 < len(out["c1"]["attention"]) < 8 and orient.rendered_size(out) <= orient.BUDGET_BYTES
    assert {k: out["c1"][k] for k in ("total", "synced", "healthy", "attention_total", "core")} == {
        "total": 99, "synced": 1, "healthy": 2, "attention_total": 8, "core": [{"x": "c"}]}


def test_trimming_drops_app_names_before_facts(env):
    payload = {"graph": {"recent_facts": [{"x": "y" * 500}] * 8}, "c1": {"apps": ["n" * 500] * 8},
               "notebook": {}}
    env.setattr(orient, "BUDGET_BYTES", 6000)
    out = orient._fit(payload)
    assert out["trimmed"] is True and 0 < len(out["c1"]["apps"]) < 8 and len(out["graph"]["recent_facts"]) == 8
    payload["graph"]["recent_facts"] = [{"x": "y" * 900}] * 8
    out = orient._fit(payload)
    assert out["c1"]["apps"] == [] and 0 < len(out["graph"]["recent_facts"]) < 8
    assert orient.rendered_size(out) <= 6000


def test_budget_holds_even_when_the_fixed_parts_are_too_big(nb, db, incluster, env):
    # Room for the fixed parts (eleven tools, the contract) and each section's availability, not for the sections.
    env.setattr(orient, "BUDGET_BYTES", 1400)
    p = orient.orient()
    assert orient.rendered_size(p) <= 1400 and p["trimmed"] is True
    assert p["graph"] == {"configured": True, "available": False, "reason": "cut_to_budget"}


@pytest.mark.parametrize("budget", [6000, 900, 400])
def test_final_answer_fits_both_measures_whatever_the_budget(nb, db, incluster, env, budget):
    """Even with fixed parts far over the budget, both compact and indented UTF-8 sizes stay within it."""
    env.setattr(orient, "WORKING_CONTRACT", ("é中" * 3000,))
    env.setattr(orient, "TOOLS", {"hub_orient": "中" * 3000})
    env.setattr(orient, "BUDGET_BYTES", budget)
    p = orient.orient()
    compact = json.dumps(p, separators=(",", ":")).encode("utf-8")
    indented = json.dumps(p, indent=2).encode("utf-8")
    assert len(compact) <= budget and len(indented) <= budget and p["trimmed"] is True
    assert p["schema_version"] == "hub-orient/v1" and p["c1"]["reason"] == "cut_to_budget"


def test_fit_refuses_rather_than_answer_over_budget(env):
    env.setattr(orient, "BUDGET_BYTES", 10)
    with pytest.raises(RuntimeError):
        orient._fit({"graph": {}, "c1": {}, "notebook": {}})


# ---------- the MCP server ----------

def test_server_registers_hub_orient_with_no_arguments(nb, db, incluster):
    from hub_mcp import server

    async def run():
        tools = {t.name: t for t in await server.mcp.list_tools()}
        assert "hub_orient" in tools and len(tools) == 39
        schema = tools["hub_orient"].input_schema if hasattr(tools["hub_orient"], "input_schema") \
            else tools["hub_orient"].inputSchema
        assert not schema.get("required") and not schema.get("properties")
        res = await server.mcp.call_tool("hub_orient", {})
        return "".join(c.text for c in res.content if c.type == "text")

    text = asyncio.run(run())
    answer = json.loads(text)
    assert answer == orient.orient()
    assert len(text.encode("utf-8")) <= orient.rendered_size(answer) <= orient.BUDGET_BYTES


# ---------- enriched optional control-plane sections (RB-0314) ----------

def test_orient_enriches_with_control_plane_sections_and_local_prefs(nb, db, incluster, env, tmp_path):
    from hub_mcp import loop_control

    env.setenv("HUB_MCP_CONTROL_PLANE_ENABLED", "1")
    env.setattr(loop_control, "configured", lambda: True)

    def fake_control(check, path_and_body, admin=False):
        path, _ = path_and_body()
        if path.startswith("/work"):
            return {
                "ok": True,
                "result": {
                    "counts": {"open": 2, "done": 5},
                    "tasks": [
                        {"task_id": "t-1", "title": "Wire control plane", "status": "open"},
                        {"task_id": "t-2", "title": "Already closed", "status": "done"},
                    ],
                },
            }
        if path.startswith("/api/v1/events/recent"):
            return {
                "ok": True,
                "result": {"events": [{"topic": "wave", "summary": "W44 started", "source": "hub-mcp"}]},
            }
        if path.startswith("/api/v1/preferences"):
            return {"ok": True, "result": {"preferences": [{"id": "p-1", "key": "foss_only"}]}}
        return {"ok": False}

    env.setattr(loop_control, "_control", fake_control)
    p = orient.orient()
    assert orient.rendered_size(p) <= orient.BUDGET_BYTES
    assert p["work_summary"]["counts"] == {"open": 2, "done": 5}
    assert len(p["work_summary"]["open"]) == 1
    assert p["work_summary"]["open"][0]["id"] == "t-1"
    assert p["recent_events"] == [{"topic": "wave", "summary": "W44 started", "source": "hub-mcp"}]
    assert p["preferences_active"] == [{"id": "p-1", "key": "foss_only"}]


def test_orient_preferences_falls_back_to_operator_profile_when_empty(nb, db, incluster, env):
    from hub_mcp import loop_control

    env.setenv("HUB_MCP_CONTROL_PLANE_ENABLED", "1")
    env.setattr(loop_control, "configured", lambda: True)
    seen: list[str] = []

    def fake_control(_check, path_and_body, admin=False):
        path, _ = path_and_body()
        seen.append(path)
        if path == "/api/v1/preferences":
            return {
                "ok": True,
                "result": {
                    "likes": [],
                    "dislikes": [],
                    "active_constraints": [],
                    "total": 0,
                },
            }
        if path == "/workbench/operator-rules":
            return {
                "ok": True,
                "result": {"data_only": True, "digest": "Lead with a table", "checks": []},
            }
        return {"ok": False}

    env.setattr(loop_control, "_control", fake_control)
    p = orient.orient()
    assert "/workbench/operator-rules" in seen
    assert "Lead with a table" in p["preferences_active"]


def test_orient_local_preferences_fallback_and_trim_order(nb, db, incluster, env, tmp_path):
    prefs = tmp_path / "preferences.yaml"
    prefs.write_text("style: visual-first\n" * 10)
    env.setenv(orient.PREFERENCES_PATH_ENV, str(prefs))
    p = orient.orient()
    assert "style: visual-first" in p["preferences_active"]
    assert orient.rendered_size(p) <= orient.BUDGET_BYTES

    payload = {
        "schema_version": orient.SCHEMA_VERSION,
        "mode": "read-only",
        "notebook": {},
        "graph": {"recent_facts": []},
        "c1": {"apps": []},
        "recent_events": [{"topic": "t", "summary": "x" * 2000, "source": "s"}],
        "preferences_active": "p" * 2000,
        "work_summary": {"counts": {"open": 1}, "open": [{"id": "1", "title": "w" * 2000, "status": "open"}]},
    }
    env.setattr(orient, "BUDGET_BYTES", 2600)
    trimmed = orient._fit(payload)
    assert trimmed["trimmed"] is True
    assert "recent_events" not in trimmed
    assert orient.rendered_size(trimmed) <= 2600
