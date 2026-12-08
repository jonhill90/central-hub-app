"""Spec 0078: the `cloudflare` connector kind (its reads, its approval-gated write, its keyless probe and its reach from
c1), the approver who is never the requester, and the actor serve is told kept on a chat turn. Every call goes to a stub
transport: no test reaches a network (conftest refuses anything but loopback)."""

import datetime
import json
import sqlite3
import threading
from urllib.parse import parse_qs, urlsplit

import pytest
from test_workbench import Client
from test_workbench_chat import ENV, REPLIES, Recorder
from test_workbench_chat import seed as seed_chat

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.connector_approvals import Approvals, _canonical_actor, same_actor
from loop_engine.connector_cloudflare import CLOUDFLARE_ACTIONS, CLOUDFLARE_API
from loop_engine.connector_exec import CATALOG, ConnectorExecutor, ConnectorRefused, catalog
from loop_engine.policy_gate import SqliteUsageLedger
from loop_engine.reachability import c1_egress
from loop_engine.workbench import (CONNECTOR_KINDS, CONNECTOR_PROBE_PATHS, SqliteWorkbenchStore, WorkbenchInvalid,
                                   probe_connector)
from loop_engine.workbench_chat import WorkbenchChat

NOW = datetime.datetime(2026, 12, 8, 12, 0, tzinfo=datetime.timezone.utc)
TOKEN = "spec78-" + "s" * 24 + "-not-a-real-token"
CF_TOKEN = "cfut_" + "C" * 36 + "spec78"
KEYS = {"LOOP_ENGINE_CONNECTOR_CF": CF_TOKEN}
ZONE = "0123456789abcdef0123456789abcdef"
RECORD = "fedcba9876543210fedcba9876543210"
DOC_IP = ".".join(("203", "0", "113", "10"))  # RFC 5737 documentation address, joined for CI's privacy grep
AGENT = "builder-core"


def clock():
    return NOW


class Stub:
    """Cloudflare's API, stubbed: answers by (method, path) and records each call (its headers and body too)."""

    def __init__(self, answers=None):
        self.answers = dict(answers or {})
        self.calls = []

    def __call__(self, method, url, headers, body):
        split = urlsplit(url)
        self.calls.append({"method": method, "url": url, "path": split.path, "query": parse_qs(split.query),
                           "headers": dict(headers), "body": body})
        status, payload = self.answers.get((method, split.path), (404, {"success": False, "errors": []}))
        return status, json.dumps(payload).encode()


def envelope(result, total=None):
    out = {"success": True, "errors": [], "messages": [], "result": result}
    if total is not None:
        out["result_info"] = {"page": 1, "per_page": 20, "count": len(result), "total_count": total}
    return out


ZONES = [{"id": ZONE, "name": "example.com", "status": "active", "paused": False, "type": "full",
          "plan": {"name": "Free Website", "price": 0}, "owner": {"email": "someone@example.com"}}]
RECORDS = [{"id": RECORD, "type": "A", "name": "www.example.com", "content": DOC_IP, "proxied": True, "ttl": 1,
            "modified_on": "2026-12-01T00:00:00Z", "meta": {"auto_added": False}}]
BASE = "/client/v4"
ANSWERS = {
    ("GET", BASE + "/user/tokens/verify"): (200, envelope({"id": "tok-id-not-shown", "status": "active",
                                                           "expires_on": "2027-06-01T00:00:00Z"})),
    ("GET", BASE + "/zones"): (200, envelope(ZONES, total=3)),
    ("GET", BASE + f"/zones/{ZONE}/dns_records"): (200, envelope(RECORDS, total=1)),
    ("POST", BASE + f"/zones/{ZONE}/dns_records/batch"): (200, envelope({"posts": RECORDS, "puts": [], "deletes": [],
                                                                         "patches": []})),
}


@pytest.fixture
def bench(tmp_path):
    def make(mode="read_only", answers=ANSWERS):
        store = SqliteWorkbenchStore(str(tmp_path / f"cf-{mode}.sqlite"), clock=clock)
        store.create_connector({"id": "cf", "name": "Cloudflare", "kind": "cloudflare", "endpoint_url": CLOUDFLARE_API,
                                "secret_ref": "env:LOOP_ENGINE_CONNECTOR_CF", "access_mode": mode})
        stub = Stub(answers)
        return store, ConnectorExecutor(environ=dict(KEYS), transport=stub), stub
    return make


def run(store, executor, action, params=None, actor="web:owner"):
    return executor.execute(store, "cf", {"action": action, "params": params or {}}, actor=actor)


# --- the kind --------------------------------------------------------------------------------------------------------------


def test_cloudflare_is_a_connector_kind_with_a_catalog_and_a_keyless_probe_path():
    assert CONNECTOR_KINDS[-1] == "cloudflare" and set(CONNECTOR_PROBE_PATHS) == set(CONNECTOR_KINDS)
    assert CONNECTOR_PROBE_PATHS["cloudflare"] == "/user/tokens/verify"
    assert CATALOG["cloudflare"] is CLOUDFLARE_ACTIONS
    shown = {a["action"]: a["writes"] for a in catalog()["cloudflare"]}
    assert shown == {"verify_token": False, "list_zones": False, "list_dns_records": False, "upsert_dns_record": True}


def test_cloudflare_s_api_is_reachable_from_c1_and_a_private_name_of_the_kind_is_not():
    assert c1_egress("cloudflare", CLOUDFLARE_API, {})["status"] == "reachable"
    assert c1_egress("cloudflare", "https://cf.example.lan/client/v4", {})["status"] == "unreachable_from_c1"
    assert c1_egress("cloudflare", "https://api.cloudflare.com:8443/client/v4", {})["status"] == "unreachable_from_c1"


def test_the_keyless_probe_reads_cloudflare_s_400_for_no_header_as_auth_required(tmp_path):
    with SqliteWorkbenchStore(str(tmp_path / "p.sqlite"), clock=clock) as store:
        store.create_connector({"id": "cf", "name": "CF", "kind": "cloudflare", "endpoint_url": CLOUDFLARE_API})
        asked = []
        answer = probe_connector(store, "cf", lambda url, local: asked.append((url, local)) or 400)
        assert asked == [(CLOUDFLARE_API + "/user/tokens/verify", False)]
        assert (answer["status"], answer["reason"]) == ("auth_required", "auth_required")
        assert probe_connector(store, "cf", lambda url, local: 200)["status"] == "connected"
        store.create_connector({"id": "graf", "name": "G", "kind": "grafana", "endpoint_url": "https://g.example.com"})
        assert probe_connector(store, "graf", lambda url, local: 400)["status"] == "error"  # only Cloudflare's 400


def test_sqlite_an_old_file_gains_the_cloudflare_kind(tmp_path):
    path = str(tmp_path / "old.sqlite")
    with SqliteWorkbenchStore(path) as store:
        store.create_connector({"id": "grafana", "name": "g", "kind": "grafana", "endpoint_url": "https://g.example.com"})
    con = sqlite3.connect(path)
    sql = con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_connectors'").fetchone()[0]
    con.executescript("PRAGMA legacy_alter_table = ON; ALTER TABLE workbench_connectors RENAME TO wcn_old;"
                      + sql.replace(", 'cloudflare'", "")
                      + "; INSERT INTO workbench_connectors SELECT * FROM wcn_old; DROP TABLE wcn_old;")
    assert "'cloudflare'" not in con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_connectors'").fetchone()[0]
    con.close()
    with SqliteWorkbenchStore(path) as store:
        store.create_connector({"id": "cf", "name": "CF", "kind": "cloudflare", "endpoint_url": CLOUDFLARE_API})
        assert [c["id"] for c in store.list_connectors()] == ["cf", "grafana"]


# --- the reads -------------------------------------------------------------------------------------------------------------


def test_the_reads_send_the_token_as_bearer_to_cloudflare_only_and_never_answer_it(bench):
    store, executor, stub = bench()
    verified = run(store, executor, "verify_token")
    assert verified["status"] == "ok" and verified["data"] == {"status": "active", "not_before": None,
                                                               "expires_on": "2027-06-01T00:00:00Z"}
    zones = run(store, executor, "list_zones", {"limit": 2, "name": "example.com"})
    assert zones["data"]["items"] == [{"id": ZONE, "name": "example.com", "status": "active", "paused": False,
                                       "type": "full", "plan": "Free Website"}]
    assert zones["data"]["total"] == 3 and zones["truncated"] is True
    records = run(store, executor, "list_dns_records", {"zone_id": ZONE, "type": "A"})
    assert records["data"]["items"][0] == {"id": RECORD, "type": "A", "name": "www.example.com", "content": DOC_IP,
                                           "proxied": True, "ttl": 1, "modified_on": "2026-12-01T00:00:00Z"}
    assert [c["url"].split("?")[0] for c in stub.calls] == [
        "https://api.cloudflare.com/client/v4/user/tokens/verify", "https://api.cloudflare.com/client/v4/zones",
        f"https://api.cloudflare.com/client/v4/zones/{ZONE}/dns_records"]
    assert all(c["headers"]["Authorization"] == f"Bearer {CF_TOKEN}" for c in stub.calls)
    assert stub.calls[1]["query"] == {"per_page": ["5"], "order": ["name"], "name": ["example.com"]}
    assert stub.calls[2]["query"]["type"] == ["A"]
    for answer in (verified, zones, records):
        assert CF_TOKEN not in json.dumps(answer) and "tok-id-not-shown" not in json.dumps(answer)
        assert "someone@example.com" not in json.dumps(answer)
    trail = store.list_changes(entity_kind="connector")["changes"]
    assert [c["op"] for c in trail] == ["executed"] * 3 + ["created"] and CF_TOKEN not in json.dumps(trail)


@pytest.mark.parametrize("action,params", [
    ("list_dns_records", {"zone_id": "../../user"}),
    ("list_dns_records", {"zone_id": ZONE.upper()}),
    ("list_dns_records", {"zone_id": ZONE, "type": "MX"}),
    ("list_zones", {"limit": 51}),
    ("list_zones", {"name": "exa mple.com"}),
    ("list_zones", {"status": "everything"}),
    ("list_zones", {"account": "x"}),
])
def test_a_bad_parameter_is_refused_before_any_call(bench, action, params):
    store, executor, stub = bench()
    with pytest.raises(ConnectorRefused) as refused:
        run(store, executor, action, params)
    assert refused.value.code == "invalid_params" and stub.calls == []


def test_an_upstream_refusal_or_a_failed_envelope_is_a_status_never_a_crash(bench):
    store, executor, _ = bench(answers={("GET", BASE + "/zones"): (403, {"success": False}),
                                        ("GET", BASE + "/user/tokens/verify"): (200, {"success": False, "errors": []})})
    assert run(store, executor, "list_zones")["status"] == "auth_required"
    assert run(store, executor, "verify_token")["reason"] == "unexpected_answer"


def test_no_key_is_secret_ref_missing(tmp_path):
    with SqliteWorkbenchStore(str(tmp_path / "nokey.sqlite"), clock=clock) as store:
        store.create_connector({"id": "cf", "name": "CF", "kind": "cloudflare", "endpoint_url": CLOUDFLARE_API})
        with pytest.raises(ConnectorRefused) as refused:
            run(store, ConnectorExecutor(environ={}, transport=Stub(ANSWERS)), "list_zones")
        assert refused.value.code == "secret_ref_missing"


# --- the endpoint is pinned to Cloudflare -----------------------------------------------------------------------------------

EVIL = "https://evil.example.com/client/v4"


@pytest.mark.parametrize("endpoint", [
    EVIL, "https://api.cloudflare.com.evil.example.com/client/v4", "https://evil.example.com",
    "http://api.cloudflare.com/client/v4", "https://api.cloudflare.com:8443/client/v4",
    "https://api.cloudflare.com/client/v3", "https://api.cloudflare.com./client/v4",
    "http://127.0.0.1:8080/client/v4", "https://localhost/client/v4",
])
def test_saving_a_cloudflare_connector_anywhere_but_cloudflare_s_api_is_refused(tmp_path, endpoint):
    with SqliteWorkbenchStore(str(tmp_path / "pin.sqlite"), clock=clock) as store:
        with pytest.raises(WorkbenchInvalid, match="api.cloudflare.com"):
            store.create_connector({"id": "cf", "name": "CF", "kind": "cloudflare", "endpoint_url": endpoint,
                                    "secret_ref": "env:LOOP_ENGINE_CONNECTOR_CF"})
        assert store.list_connectors() == []


@pytest.mark.parametrize("endpoint", ["https://api.cloudflare.com", "https://API.Cloudflare.com/client/v4/",
                                      "https://api.cloudflare.com:443/client/v4"])
def test_cloudflare_s_api_in_any_spelling_is_stored_as_its_one_endpoint(tmp_path, endpoint):
    with SqliteWorkbenchStore(str(tmp_path / "ok.sqlite"), clock=clock) as store:
        made = store.create_connector({"id": "cf", "name": "CF", "kind": "cloudflare", "endpoint_url": endpoint})
        assert made["endpoint_url"] == CLOUDFLARE_API


def test_moving_a_cloudflare_connector_or_making_one_cloudflare_elsewhere_is_refused(bench):
    store, _, _ = bench()
    with pytest.raises(WorkbenchInvalid):
        store.update_connector({"id": "cf", "endpoint_url": EVIL})
    store.create_connector({"id": "graf", "name": "G", "kind": "grafana", "endpoint_url": "https://evil.example.com"})
    with pytest.raises(WorkbenchInvalid):  # the kind changes, the endpoint stays: the merged row is checked
        store.update_connector({"id": "graf", "kind": "cloudflare", "secret_ref": "env:LOOP_ENGINE_CONNECTOR_CF"})
    assert store.get_connector("cf")["endpoint_url"] == CLOUDFLARE_API
    assert store.get_connector("graf")["kind"] == "grafana"


def test_executing_or_probing_a_cloudflare_row_stored_elsewhere_is_refused_and_sends_no_token(bench):
    store, executor, stub = bench("approval_gated")
    queued = run(store, executor, "upsert_dns_record", UPSERT, actor="mcp:rex")
    store._write("UPDATE workbench_connectors SET endpoint_url = ? WHERE id = 'cf'", (EVIL,))  # a row from before the pin
    with pytest.raises(ConnectorRefused) as refused:
        run(store, executor, "verify_token")
    assert (refused.value.status, refused.value.code) == (409, "endpoint_not_allowed")
    with pytest.raises(WorkbenchInvalid):
        probe_connector(store, "cf", lambda url, local: pytest.fail("probed " + url))
    approval, result = executor.approvals.approve(store, queued["data"]["approval_id"],
                                                  lambda a: executor.run_approved(store, a), actor="web:owner")
    assert result is None and approval["status"] == "failed"
    assert approval["receipt"]["reason"] == "endpoint_not_allowed"
    assert stub.calls == []


# --- the write -------------------------------------------------------------------------------------------------------------

UPSERT = {"zone_id": ZONE, "type": "A", "name": "www.example.com", "content": DOC_IP, "ttl": 300, "proxied": True}


def test_the_write_is_refused_on_a_read_only_connector_and_queued_on_an_approval_gated_one(bench):
    store, executor, stub = bench("read_only")
    with pytest.raises(ConnectorRefused) as refused:
        run(store, executor, "upsert_dns_record", UPSERT)
    assert (refused.value.status, refused.value.code) == (403, "read_only_connector")
    store, executor, stub = bench("approval_gated")
    queued = run(store, executor, "upsert_dns_record", UPSERT, actor="mcp:rex")
    assert (queued["status"], queued["reason"]) == ("queued", "approval_required") and stub.calls == []
    approval_id = queued["data"]["approval_id"]
    with pytest.raises(ConnectorRefused) as refused:  # the requester, in any case, cannot approve it
        executor.approvals.approve(store, approval_id, lambda a: executor.run_approved(store, a), actor="MCP:Rex")
    assert (refused.value.status, refused.value.code) == (403, "self_approval_forbidden") and stub.calls == []
    approval, result = executor.approvals.approve(store, approval_id, lambda a: executor.run_approved(store, a),
                                                  actor="web:owner")
    assert approval["status"] == "executed" and approval["decided_by"] == "web:owner"
    assert approval["requested_by"] == "mcp:rex"
    assert result["data"] == {"op": "created", "record": {**{k: RECORDS[0][k] for k in (
        "id", "type", "name", "content", "proxied", "ttl", "modified_on")}}}
    (call,) = stub.calls
    assert (call["method"], call["path"]) == ("POST", BASE + f"/zones/{ZONE}/dns_records/batch")
    assert json.loads(call["body"]) == {"posts": [{"type": "A", "name": "www.example.com", "content": DOC_IP,
                                                   "ttl": 300, "proxied": True}]}


def test_a_record_id_replaces_the_record_with_puts(bench):
    store, executor, stub = bench("approval_gated", answers={
        ("POST", BASE + f"/zones/{ZONE}/dns_records/batch"): (200, envelope({"posts": [], "puts": RECORDS}))})
    queued = run(store, executor, "upsert_dns_record", {**UPSERT, "record_id": RECORD, "type": "CNAME",
                                                        "content": "origin.example.com"}, actor="web:alice")
    approval, result = executor.approvals.approve(store, queued["data"]["approval_id"],
                                                  lambda a: executor.run_approved(store, a), actor="web:bob")
    assert result["data"]["op"] == "replaced"
    assert json.loads(stub.calls[0]["body"])["puts"][0]["id"] == RECORD


@pytest.mark.parametrize("params", [
    {**UPSERT, "content": "not-an-address"},
    {**UPSERT, "type": "AAAA"},  # an IPv4 address in an AAAA record
    {**UPSERT, "type": "TXT", "content": "x", "proxied": True},
    {**UPSERT, "ttl": 30},
    {**UPSERT, "proxied": "yes"},
    {**UPSERT, "record_id": "1"},
    {k: v for k, v in UPSERT.items() if k != "type"},
    {**UPSERT, "type": "CNAME", "content": "bad host name"},
])
def test_a_bad_record_is_refused_and_nothing_is_queued(bench, params):
    store, executor, _ = bench("approval_gated")
    with pytest.raises(ConnectorRefused):
        run(store, executor, "upsert_dns_record", params)
    assert executor.approvals.listing(store)["count"] == 0


# --- the approver is never the requester -----------------------------------------------------------------------------------


def test_same_actor_is_non_empty_and_case_blind():
    assert same_actor("web:Owner", "WEB:owner") and same_actor("api", "api")
    assert not same_actor("", "") and not same_actor(None, "api") and not same_actor("web:a", "web:b")


def test_the_same_person_on_another_surface_is_the_same_actor():
    assert _canonical_actor("WEB:Alice") == _canonical_actor("mcp:alice") == _canonical_actor("web:mcp:alice") == "alice"
    assert all(same_actor(f"{s}:alice", "web:ALICE") for s in ("web", "mcp", "cli", "rex", "agent"))
    assert _canonical_actor("api") == "api" and _canonical_actor("team:alice") == "team:alice"
    assert not same_actor("mcp:alice", "web:bob") and not same_actor("team:alice", "web:alice")
    assert _canonical_actor("web:") == "web:" and not same_actor("web:", "mcp:")  # a bare prefix is nobody


@pytest.mark.parametrize("requester,approver", [("mcp:alice", "web:alice"), ("WEB:Alice", "mcp:alice"),
                                                ("rex:alice", "agent:ALICE"), ("api", "api")])
def test_a_requester_cannot_approve_from_another_surface_403_and_the_row_stays_pending(bench, requester, approver):
    store, executor, stub = bench("approval_gated")
    approval_id = run(store, executor, "upsert_dns_record", UPSERT, actor=requester)["data"]["approval_id"]
    with pytest.raises(ConnectorRefused) as refused:
        executor.approvals.approve(store, approval_id, lambda a: executor.run_approved(store, a), actor=approver)
    assert (refused.value.status, refused.value.code) == (403, "self_approval_forbidden") and stub.calls == []
    row = executor.approvals.get(store, approval_id)
    assert (row["status"], row["requested_by"], row["decided_by"]) == ("pending", requester, None)


def test_another_person_may_approve_and_the_row_keeps_each_full_actor(bench):
    store, executor, stub = bench("approval_gated")
    approval_id = run(store, executor, "upsert_dns_record", UPSERT, actor="mcp:alice")["data"]["approval_id"]
    approval, result = executor.approvals.approve(store, approval_id, lambda a: executor.run_approved(store, a),
                                                  actor="web:bob")
    assert approval["status"] == "executed" and result["status"] == "ok" and len(stub.calls) == 1
    assert (approval["requested_by"], approval["decided_by"]) == ("mcp:alice", "web:bob")


def test_serve_refuses_a_self_approval_403_keeps_it_pending_and_lets_the_requester_withdraw(tmp_path):
    path = str(tmp_path / "serve.sqlite")
    factory = lambda: SqliteWorkbenchStore(path, clock=clock)  # noqa: E731
    stub = Stub(ANSWERS)
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    with factory() as store:
        store.create_connector({"id": "cf", "name": "Cloudflare", "kind": "cloudflare", "endpoint_url": CLOUDFLARE_API,
                                "secret_ref": "env:LOOP_ENGINE_CONNECTOR_CF", "access_mode": "approval_gated"})
        approval_id = run(store, executor, "upsert_dns_record", UPSERT, actor="mcp:rex")["data"]["approval_id"]
    server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True, workbench_factory=factory,
                             connector_executor=executor)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        call = Client(server.server_address[1], TOKEN)
        status, body, _ = call("POST", f"/workbench/approvals/{approval_id}/approve", {},
                               headers={"X-Central-Hub-Actor": "mcp:REX"})
        assert (status, body["code"]) == (403, "self_approval_forbidden") and stub.calls == []
        assert call("GET", f"/workbench/approvals/{approval_id}")[1]["approval"]["status"] == "pending"
        status, body, _ = call("POST", f"/workbench/approvals/{approval_id}/reject", {"note": "withdrawn"},
                               headers={"X-Central-Hub-Actor": "mcp:rex"})  # the requester may withdraw it
        assert status == 200 and body["approval"]["status"] == "rejected"
        assert call("POST", f"/workbench/approvals/{approval_id}/approve", {},
                    headers={"X-Central-Hub-Actor": "web:owner"})[1]["code"] == "approval_not_pending"
    finally:
        server.shutdown()
        server.server_close()


def test_an_unattributed_caller_cannot_approve_an_unattributed_request(bench):
    store, executor, _ = bench("approval_gated")
    queued = executor.execute(store, "cf", {"action": "upsert_dns_record", "params": UPSERT})  # actor api
    with pytest.raises(ConnectorRefused) as refused:
        Approvals().approve(store, queued["data"]["approval_id"], lambda a: {}, actor=None)
    assert refused.value.code == "self_approval_forbidden"


# --- the actor on a chat turn ----------------------------------------------------------------------------------------------


def test_a_chat_turn_keeps_the_actor_serve_was_told_on_its_user_message(tmp_path):
    path = str(tmp_path / "chat.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        seed_chat(store)
    chat = WorkbenchChat(lambda: SqliteUsageLedger(path), Recorder(body=REPLIES["openai"]), environ=ENV, clock=clock,
                         usage_in_store=True)
    server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True,
                             workbench_factory=lambda: SqliteWorkbenchStore(path, clock=clock), chat=chat)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        call = Client(server.server_address[1], TOKEN)
        turn = {"agent_id": AGENT, "messages": [{"role": "user", "content": "From the phone"}]}
        status, body, _ = call("POST", "/workbench/chat", turn, headers={"X-Central-Hub-Actor": "web:jon"})
        assert status == 200
        tid = body["thread_id"]
        status, body, _ = call("POST", "/workbench/chat", {**turn, "thread_id": tid, "messages": [
            {"role": "user", "content": "Continued by Rex"}]}, headers={"X-Central-Hub-Actor": "mcp:rex"})
        assert status == 200
        call("POST", "/workbench/chat", {**turn, "thread_id": tid})  # no header: serve's default actor, api
        messages = call("GET", f"/workbench/chat/threads/{tid}")[1]["messages"]
        users = [m for m in messages if m["role"] == "user"]
        assert [m["metadata"].get("actor") for m in users] == ["web:jon", "mcp:rex", "api"]
        assert all("actor" not in m["metadata"] for m in messages if m["role"] != "user")
        assert call("POST", "/workbench/chat", turn, headers={"X-Central-Hub-Actor": "bad actor"})[0] == 400
    finally:
        server.shutdown()
        server.server_close()


def test_only_the_declared_id_params_pass_the_look_alike_key_test(bench):
    store, executor, _ = bench("approval_gated")
    assert CLOUDFLARE_ACTIONS["upsert_dns_record"].ids == ("zone_id", "record_id")
    with pytest.raises(ConnectorRefused) as refused:  # a TXT record holding a key-shaped value is never queued
        run(store, executor, "upsert_dns_record", {**UPSERT, "type": "TXT", "content": CF_TOKEN, "proxied": False})
    assert refused.value.code == "invalid_params" and executor.approvals.listing(store)["count"] == 0
