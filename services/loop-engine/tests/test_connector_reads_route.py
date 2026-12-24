"""W23-S2: loop-engine's read-only connector routes for hub-mcp (/workbench/connector-reads/*). A write action is refused
403 write_action_refused and nothing is queued; the list shows no endpoint, secret reference or key; the route-narrowed
mcp token reaches exactly these three routes. Every upstream call goes to a stub transport (no network)."""

import json
import threading

import pytest
from test_spec0059 import KEYS, Stub, clock, seed
from test_verified_actor_and_mcp_token import ADMIN_TOKEN, MCP_TOKEN
from test_workbench import Client

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.connector_exec import ConnectorExecutor
from loop_engine.workbench import SqliteWorkbenchStore


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "cr.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        seed(store, mode="approval_gated")
    stub = Stub({("GET", "/api2/json/nodes"): (200, {"data": [{"node": "pve1", "status": "online"}]})})
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    httpd = api.make_server(CheckpointStore, "127.0.0.1", 0, ADMIN_TOKEN, quiet=True, mcp_token=MCP_TOKEN,
                            workbench_factory=lambda: SqliteWorkbenchStore(path, clock=clock),
                            connector_executor=executor)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    port = httpd.server_address[1]
    try:
        yield {"admin": Client(port, ADMIN_TOKEN), "mcp": Client(port, MCP_TOKEN), "stub": stub, "path": path}
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_the_catalog_lists_read_actions_only(env):
    status, body, _ = env["mcp"]("GET", "/workbench/connector-reads/catalog")
    assert status == 200 and body["read_only"] is True
    actions = [a for kind in body["catalog"].values() for a in kind]
    assert actions and not any(a["writes"] for a in actions)
    assert "comment_issue" not in json.dumps(body) and "create_pr" not in json.dumps(body)


def test_the_list_shows_no_endpoint_secret_reference_or_key(env):
    status, body, _ = env["mcp"]("GET", "/workbench/connector-reads/connectors")
    assert status == 200 and body["count"] == 7
    text = json.dumps(body)
    assert "endpoint_url" not in text and "secret_ref" not in text and "example.test" not in text
    assert not [v for v in KEYS.values() if v in text]
    gh = next(c for c in body["connectors"] if c["id"] == "gh")
    assert "list_prs" in gh["read_actions"] and "create_pr" not in gh["read_actions"]


def test_a_read_runs_and_a_write_is_refused_and_never_queued(env):
    status, body, _ = env["mcp"]("POST", "/workbench/connector-reads/pve/read", {"action": "list_nodes"})
    assert status == 200 and body["status"] == "ok" and body["action"] == "list_nodes"
    for action, params in (("create_pr", {"owner": "o", "repo": "r", "head": "h", "base": "b", "title": "t"}),
                           ("comment_issue", {"owner": "o", "repo": "r", "number": 1, "body": "b"})):
        status, body, _ = env["mcp"]("POST", "/workbench/connector-reads/gh/read", {"action": action, "params": params})
        assert status == 403 and body["code"] == "write_action_refused"
    assert env["admin"]("GET", "/workbench/approvals?status=all")[1]["approvals"] == []
    assert len(env["stub"].calls) == 1  # the read only


def test_the_routes_answer_json_errors_for_bad_input(env):
    assert env["mcp"]("POST", "/workbench/connector-reads/nope/read", {"action": "list_nodes"})[0] == 404
    assert env["mcp"]("POST", "/workbench/connector-reads/pve/read", {"action": "nope"})[1]["code"] == "unknown_action"
    assert env["mcp"]("GET", "/workbench/connector-reads/catalog?x=1")[0] == 400
    assert env["admin"]("POST", "/workbench/connector-reads/catalog", {})[0] == 405
    assert env["admin"]("GET", "/workbench/connector-reads/pve/read")[0] == 405
    assert env["admin"]("GET", "/workbench/connector-reads/other")[0] == 404


@pytest.mark.parametrize("body", [{"action": []}, {"action": {}}, {"action": ""}, {"action": 1}, {}])
def test_an_action_that_is_not_a_non_empty_string_is_a_400_and_nothing_runs(env, body):
    status, answer, _ = env["mcp"]("POST", "/workbench/connector-reads/pve/read", body)
    assert status == 400 and answer["code"] == "invalid_params"
    assert answer["error"] == "action is a non-empty string"
    assert env["stub"].calls == []


def test_the_mcp_token_still_cannot_execute_or_list_connectors_directly(env):
    assert env["mcp"]("POST", "/workbench/connectors/pve/execute", {"action": "list_nodes"},
                      headers={"X-Central-Hub-Actor": "mcp:alice"})[1]["code"] == "mcp_token_route_forbidden"
    assert env["mcp"]("GET", "/workbench/connectors")[1]["code"] == "mcp_token_route_forbidden"
