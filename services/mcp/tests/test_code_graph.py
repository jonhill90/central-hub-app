"""Opt-in pure-stdlib read-only AST code graph tools (`HUB_MCP_CODE_GRAPH_DIR`).

Verifies:
1. Off by default (`None`, `""`, `"   "`): `hub-mcp` keeps its exact 39-tool contract and 39 top-level `@mcp.tool()`
   decorators (`docs/reference/images/build.py` count).
2. On (`HUB_MCP_CODE_GRAPH_DIR` set): `code_graph_query` and `code_graph_neighbors` register cleanly after the 39
   default tools (and coexist cleanly with `HUB_MCP_SYNERGY_ENABLED=1`), neither marked `Admin only`.
3. Exact `graphifyy==0.9.131` JSON schema (`nodes`, `links`, `graph`, `built_at_commit`, `_callable`, `_callable_class`,
   `file_type`, `norm_label`, `community`, `community_name`, `source_file`, `source_location`) and `edges` fallback.
4. Both layout conventions: `<dir>/<repo>/latest/graphify-out/graph.json` (with intra-repo `latest -> <commit>`
   symlink) and `<dir>/<repo>/graph.json`.
5. Ranking, multi-term AND queries, type/file_type/source_file matching, bounded `limit` (1..50), and `depth` (1..2).
6. 1-hop and 2-hop typed incoming/outgoing neighbors by `node_id`, exact `label`, case-insensitive `norm_label`,
   ambiguous label disambiguation, and missing-node handling.
7. Security invariants: `repo` path traversal rejection (`..`, `/`, `\\`, empty, control chars), symlink escape
   rejection (repo symlink, `latest` symlink, `graphify-out` symlink, `graph.json` symlink, cross-repo symlink),
   max file size guard, corrupt JSON handling, zero host path leakage in responses, and HTTP caller auth gate.
8. Cache hit + automatic invalidation on file mtime/size update and `latest` symlink retarget.
"""

from __future__ import annotations

import ast
import asyncio
import importlib
import json
import os
import time
from pathlib import Path

import pytest
from test_tool_inventory import ORDER

from hub_mcp import auth, code_graph, server, synergy


def _names() -> list[str]:
    return [t.name for t in asyncio.run(server.mcp.list_tools())]


def _sample_graph(*, commit: str = "ea62db5e2e91f198337973c58a1de11d806bd4cb", use_edges_key: bool = False) -> dict:
    """Synthetic fixture mirroring the exact `graphifyy==0.9.131` node-link JSON schema."""
    nodes = [
        {
            "id": "svc_mcp_auth_jwtverifier",
            "label": "JWTVerifier",
            "norm_label": "jwtverifier",
            "_callable": True,
            "_callable_class": True,
            "_origin": "ast",
            "community": 0,
            "community_name": "Auth & OIDC",
            "file_type": "code",
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L280",
        },
        {
            "id": "svc_mcp_auth_verify",
            "label": "verify",
            "norm_label": "verify",
            "_callable": True,
            "_origin": "ast",
            "community": 0,
            "community_name": "Auth & OIDC",
            "file_type": "code",
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L285",
        },
        {
            "id": "svc_mcp_auth_middleware",
            "label": "BearerAuthMiddleware",
            "norm_label": "bearerauthmiddleware",
            "_callable": True,
            "_callable_class": True,
            "_origin": "ast",
            "community": 0,
            "community_name": "Auth & OIDC",
            "file_type": "code",
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L400",
        },
        {
            "id": "svc_mcp_server_build_http",
            "label": "build_http_app",
            "norm_label": "build_http_app",
            "_callable": True,
            "_origin": "ast",
            "community": 1,
            "community_name": "HTTP Server",
            "file_type": "code",
            "source_file": "services/mcp/src/hub_mcp/server.py",
            "source_location": "L690",
        },
        {
            "id": "svc_mcp_auth_noredirect",
            "label": "NoRedirect",
            "norm_label": "noredirect",
            "_callable": True,
            "_callable_class": True,
            "_origin": "ast",
            "community": 0,
            "community_name": "Auth & OIDC",
            "file_type": "code",
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L240",
        },
        {
            "id": "svc_mcp_loop_noredirect",
            "label": "NoRedirect",
            "norm_label": "noredirect",
            "_callable": True,
            "_callable_class": True,
            "_origin": "ast",
            "community": 2,
            "community_name": "Loop Control",
            "file_type": "code",
            "source_file": "services/mcp/src/hub_mcp/loop_control.py",
            "source_location": "L170",
        },
        {
            "id": "ext_pyjwt",
            "label": "jwt",
            "norm_label": "jwt",
            "type": "external",
            "external": True,
            "community": 0,
            "community_name": "Auth & OIDC",
            "file_type": "code",
            "source_file": "",
        },
        {
            "id": "doc_oidc_rationale",
            "label": "Fail-closed OIDC rationale",
            "norm_label": "fail-closed oidc rationale",
            "community": 0,
            "community_name": "Auth & OIDC",
            "file_type": "rationale",
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L1",
        },
    ]
    links = [
        {
            "source": "svc_mcp_auth_middleware",
            "target": "svc_mcp_auth_jwtverifier",
            "relation": "calls",
            "confidence": "EXTRACTED",
            "confidence_score": 1.0,
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L440",
            "weight": 1.0,
        },
        {
            "source": "svc_mcp_auth_jwtverifier",
            "target": "svc_mcp_auth_verify",
            "relation": "method",
            "confidence": "EXTRACTED",
            "confidence_score": 1.0,
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L285",
            "weight": 1.0,
        },
        {
            "source": "svc_mcp_auth_verify",
            "target": "ext_pyjwt",
            "relation": "calls",
            "confidence": "EXTRACTED",
            "confidence_score": 1.0,
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L290",
            "weight": 1.0,
        },
        {
            "source": "svc_mcp_server_build_http",
            "target": "svc_mcp_auth_middleware",
            "relation": "calls",
            "confidence": "EXTRACTED",
            "confidence_score": 1.0,
            "source_file": "services/mcp/src/hub_mcp/server.py",
            "source_location": "L705",
            "weight": 1.0,
        },
        {
            "source": "svc_mcp_auth_jwtverifier",
            "target": "svc_mcp_auth_noredirect",
            "relation": "uses",
            "confidence": "EXTRACTED",
            "confidence_score": 1.0,
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L270",
            "weight": 1.0,
        },
        {
            "source": "doc_oidc_rationale",
            "target": "svc_mcp_auth_jwtverifier",
            "relation": "rationale_for",
            "confidence": "EXTRACTED",
            "confidence_score": 1.0,
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L1",
            "weight": 1.0,
        },
        {
            "source": "svc_mcp_auth_noredirect",
            "target": "svc_mcp_auth_verify",
            "relation": "references",
            "confidence": "EXTRACTED",
            "confidence_score": 1.0,
            "source_file": "services/mcp/src/hub_mcp/auth.py",
            "source_location": "L245",
            "weight": 1.0,
        },
    ]
    payload: dict = {
        "directed": False,
        "multigraph": False,
        "graph": {"schema_version": 1, "graphify_version": "0.9.131"},
        "nodes": nodes,
        "hyperedges": [],
        "built_at_commit": commit,
    }
    payload["edges" if use_edges_key else "links"] = links
    return payload


@pytest.fixture
def graph_dir(tmp_path: Path) -> Path:
    """Create a graph root with both layout conventions: latest-symlinked snapshot and flat graph.json."""
    root = tmp_path / "graphs"
    # Repo 1: <root>/demo-repo/latest/graphify-out/graph.json via intra-repo relative symlink
    snap = root / "demo-repo" / "ea62db5e2e91" / "graphify-out"
    snap.mkdir(parents=True)
    (snap / "graph.json").write_text(json.dumps(_sample_graph()), encoding="utf-8")
    (root / "demo-repo" / "latest").symlink_to("ea62db5e2e91")

    # Repo 2: <root>/flat-repo/graph.json using "edges" fallback key
    flat = root / "flat-repo"
    flat.mkdir(parents=True)
    (flat / "graph.json").write_text(
        json.dumps(_sample_graph(commit="111111111111", use_edges_key=True)),
        encoding="utf-8",
    )
    code_graph.clear_cache()
    return root


@pytest.fixture
def reload_server(monkeypatch):
    """Reload `hub_mcp.server` under a `HUB_MCP_CODE_GRAPH_DIR` value, restoring default unset state afterwards."""

    def load(value: str | None, *, synergy_on: bool = False):
        monkeypatch.delenv("HUB_MCP_PAPERCLIP_ENABLED", raising=False)
        monkeypatch.delenv("HUB_MCP_SIGNALS_ENABLED", raising=False)
        if synergy_on:
            monkeypatch.setenv(synergy.ENABLED_ENV, "1")
        else:
            monkeypatch.delenv(synergy.ENABLED_ENV, raising=False)
        if value is None:
            monkeypatch.delenv(code_graph.CODE_GRAPH_DIR_ENV, raising=False)
        else:
            monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, value)
        code_graph.clear_cache()
        importlib.reload(server)
        return server

    yield load
    monkeypatch.delenv(code_graph.CODE_GRAPH_DIR_ENV, raising=False)
    monkeypatch.delenv(synergy.ENABLED_ENV, raising=False)
    code_graph.clear_cache()
    importlib.reload(server)


@pytest.mark.parametrize("value", [None, "", "   "])
def test_off_by_default_preserves_exact_39_tools(reload_server, value):
    reload_server(value)
    names = _names()
    assert tuple(names) == ORDER and len(names) == 39
    assert not set(code_graph.TOOLS) & set(names)
    assert server.code_graph_query("demo-repo", "JWTVerifier") == {
        "available": False,
        "reason": "code_graph_not_configured",
    }
    assert server.code_graph_neighbors("demo-repo", "JWTVerifier") == {
        "available": False,
        "reason": "code_graph_not_configured",
    }


def test_on_registers_two_read_only_tools_and_coexists_with_synergy(reload_server, graph_dir):
    reload_server(str(graph_dir))
    names = _names()
    assert tuple(names) == ORDER + code_graph.TOOLS and len(names) == 41
    docs = {t.name: t.description or "" for t in asyncio.run(server.mcp.list_tools())}
    assert all("Admin only" not in docs[n] for n in code_graph.TOOLS)

    reload_server(str(graph_dir), synergy_on=True)
    assert tuple(_names()) == ORDER + synergy.TOOLS + code_graph.TOOLS and len(_names()) == 48


def test_build_py_still_counts_39_top_level_tools():
    src = Path(server.__file__).read_text(encoding="utf-8")
    decorated = [
        n.name
        for n in ast.parse(src).body
        if isinstance(n, ast.FunctionDef)
        and any(isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "tool" for d in n.decorator_list)
    ]
    assert len(decorated) == 39 and not set(code_graph.TOOLS) & set(decorated)


def test_query_ranking_and_schema_fields(monkeypatch, graph_dir):
    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, str(graph_dir))
    res = code_graph.query("demo-repo", "JWTVerifier", limit=5)
    assert res["available"] is True
    assert res["repo"] == "demo-repo"
    assert res["built_at_commit"] == "ea62db5e2e91f198337973c58a1de11d806bd4cb"
    assert res["graph_stats"] == {"node_count": 8, "edge_count": 7, "community_count": 3}
    assert res["matched_count"] >= 1
    top = res["nodes"][0]
    assert top["id"] == "svc_mcp_auth_jwtverifier"
    assert top["label"] == "JWTVerifier"
    assert top["type"] == "class"
    assert top["file_type"] == "code"
    assert top["community"] == 0
    assert top["community_name"] == "Auth & OIDC"
    assert top["in_degree"] == 2
    assert top["out_degree"] == 2
    assert top["degree"] == 4

    # Search by source_file + multi-term AND
    res_file = code_graph.query("demo-repo", "server.py build_http", limit=5)
    assert res_file["available"] is True
    assert [n["id"] for n in res_file["nodes"]] == ["svc_mcp_server_build_http"]

    # Search by type ("external" and "rationale")
    res_ext = code_graph.query("demo-repo", "external", limit=5)
    assert [n["id"] for n in res_ext["nodes"]] == ["ext_pyjwt"]
    res_rat = code_graph.query("demo-repo", "rationale", limit=5)
    assert [n["id"] for n in res_rat["nodes"]] == ["doc_oidc_rationale"]

    # Flat <dir>/<repo>/graph.json layout with "edges" fallback
    res_flat = code_graph.query("flat-repo", "JWTVerifier", limit=2)
    assert res_flat["available"] is True
    assert res_flat["built_at_commit"] == "111111111111"
    assert res_flat["nodes"][0]["id"] == "svc_mcp_auth_jwtverifier"

    # Limit truncation
    res_trunc = code_graph.query("demo-repo", "auth.py", limit=2)
    assert res_trunc["returned_count"] == 2
    assert res_trunc["matched_count"] > 2
    assert res_trunc["truncated"] is True


def test_neighbors_1hop_2hop_and_label_resolution(monkeypatch, graph_dir):
    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, str(graph_dir))

    # 1-hop by exact id
    one = code_graph.neighbors("demo-repo", "svc_mcp_auth_jwtverifier", depth=1, limit=25)
    assert one["available"] is True
    assert one["matched_by"] == "id"
    assert one["depth"] == 1
    assert one["total_edges"] == 4
    assert one["returned_edges"] == 4
    assert one["truncated"] is False
    rels = {(e["source"], e["target"], e["relation"], e["direction"], e["hop"]) for e in one["edges"]}
    assert rels == {
        ("svc_mcp_auth_middleware", "svc_mcp_auth_jwtverifier", "calls", "incoming", 1),
        ("svc_mcp_auth_jwtverifier", "svc_mcp_auth_verify", "method", "outgoing", 1),
        ("svc_mcp_auth_jwtverifier", "svc_mcp_auth_noredirect", "uses", "outgoing", 1),
        ("doc_oidc_rationale", "svc_mcp_auth_jwtverifier", "rationale_for", "incoming", 1),
    }
    nb_ids = {n["id"] for n in one["neighbors"]}
    assert nb_ids == {
        "svc_mcp_auth_middleware",
        "svc_mcp_auth_verify",
        "svc_mcp_auth_noredirect",
        "doc_oidc_rationale",
    }

    # 2-hop by exact label (case-insensitive norm_label too)
    two = code_graph.neighbors("demo-repo", "jwtverifier", depth=2, limit=25)
    assert two["available"] is True
    assert two["matched_by"] == "norm_label"
    assert two["depth"] == 2
    assert two["total_edges"] == 7
    hop2_edges = [e for e in two["edges"] if e["hop"] == 2]
    assert {(e["source"], e["target"], e["relation"]) for e in hop2_edges} == {
        ("svc_mcp_auth_verify", "ext_pyjwt", "calls"),
        ("svc_mcp_server_build_http", "svc_mcp_auth_middleware", "calls"),
        ("svc_mcp_auth_noredirect", "svc_mcp_auth_verify", "references"),
    }
    nb_hops = {n["id"]: n["hop"] for n in two["neighbors"]}
    assert nb_hops["ext_pyjwt"] == 2
    assert nb_hops["svc_mcp_server_build_http"] == 2

    # Ambiguous label disambiguation picks highest-degree node and lists candidates
    amb = code_graph.neighbors("demo-repo", "NoRedirect", depth=1, limit=10)
    assert amb["available"] is True
    assert amb["matched_by"] == "label"
    assert amb["node"]["id"] == "svc_mcp_auth_noredirect"  # degree 2 > degree 0
    assert len(amb["ambiguous_label_matches"]) == 2

    # Missing node returns clean available=False without leaking paths
    missing = code_graph.neighbors("demo-repo", "does_not_exist")
    assert missing == {
        "available": False,
        "reason": "node_not_found",
        "repo": "demo-repo",
        "node_id": "does_not_exist",
    }


def test_argument_validation_rejects_traversal_and_bad_bounds(monkeypatch, graph_dir):
    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, str(graph_dir))

    for bad_repo in ("", ".", "..", "../etc", "a/b", "a\\b", "foo..bar", "repo name", "a" * 129, "bad\nrepo"):
        with pytest.raises(ValueError):
            code_graph.query(bad_repo, "JWTVerifier")
        with pytest.raises(ValueError):
            code_graph.neighbors(bad_repo, "JWTVerifier")

    for bad_query in ("", "   ", "a\nb", "x" * 257):
        with pytest.raises(ValueError):
            code_graph.query("demo-repo", bad_query)

    for bad_node in ("", "   ", "id\x00x", "x" * 513):
        with pytest.raises(ValueError):
            code_graph.neighbors("demo-repo", bad_node)

    for bad_limit in (0, -1, 51, True, False):
        with pytest.raises(ValueError):
            code_graph.query("demo-repo", "JWTVerifier", limit=bad_limit)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            code_graph.neighbors("demo-repo", "JWTVerifier", limit=bad_limit)  # type: ignore[arg-type]

    for bad_depth in (0, -1, 3, True, False):
        with pytest.raises(ValueError):
            code_graph.neighbors("demo-repo", "JWTVerifier", depth=bad_depth)  # type: ignore[arg-type]


def test_symlink_escape_defense_blocks_all_escape_variants(monkeypatch, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    outside_graph = outside / "graph.json"
    outside_graph.write_text(json.dumps(_sample_graph()), encoding="utf-8")
    outside_snap = outside / "snap" / "graphify-out"
    outside_snap.mkdir(parents=True)
    (outside_snap / "graph.json").write_text(json.dumps(_sample_graph()), encoding="utf-8")

    root = tmp_path / "graphs"
    root.mkdir()
    # Legitimate sibling repo for cross-repo symlink test
    legit = root / "legit-repo"
    legit.mkdir()
    (legit / "graph.json").write_text(json.dumps(_sample_graph()), encoding="utf-8")

    # 1. Repo dir itself is a symlink escaping root
    (root / "escape-repo").symlink_to(outside)

    # 2. latest symlink escapes root
    (root / "escape-latest").mkdir()
    (root / "escape-latest" / "latest").symlink_to(outside / "snap")

    # 3. graph.json symlink escapes root
    (root / "escape-file").mkdir()
    (root / "escape-file" / "graph.json").symlink_to(outside_graph)

    # 4. Cross-repo symlink (inside root, outside repo dir)
    (root / "cross-repo").mkdir()
    (root / "cross-repo" / "graph.json").symlink_to(legit / "graph.json")

    # 5. Sibling repo-directory symlink alias (inside root, targeting another repo dir)
    (root / "alias-repo").symlink_to(legit)
    (root / "alias-rel-repo").symlink_to("legit-repo")

    # 6. Intermediate `graphify-out` symlink (both escaping and intra-repo)
    (root / "escape-out" / "latest").mkdir(parents=True)
    (root / "escape-out" / "latest" / "graphify-out").symlink_to(outside_snap)
    (root / "intra-out" / "real-out").mkdir(parents=True)
    (root / "intra-out" / "real-out" / "graph.json").write_text(json.dumps(_sample_graph()), encoding="utf-8")
    (root / "intra-out" / "latest").mkdir()
    (root / "intra-out" / "latest" / "graphify-out").symlink_to("../real-out")

    # 7. Looping symlinks (latest -> latest, graph.json -> graph.json) and chained latest symlink
    (root / "loop-latest").mkdir()
    (root / "loop-latest" / "latest").symlink_to("latest")
    (root / "loop-file").mkdir()
    (root / "loop-file" / "graph.json").symlink_to("graph.json")
    (root / "chain-latest" / "snap" / "graphify-out").mkdir(parents=True)
    (root / "chain-latest" / "snap" / "graphify-out" / "graph.json").write_text(
        json.dumps(_sample_graph()), encoding="utf-8"
    )
    (root / "chain-latest" / "mid").symlink_to("snap")
    (root / "chain-latest" / "latest").symlink_to("mid")

    # 8. Dangling symlink pointing outside root
    (root / "dangling-escape").mkdir()
    (root / "dangling-escape" / "graph.json").symlink_to(outside / "missing.json")
    (root / "dangling-latest-escape").mkdir()
    (root / "dangling-latest-escape" / "latest").symlink_to("../outside/missing")

    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, str(root))
    code_graph.clear_cache()

    for evil_repo in (
        "escape-repo",
        "escape-latest",
        "escape-file",
        "cross-repo",
        "alias-repo",
        "alias-rel-repo",
        "escape-out",
        "intra-out",
        "loop-latest",
        "loop-file",
        "chain-latest",
        "dangling-escape",
        "dangling-latest-escape",
    ):
        res_q = code_graph.query(evil_repo, "JWTVerifier")
        res_n = code_graph.neighbors(evil_repo, "JWTVerifier")
        assert res_q == {"available": False, "reason": "code_graph_path_refused", "repo": evil_repo}, evil_repo
        assert res_n == {"available": False, "reason": "code_graph_path_refused", "repo": evil_repo}, evil_repo
        # Never leak host paths
        assert str(tmp_path) not in json.dumps(res_q)

    # Legitimate repo still works
    assert code_graph.query("legit-repo", "JWTVerifier")["available"] is True


def test_non_regular_files_and_deeply_nested_json_fail_closed(monkeypatch, tmp_path):
    root = tmp_path / "graphs"
    root.mkdir()

    # Non-regular file: FIFO (named pipe) must fail closed without blocking
    fifo_repo = root / "fifo-repo"
    fifo_repo.mkdir()
    os.mkfifo(fifo_repo / "graph.json")

    # Non-regular file: directory named graph.json
    dir_repo = root / "dir-repo"
    (dir_repo / "graph.json").mkdir(parents=True)

    # Deeply nested JSON triggering RecursionError inside json.loads
    deep_repo = root / "deep-repo"
    deep_repo.mkdir()
    (deep_repo / "graph.json").write_text("[" * 2500 + "]" * 2500, encoding="utf-8")

    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, str(root))
    code_graph.clear_cache()

    for bad_repo in ("fifo-repo", "dir-repo", "deep-repo"):
        res = code_graph.query(bad_repo, "JWTVerifier")
        assert res == {"available": False, "reason": "code_graph_invalid", "repo": bad_repo}, bad_repo
        assert str(tmp_path) not in json.dumps(res)


def test_long_id_roundtrip_community_clipping_and_fstat_oserror(monkeypatch, tmp_path):
    root = tmp_path / "graphs"
    repo_dir = root / "long-repo"
    repo_dir.mkdir(parents=True)
    long_a = "sym_" + ("a" * 600)
    long_b = "sym_" + ("b" * 600)
    payload = {
        "nodes": [
            {
                "id": long_a,
                "label": "LongAlpha",
                "community": "c" * 50_000,
                "file_type": "code",
                "source_file": "a.py",
            },
            {
                "id": long_b,
                "label": "LongBeta",
                "community": 1,
                "file_type": "code",
                "source_file": "b.py",
            },
            {"id": " x ", "label": "SpaceIdNode", "community": 2, "file_type": "code", "source_file": "s.py"},
            {"id": "x", "label": "PlainIdNode", "community": 2, "file_type": "code", "source_file": "p.py"},
            {"id": "x\ny", "label": "ControlIdNode", "community": 2, "file_type": "code", "source_file": "c.py"},
            {"id": "a\x80b", "label": "C1ControlNode", "community": 2, "file_type": "code", "source_file": "c1.py"},
            {
                "id": code_graph._normalize_id(" x "),
                "label": "LiteralDigestNode",
                "community": 2,
                "file_type": "code",
                "source_file": "d.py",
            },
        ],
        "links": [
            {"source": long_a, "target": long_b, "relation": "calls"},
            {"source": " x ", "target": "x\ny", "relation": "calls"},
        ],
    }
    (repo_dir / "graph.json").write_text(json.dumps(payload), encoding="utf-8")
    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, str(root))
    code_graph.clear_cache()

    q = code_graph.query("long-repo", "LongAlpha", limit=5)
    assert q["available"] is True
    assert len(json.dumps(q)) < 2048
    node = q["nodes"][0]
    assert len(node["community"]) == 128
    assert len(node["id"]) == code_graph.NODE_ID_MAX

    # Passing the ID returned by query() directly into neighbors() must round-trip cleanly.
    nb = code_graph.neighbors("long-repo", node["id"], depth=1, limit=5)
    assert nb["available"] is True
    assert nb["matched_by"] == "id"
    assert nb["returned_edges"] == 1
    assert nb["neighbors"][0]["label"] == "LongBeta"

    # Whitespace-padded, C0/C1 control-char, and literal-digest raw IDs never collide and round-trip cleanly.
    space_node = code_graph.query("long-repo", "SpaceIdNode", limit=5)["nodes"][0]
    nb_space = code_graph.neighbors("long-repo", space_node["id"], depth=1, limit=5)
    assert nb_space["available"] is True
    assert nb_space["node"]["label"] == "SpaceIdNode"
    assert [n["label"] for n in nb_space["neighbors"]] == ["ControlIdNode"]
    for lbl in ("PlainIdNode", "ControlIdNode", "C1ControlNode", "LiteralDigestNode"):
        hit = code_graph.query("long-repo", lbl, limit=5)["nodes"][0]
        nb_hit = code_graph.neighbors("long-repo", hit["id"], depth=1, limit=5)
        assert nb_hit["available"] is True and nb_hit["node"]["label"] == lbl, lbl

    # os.fstat() OSError converts to fixed code_graph_invalid without leaking OSError or paths.
    code_graph.clear_cache()

    def _fail_fstat(_fd: int):
        raise OSError("injected fstat failure")

    with monkeypatch.context() as m:
        m.setattr(os, "fstat", _fail_fstat)
        err = code_graph.query("long-repo", "LongAlpha")
    assert err == {"available": False, "reason": "code_graph_invalid", "repo": "long-repo"}
    assert "injected" not in json.dumps(err)
    assert str(tmp_path) not in json.dumps(err)


def test_descriptor_relative_open_uses_dir_fd_and_nofollow(monkeypatch, graph_dir):
    """Verify every directory and file hop uses dir_fd + O_NOFOLLOW (no path-based TOCTOU open)."""
    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, str(graph_dir))
    code_graph.clear_cache()

    real_open = os.open
    recorded: list[tuple[object, int, int | None]] = []

    def spy_open(path, flags, mode=0o777, *, dir_fd=None):
        recorded.append((path, flags, dir_fd))
        return real_open(path, flags, mode, dir_fd=dir_fd)

    monkeypatch.setattr(os, "open", spy_open)
    res = code_graph.query("demo-repo", "JWTVerifier")
    assert res["available"] is True
    # First open is the configured root dir; every subsequent hop must pass dir_fd and O_NOFOLLOW.
    assert len(recorded) >= 5
    child_hops = recorded[1:]
    assert all(dir_fd is not None for _, _, dir_fd in child_hops)
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    assert all((flags & nofollow) == nofollow for _, flags, _ in child_hops)


def test_size_guard_invalid_json_missing_repo_and_mtime_invalidation(monkeypatch, graph_dir):
    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, str(graph_dir))

    # Missing repo
    missing = code_graph.query("nonexistent-repo", "foo")
    assert missing == {"available": False, "reason": "code_graph_not_found", "repo": "nonexistent-repo"}
    assert str(graph_dir) not in json.dumps(missing)

    # Corrupt JSON
    corrupt_dir = graph_dir / "corrupt-repo"
    corrupt_dir.mkdir()
    (corrupt_dir / "graph.json").write_text("{not valid json", encoding="utf-8")
    assert code_graph.query("corrupt-repo", "foo") == {
        "available": False,
        "reason": "code_graph_invalid",
        "repo": "corrupt-repo",
    }

    # File size guard
    monkeypatch.setenv(code_graph.MAX_BYTES_ENV, "1024")
    code_graph.clear_cache()
    assert code_graph.query("demo-repo", "JWTVerifier") == {
        "available": False,
        "reason": "code_graph_too_large",
        "repo": "demo-repo",
    }
    monkeypatch.delenv(code_graph.MAX_BYTES_ENV, raising=False)
    code_graph.clear_cache()

    # Cache hit + mtime invalidation on in-place update
    flat_file = graph_dir / "flat-repo" / "graph.json"
    first = code_graph.query("flat-repo", "NewSymbol")
    assert first["matched_count"] == 0

    updated = _sample_graph(commit="222222222222", use_edges_key=True)
    updated["nodes"].append({
        "id": "new_sym",
        "label": "NewSymbol",
        "norm_label": "newsymbol",
        "file_type": "code",
        "community": 9,
        "community_name": "Updated",
        "source_file": "services/mcp/src/hub_mcp/new.py",
    })
    flat_file.write_text(json.dumps(updated), encoding="utf-8")
    st = flat_file.stat()
    os.utime(flat_file, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000_000))

    second = code_graph.query("flat-repo", "NewSymbol")
    assert second["available"] is True
    assert second["built_at_commit"] == "222222222222"
    assert [n["id"] for n in second["nodes"]] == ["new_sym"]

    # Cache invalidation on `latest` symlink retarget to new commit snapshot
    snap2 = graph_dir / "demo-repo" / "999999999999" / "graphify-out"
    snap2.mkdir(parents=True)
    (snap2 / "graph.json").write_text(json.dumps(updated), encoding="utf-8")
    tmp_link = graph_dir / "demo-repo" / "latest.tmp"
    tmp_link.symlink_to("999999999999")
    tmp_link.replace(graph_dir / "demo-repo" / "latest")

    third = code_graph.query("demo-repo", "NewSymbol")
    assert third["available"] is True
    assert third["built_at_commit"] == "222222222222"
    assert [n["id"] for n in third["nodes"]] == ["new_sym"]


def test_http_caller_gate_allows_viewers_and_refuses_unknown_http_caller(monkeypatch, graph_dir):
    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, str(graph_dir))
    monkeypatch.setattr(auth, "http_app_built", lambda: True)

    tok_none = auth._caller.set(None)
    try:
        # Refused before argument validation
        assert code_graph.query("../bad", "") == {"available": False, "reason": "forbidden_sign_in_required"}
        assert code_graph.neighbors("../bad", "") == {"available": False, "reason": "forbidden_sign_in_required"}
    finally:
        auth._caller.reset(tok_none)

    tok_viewer = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        assert code_graph.query("demo-repo", "JWTVerifier")["available"] is True
        assert code_graph.neighbors("demo-repo", "JWTVerifier")["available"] is True
    finally:
        auth._caller.reset(tok_viewer)


def test_optional_real_snapshot_smoke_when_env_provided(monkeypatch):
    """Optional external smoke test when HUB_MCP_TEST_REAL_GRAPH_DIR points to real W3-5 graph snapshots."""
    real_dir = os.environ.get("HUB_MCP_TEST_REAL_GRAPH_DIR", "").strip()
    if not real_dir:
        pytest.skip("HUB_MCP_TEST_REAL_GRAPH_DIR not set")
    monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, real_dir)
    code_graph.clear_cache()

    t0 = time.perf_counter()
    cold = code_graph.query("central-hub-app", "JWTVerifier", limit=10)
    cold_ms = (time.perf_counter() - t0) * 1000.0
    assert cold["available"] is True
    assert cold["graph_stats"]["node_count"] > 1000
    assert cold["matched_count"] >= 1

    t1 = time.perf_counter()
    warm = code_graph.query("central-hub-app", "JWTVerifier", limit=10)
    warm_ms = (time.perf_counter() - t1) * 1000.0
    assert warm["available"] is True
    assert warm_ms < cold_ms or warm_ms < 50.0

    top_id = warm["nodes"][0]["id"]
    nb = code_graph.neighbors("central-hub-app", top_id, depth=2, limit=25)
    assert nb["available"] is True
    assert nb["returned_edges"] >= 1
