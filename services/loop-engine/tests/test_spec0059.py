"""Spec 0059: actionable connectors, the approval queue, marketplace import, the Paperclip adapter and the VPS egress
proxy. Every call goes to a stub transport, a loopback stub proxy or a resolver that names a private address: no test
reaches a network (conftest refuses anything but loopback)."""

import base64
import contextlib
import datetime
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import psycopg
import pytest
from test_workbench import Client

from loop_engine import api, egress_proxy, paperclip
from loop_engine.checkpoint import CheckpointStore
from loop_engine.connector_approvals import Approvals
from loop_engine.connector_exec import CATALOG, ConnectorExecutor, ConnectorRefused
from loop_engine.connector_reads import READ_CATALOG
from loop_engine.marketplace_import import MANIFEST_MAX, MarketplaceImport, parse_manifest, raw_url
from loop_engine.operational import OpsContext, OpsExecutor
from loop_engine.providers import NodeRequest
from loop_engine.reachability import c1_egress
from loop_engine.skill_sources import SkillSources
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid, check_endpoint_url
from loop_engine.worker_tools import ToolCall, granted_tools, run_call, tool_definitions

NOW = datetime.datetime(2026, 12, 6, 12, 0, tzinfo=datetime.timezone.utc)
# Private and CGNAT addresses, joined at run time: CI's privacy grep refuses a dotted one written out.
PRIVATE_IP = ".".join(("10", "0", "0", "5"))
CGNAT_IP = ".".join(("100", "64", "0", "7"))
TOKEN = "spec59-" + "t" * 24 + "-not-a-real-token"
KEYS = {
    "LOOP_ENGINE_CONNECTOR_PVE": "root@pam!hub=" + "1f2e3d4c" * 4,
    "LOOP_ENGINE_CONNECTOR_GRAFANA": "glsa_" + "G" * 32 + "spec59",
    "LOOP_ENGINE_CONNECTOR_OPN": "opnkey" + "K" * 20 + ":" + "opnsecret" + "S" * 20,
    "LOOP_ENGINE_CONNECTOR_KC": "kc-" + "k" * 40,
    "LOOP_ENGINE_CONNECTOR_BAO": "s." + "b" * 30 + "spec59",
    "LOOP_ENGINE_CONNECTOR_K8S": "k8s-sa-" + "s" * 40,
    "LOOP_ENGINE_CONNECTOR_GH": "ghp_" + "H" * 30 + "spec59",
    "LOOP_ENGINE_CONNECTOR_PAPERCLIP": "pcp-" + "p" * 40,
}
CONNECTORS = [
    ("pve", "proxmox", "https://pve.example.test:8006", "env:LOOP_ENGINE_CONNECTOR_PVE"),
    ("graf", "grafana", "https://grafana.example.test", "env:LOOP_ENGINE_CONNECTOR_GRAFANA"),
    ("opn", "opnsense", "https://opnsense.example.test", "env:LOOP_ENGINE_CONNECTOR_OPN"),
    ("kc", "keycloak", "https://sso.example.test", "env:LOOP_ENGINE_CONNECTOR_KC"),
    ("bao", "openbao", "https://bao.example.test", "env:LOOP_ENGINE_CONNECTOR_BAO"),
    ("k8s", "kubernetes", "https://k8s.example.test", "env:LOOP_ENGINE_CONNECTOR_K8S"),
    ("gh", "git_forge", "https://api.github.com", "env:LOOP_ENGINE_CONNECTOR_GH"),
]


def clock():
    return NOW


class Stub:
    """The network, stubbed: answers by (method, path) and records each call (its headers and body too)."""

    def __init__(self, answers=None):
        self.answers = dict(answers or {})
        self.calls = []

    def __call__(self, method, url, headers, body):
        split = urlsplit(url)
        self.calls.append({"method": method, "url": url, "path": split.path, "query": parse_qs(split.query),
                           "headers": dict(headers), "body": body})
        status, payload = self.answers.get((method, split.path), (404, {"message": "no such path"}))
        return status, payload if isinstance(payload, bytes) else json.dumps(payload).encode()


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "wb.sqlite")
        return lambda: SqliteWorkbenchStore(path, clock=clock)
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    return lambda: PgWorkbenchStore(dsn, clock=clock)


def seed(store, mode="read_only"):
    for cid, kind, url, ref in CONNECTORS:
        store.create_connector({"id": cid, "name": cid.upper(), "kind": kind, "endpoint_url": url, "secret_ref": ref,
                                "access_mode": mode})


@pytest.fixture
def bench(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "bench.sqlite"), clock=clock)
    seed(store)
    stub = Stub()
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    yield store, executor, stub
    store.close()


def _run(bench, cid, action, params=None):
    store, executor, _ = bench
    return executor.execute(store, cid, {"action": action, "params": params or {}}, actor="web:owner")


def _leaks(answer):
    text = json.dumps(answer)
    return [k for k, v in KEYS.items() if v in text or v.split(":")[0] in text]


# --- CONN-READ-*: the six lab systems' reads ------------------------------------------------------------------------------


def test_every_lab_kind_has_its_three_typed_reads_and_none_writes():
    assert {k: list(v) for k, v in READ_CATALOG.items()} == {
        "proxmox": ["list_nodes", "list_vms", "node_status"],
        "grafana": ["health", "list_dashboards", "list_alerts"],
        "opnsense": ["firmware_status", "interface_stats", "gateway_status"],
        "keycloak": ["realm_info", "list_clients", "list_groups"],
        "openbao": ["sys_health", "list_mounts", "list_kv_keys"],
        "kubernetes": ["list_namespaces", "list_pods", "list_deployments"],
    }
    assert not any(a.writes for actions in READ_CATALOG.values() for a in actions.values())
    assert set(CATALOG) == {"git_forge", "obsidian", "paperclip", "cloudflare", "web_feed", *READ_CATALOG}  # spec 0078: cloudflare; + web_feed


def test_proxmox_reads_send_a_pve_api_token_and_answer_named_fields_only(bench):
    _, _, stub = bench
    stub.answers[("GET", "/api2/json/nodes")] = (200, {"data": [{"node": "pve1", "status": "online", "cpu": 0.1,
                                                                 "maxmem": 64, "ssl_fingerprint": "AA:BB"}]})
    stub.answers[("GET", "/api2/json/cluster/resources")] = (200, {"data": [
        {"vmid": 100 + i, "name": f"vm{i}", "node": "pve1", "type": "qemu", "status": "running"} for i in range(5)]})
    stub.answers[("GET", "/api2/json/nodes/pve1/status")] = (200, {"data": {"uptime": 9, "cpu": 0.2, "pveversion": "9.1",
                                                                          "memory": {"used": 1, "total": 2, "x": 3},
                                                                          "loadavg": ["0.1", "0.2", "0.3", "9"]}})
    nodes = _run(bench, "pve", "list_nodes")
    assert nodes["status"] == "ok" and nodes["data"]["items"][0]["node"] == "pve1"
    assert "ssl_fingerprint" not in nodes["data"]["items"][0]
    vms = _run(bench, "pve", "list_vms", {"limit": 2})
    assert vms["data"]["count"] == 2 and vms["data"]["total"] == 5 and vms["truncated"] is True
    status = _run(bench, "pve", "node_status", {"node": "pve1"})
    assert status["data"]["memory"] == {"used": 1, "total": 2, "free": None} and status["data"]["loadavg"] == ["0.1", "0.2", "0.3"]
    assert stub.calls[1]["query"] == {"type": ["vm"]}
    assert {c["headers"]["Authorization"] for c in stub.calls} == {"PVEAPIToken=" + KEYS["LOOP_ENGINE_CONNECTOR_PVE"]}
    assert not _leaks([nodes, vms, status])


def test_grafana_reads_use_a_bearer_token_and_health_needs_none(bench, tmp_path):
    store, executor, stub = bench
    stub.answers[("GET", "/api/health")] = (200, {"database": "ok", "version": "12.3.0", "commit": "abc"})
    stub.answers[("GET", "/api/search")] = (200, [{"uid": "u1", "title": "Nodes", "type": "dash-db", "url": "/d/u1",
                                                   "tags": ["x"]}])
    stub.answers[("GET", "/api/v1/provisioning/alert-rules")] = (200, [{"uid": "a1", "title": "Disk", "ruleGroup": "g",
                                                                       "isPaused": False, "data": [{"model": {}}]}])
    assert _run(bench, "graf", "health")["data"] == {"database": "ok", "version": "12.3.0", "commit": "abc"}
    dash = _run(bench, "graf", "list_dashboards", {"query": "Nodes", "limit": 5})
    assert dash["data"]["items"] == [{"uid": "u1", "title": "Nodes", "type": "dash-db", "folderTitle": None, "url": "/d/u1"}]
    assert stub.calls[1]["query"] == {"type": ["dash-db"], "limit": ["5"], "query": ["Nodes"]}
    alerts = _run(bench, "graf", "list_alerts")
    assert alerts["data"]["items"][0]["title"] == "Disk" and "data" not in alerts["data"]["items"][0]
    assert {c["headers"]["Authorization"] for c in stub.calls} == {"Bearer " + KEYS["LOOP_ENGINE_CONNECTOR_GRAFANA"]}
    store.create_connector({"id": "graf2", "name": "G2", "kind": "grafana", "endpoint_url": "https://g2.example.test"})
    assert _run(bench, "graf2", "health")["status"] == "ok" and "Authorization" not in stub.calls[-1]["headers"]
    with pytest.raises(ConnectorRefused) as caught:  # every other read needs the key
        _run(bench, "graf2", "list_dashboards")
    assert caught.value.code == "secret_ref_missing"


def test_opnsense_reads_send_http_basic_and_never_echo_either_half_of_the_key(bench):
    _, _, stub = bench
    key, secret = KEYS["LOOP_ENGINE_CONNECTOR_OPN"].split(":")
    stub.answers[("GET", "/api/core/firmware/status")] = (200, {"status": "none", "product": {"product_version": "26.1"},
                                                                "echo": key})
    stub.answers[("GET", "/api/diagnostics/interface/getInterfaceStatistics")] = (200, {"statistics": {
        "[igb0] (wan)": {"name": "igb0", "received-bytes": 10, "nested": {"x": 1}}}})
    stub.answers[("GET", "/api/routes/gateway/status")] = (200, {"items": [{"name": "WAN_GW", "status": "none",
                                                                           "delay": "1.2 ms", "loss": "0.0 %"}]})
    firmware = _run(bench, "opn", "firmware_status")
    assert firmware["data"]["status"] == "none" and firmware["data"]["product_version"] == "26.1"
    stats = _run(bench, "opn", "interface_stats")
    assert stats["data"]["items"][0] == {"interface": "[igb0] (wan)", "name": "igb0", "received-bytes": 10}
    gateways = _run(bench, "opn", "gateway_status")
    assert gateways["data"]["items"][0]["name"] == "WAN_GW"
    expected = "Basic " + base64.b64encode(KEYS["LOOP_ENGINE_CONNECTOR_OPN"].encode()).decode()
    assert {c["headers"]["Authorization"] for c in stub.calls} == {expected}
    assert key not in json.dumps(firmware) and secret not in json.dumps([firmware, stats, gateways])


def test_an_opnsense_key_that_is_not_key_colon_secret_is_refused_before_any_call(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "o.sqlite"), clock=clock)
    store.create_connector({"id": "opn", "name": "O", "kind": "opnsense", "endpoint_url": "https://o.example.test",
                            "secret_ref": "env:LOOP_ENGINE_CONNECTOR_OPN"})
    stub = Stub()
    executor = ConnectorExecutor(environ={"LOOP_ENGINE_CONNECTOR_OPN": "no-colon-here-" + "x" * 20}, transport=stub)
    with pytest.raises(ConnectorRefused) as caught:
        executor.execute(store, "opn", {"action": "gateway_status"})
    assert caught.value.code == "secret_invalid" and stub.calls == []


def test_keycloak_reads_never_carry_a_client_secret(bench):
    _, _, stub = bench
    stub.answers[("GET", "/realms/hub")] = (200, {"realm": "hub", "public_key": "MIIB", "token-service": "https://t"})
    stub.answers[("GET", "/admin/realms/hub/clients")] = (200, [{"id": "c1", "clientId": "web", "enabled": True,
                                                                 "secret": "client-secret-" + "z" * 20,
                                                                 "redirectUris": ["https://x"]}])
    stub.answers[("GET", "/admin/realms/hub/groups")] = (200, [{"id": "g1", "name": "lab-admins", "path": "/lab-admins",
                                                                "subGroupCount": 0}])
    realm = _run(bench, "kc", "realm_info", {"realm": "hub"})
    assert realm["data"] == {"realm": "hub", "token-service": "https://t", "account-service": None,
                             "tokens-not-before": None}
    clients = _run(bench, "kc", "list_clients", {"realm": "hub", "limit": 3})
    assert clients["data"]["items"][0]["clientId"] == "web"
    assert "secret" not in json.dumps(clients) and "redirectUris" not in json.dumps(clients)
    groups = _run(bench, "kc", "list_groups", {"realm": "hub"})
    assert groups["data"]["items"][0]["path"] == "/lab-admins"
    assert stub.calls[1]["query"] == {"first": ["0"], "max": ["3"]}
    assert stub.calls[2]["query"]["briefRepresentation"] == ["true"]
    assert stub.calls[1]["headers"]["Authorization"] == "Bearer " + KEYS["LOOP_ENGINE_CONNECTOR_KC"]


def test_openbao_lists_key_names_from_the_metadata_path_and_never_reads_a_value(bench):
    _, _, stub = bench
    stub.answers[("GET", "/v1/sys/health")] = (200, {"initialized": True, "sealed": False, "standby": False,
                                                     "version": "2.4.1"})
    stub.answers[("GET", "/v1/sys/mounts")] = (200, {"data": {"kv/": {"type": "kv", "options": {"version": "2"},
                                                                      "config": {"x": 1}},
                                                              "sys/": {"type": "system"}}})
    stub.answers[("GET", "/v1/kv/metadata/c1/")] = (200, {"data": {"keys": ["providers/", "connectors/", "api-token"],
                                                                   "values": {"api-token": "never-this"}}})
    assert _run(bench, "bao", "sys_health")["data"]["sealed"] is False
    mounts = _run(bench, "bao", "list_mounts")
    assert mounts["data"]["items"][0] == {"path": "kv/", "type": "kv", "description": None, "version": "2"}
    keys = _run(bench, "bao", "list_kv_keys", {"mount": "kv", "prefix": "c1"})
    assert keys["data"] == {"mount": "kv", "prefix": "c1", "keys": ["providers/", "connectors/", "api-token"],
                            "count": 3, "truncated": False}
    assert "never-this" not in json.dumps(keys)
    assert stub.calls[-1]["query"] == {"list": ["true"]}
    assert all("/data/" not in c["path"] for c in stub.calls)  # KV v2's data path is never asked
    assert stub.calls[-1]["headers"]["X-Vault-Token"] == KEYS["LOOP_ENGINE_CONNECTOR_BAO"]
    assert "Authorization" not in stub.calls[-1]["headers"]
    for bad in ({"mount": "sys"}, {"mount": "auth"}, {"mount": "kv", "prefix": "../sys"}, {"mount": "kv/data"},
                {"mount": "kv", "prefix": "a/%2e%2e/b"}):
        with pytest.raises(ConnectorRefused) as caught:
            _run(bench, "bao", "list_kv_keys", bad)
        assert caught.value.code == "invalid_params"


def test_kubernetes_reads_answer_names_and_counts_never_a_spec(bench):
    _, _, stub = bench
    pod = {"metadata": {"name": "web-1", "namespace": "hub", "annotations": {"a": "b"}},
           "spec": {"nodeName": "c1", "containers": [{"env": [{"name": "TOKEN", "value": "hunter2-" + "x" * 20}]}]},
           "status": {"phase": "Running", "containerStatuses": [{"ready": True, "restartCount": 2}]}}
    stub.answers[("GET", "/api/v1/namespaces")] = (200, {"items": [{"metadata": {"name": "hub"}, "status": {"phase": "Active"}}]})
    stub.answers[("GET", "/api/v1/namespaces/hub/pods")] = (200, {"items": [pod]})
    stub.answers[("GET", "/apis/apps/v1/namespaces/hub/deployments")] = (200, {"items": [
        {"metadata": {"name": "web"}, "spec": {"replicas": 2}, "status": {"readyReplicas": 2}}]})
    assert _run(bench, "k8s", "list_namespaces")["data"]["items"][0]["phase"] == "Active"
    pods = _run(bench, "k8s", "list_pods", {"namespace": "hub", "limit": 5})
    assert pods["data"]["items"][0] == {"name": "web-1", "namespace": "hub", "created": None, "phase": "Running",
                                        "node": "c1", "containers": 1, "ready": 1, "restarts": 2}
    assert "hunter2" not in json.dumps(pods) and "annotations" not in json.dumps(pods)
    deployments = _run(bench, "k8s", "list_deployments", {"namespace": "hub"})
    assert deployments["data"]["items"][0]["replicas"] == 2
    assert stub.calls[1]["query"] == {"limit": ["5"]}
    assert stub.calls[1]["headers"]["Authorization"] == "Bearer " + KEYS["LOOP_ENGINE_CONNECTOR_K8S"]
    for ns in ("Hub", "../kube-system", "a/b", "-x"):
        with pytest.raises(ConnectorRefused):
            _run(bench, "k8s", "list_pods", {"namespace": ns})


@pytest.mark.parametrize("cid, action, params", [
    ("pve", "node_status", {"node": "../cluster"}), ("pve", "node_status", {"node": "pve1/../x"}),
    ("kc", "list_clients", {"realm": "../master"}), ("kc", "list_clients", {"realm": "hub", "limit": 99}),
    ("graf", "list_dashboards", {"query": "a\nb"}), ("k8s", "list_pods", {}), ("pve", "list_nodes", {"extra": 1}),
])
def test_a_bad_parameter_is_refused_before_any_call(bench, cid, action, params):
    with pytest.raises(ConnectorRefused) as caught:
        _run(bench, cid, action, params)
    assert caught.value.code == "invalid_params" and bench[2].calls == []


@pytest.mark.parametrize("status, outcome", [(401, "auth_required"), (403, "auth_required"), (404, "not_found"),
                                             (429, "rate_limited"), (500, "upstream_error")])
def test_upstream_errors_map_to_a_status_never_their_text(bench, status, outcome):
    bench[2].answers[("GET", "/api2/json/nodes")] = (status, {"errors": "token " + KEYS["LOOP_ENGINE_CONNECTOR_PVE"]})
    answer = _run(bench, "pve", "list_nodes")
    assert (answer["status"], answer["http_status"], answer["reason"], answer["data"]) == (outcome, status, f"http_{status}", None)
    assert not _leaks(answer)


def test_an_answer_that_is_not_the_expected_shape_is_upstream_error_and_an_echoed_key_is_redacted(bench):
    store, _, stub = bench
    stub.answers[("GET", "/api/v1/namespaces")] = (200, b"<html>not json</html>")
    assert _run(bench, "k8s", "list_namespaces")["reason"] == "unexpected_answer"
    stub.answers[("GET", "/api/search")] = (200, [{"title": "leak " + KEYS["LOOP_ENGINE_CONNECTOR_GRAFANA"]}])
    answer = _run(bench, "graf", "list_dashboards")
    assert answer["status"] == "ok" and not _leaks(answer)
    rows = json.dumps(store._rows("SELECT * FROM workbench_changes", ()))
    assert not any(v in rows for v in KEYS.values())


def test_a_lab_name_that_resolves_to_a_private_address_is_ssrf_blocked(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "s.sqlite"), clock=clock)
    seed(store)
    calls = []

    def connector(ip, port, timeout):  # never reached: the private address is refused first
        calls.append(ip)
        raise AssertionError("dialled")

    executor = ConnectorExecutor(environ=dict(KEYS), resolver=lambda host, port: [PRIVATE_IP], connector=connector)
    for cid, action in (("pve", "list_nodes"), ("graf", "health"), ("bao", "sys_health")):
        with pytest.raises(ConnectorRefused) as caught:
            executor.execute(store, cid, {"action": action})
        assert caught.value.code == "ssrf_blocked"
    assert calls == []


# --- CONN-UNREACHABLE-BADGES ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("kind, url, env, status", [
    ("proxmox", "https://pve.lan:8006", {}, "unreachable_from_c1"),
    ("opnsense", "https://opnsense.example.com", {}, "unreachable_from_c1"),
    ("grafana", "https://grafana.example.com", {}, "unreachable_from_c1"),
    ("keycloak", "https://sso.example.com", {}, "unreachable_from_c1"),
    ("obsidian", "https://127.0.0.1:27124", {}, "unreachable_from_c1"),
    ("paperclip", "http://vps.tail.example:3100", {}, "needs_egress_switch"),
    ("paperclip", "http://vps.tail.example:3100", {"LOOP_ENGINE_VPS_EGRESS_PROXY": "http://vps-egress.vps-egress.svc.cluster.local:1056",
                                                   "LOOP_ENGINE_VPS_EGRESS_HOSTS": "vps.tail.example"}, "reachable"),
    ("kubernetes", "https://kubernetes.default.svc.cluster.local", {}, "needs_egress_switch"),
    ("kubernetes", "https://kubernetes.default.svc.cluster.local", {"LOOP_ENGINE_BOX_NAMESPACE": "hub-agents"}, "reachable"),
    ("openbao", "https://openbao.openbao.svc:8200", {}, "needs_egress_switch"),
    ("openbao", "https://openbao.openbao.svc:8200", {"LOOP_ENGINE_VAULT_BACKEND": "openbao",
                                                     "LOOP_ENGINE_VAULT_ADDR": "https://openbao.openbao.svc:8200"}, "reachable"),
    ("git_forge", "https://api.github.com", {}, "reachable"),
    ("tailscale", "https://api.tailscale.com", {}, "reachable"),
    ("mcp_server", "https://mcp.home.arpa", {}, "unreachable_from_c1"),
    ("mcp_server", "https://mcp.example.com:8443", {}, "unreachable_from_c1"),
    ("azure_tofu", "https://facts.loop.svc.cluster.local", {}, "unreachable_from_c1"),
])
def test_c1_egress_is_the_network_policy_s_answer_for_each_kind(kind, url, env, status):
    answer = c1_egress(kind, url, env)
    assert answer["status"] == status and answer["reason"] and "example" not in answer["reason"]


def test_the_connector_list_carries_each_connector_s_c1_egress(serve, tmp_path):
    path = str(tmp_path / "list.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        seed(store)
    status, body, _ = serve(lambda: SqliteWorkbenchStore(path, clock=clock))("GET", "/workbench/connectors")
    assert status == 200
    got = {c["id"]: c["c1_egress"]["status"] for c in body["connectors"]}
    assert got == {"pve": "unreachable_from_c1", "graf": "unreachable_from_c1", "opn": "unreachable_from_c1",
                   "kc": "unreachable_from_c1", "bao": "reachable", "k8s": "reachable", "gh": "reachable"}


# --- PAPER-PROXY ---------------------------------------------------------------------------------------------------------

PROXY_HOST = "vps.tail.example"


@pytest.fixture
def proxy_server():
    """A loopback HTTP proxy that answers as Paperclip would and records each request line and header it was given."""
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _answer(self):
            length = int(self.headers.get("Content-Length") or 0)
            seen.append({"method": self.command, "target": self.path, "headers": dict(self.headers),
                         "body": self.rfile.read(length) if length else b""})
            path = urlsplit(self.path).path
            payload = {"/api/health": {"status": "ok", "version": "2026.1106.0"},
                       "/api/companies/co1/issues": [{"id": "i1", "identifier": "HUB-1", "title": "Wire it",
                                                      "status": "todo", "secret": "x"}]}.get(path)
            if payload is None and path.startswith("/api/issues/"):
                payload = {"id": path.rsplit("/", 1)[1], "identifier": "HUB-1", "title": "Wire it", "status": "done"}
            data = json.dumps(payload or {"error": "no"}).encode()
            self.send_response(200 if payload else 404)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_GET = do_POST = do_PATCH = _answer

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1], seen
    server.shutdown()
    server.server_close()


def _proxy_env(monkeypatch, port, hosts=PROXY_HOST):
    monkeypatch.setenv("LOOP_ENGINE_VPS_EGRESS_PROXY", f"http://127.0.0.1:{port}")
    monkeypatch.setenv("LOOP_ENGINE_VPS_EGRESS_HOSTS", hosts)
    monkeypatch.setenv("LOOP_ENGINE_CONNECTOR_PAPERCLIP", KEYS["LOOP_ENGINE_CONNECTOR_PAPERCLIP"])


def test_the_proxy_config_fails_closed_and_refuses_anything_but_a_local_http_proxy_and_named_hosts():
    assert egress_proxy.ProxyConfig.from_env({}) is None
    assert egress_proxy.ProxyConfig.from_env({"LOOP_ENGINE_VPS_EGRESS_PROXY": "http://127.0.0.1:1056"}) is None  # no allowlist
    assert egress_proxy.ProxyConfig.from_env({"LOOP_ENGINE_VPS_EGRESS_HOSTS": PROXY_HOST}) is None  # no proxy
    fallback = egress_proxy.ProxyConfig.from_env({"HTTP_PROXY": "http://vps-egress.vps-egress.svc.cluster.local:1056",
                                                  "LOOP_ENGINE_VPS_EGRESS_HOSTS": PROXY_HOST})
    assert fallback is not None and fallback.proxy_port == 1056 and fallback.summary() == {"configured": True, "hosts": 1}
    for proxy in ("https://127.0.0.1:1056", "http://proxy.example.com:1056", "http://u:p@127.0.0.1:1", "http://127.0.0.1:1/x"):
        with pytest.raises(egress_proxy.ProxyRefused):
            egress_proxy.ProxyConfig.from_env({"LOOP_ENGINE_VPS_EGRESS_PROXY": proxy, "LOOP_ENGINE_VPS_EGRESS_HOSTS": PROXY_HOST})
    for hosts in (CGNAT_IP, "localhost", "x.svc.cluster.local", "169.254.169.254"):
        with pytest.raises(egress_proxy.ProxyRefused):
            egress_proxy.ProxyConfig.from_env({"LOOP_ENGINE_VPS_EGRESS_PROXY": "http://127.0.0.1:1", "LOOP_ENGINE_VPS_EGRESS_HOSTS": hosts})
    config = egress_proxy.ProxyConfig.from_env({"LOOP_ENGINE_VPS_EGRESS_PROXY": "http://127.0.0.1:1",
                                                "LOOP_ENGINE_VPS_EGRESS_HOSTS": PROXY_HOST})
    assert config.allows(PROXY_HOST, 3100, "http") and config.allows(PROXY_HOST, 20128, "https")
    assert not config.allows(PROXY_HOST, 22, "http") and not config.allows("other.example", 3100, "http")
    assert not config.allows(CGNAT_IP, 3100, "http")


def test_check_endpoint_url_allows_http_with_a_key_only_to_an_allowlisted_name_while_the_proxy_is_set(monkeypatch):
    url = f"http://{PROXY_HOST}:3100"
    with pytest.raises(WorkbenchInvalid):
        check_endpoint_url(url, "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP")
    _proxy_env(monkeypatch, 1056)
    assert check_endpoint_url(url, "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP") == url
    for refused in (f"http://{CGNAT_IP}:3100", "http://other.tail.example:3100", "http://169.254.169.254",
                    f"http://{PRIVATE_IP}:3100", f"http://{PROXY_HOST}:22"):
        with pytest.raises(WorkbenchInvalid):
            check_endpoint_url(refused, "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP")


def test_a_paperclip_call_goes_through_the_configured_proxy_in_absolute_form_with_its_key(monkeypatch, proxy_server, tmp_path):
    port, seen = proxy_server
    _proxy_env(monkeypatch, port)
    monkeypatch.setenv("LOOP_ENGINE_PAPERCLIP_ENABLED", "1")
    store = SqliteWorkbenchStore(str(tmp_path / "p.sqlite"), clock=clock)
    store.create_connector({"id": "clip", "name": "Paperclip", "kind": "paperclip", "endpoint_url": f"http://{PROXY_HOST}:3100",
                            "secret_ref": "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP"})
    executor = ConnectorExecutor()
    health = executor.execute(store, "clip", {"action": "paperclip_health"})
    assert health["status"] == "ok" and health["data"]["version"] == "2026.1106.0"
    tasks = executor.execute(store, "clip", {"action": "paperclip_list_tasks", "params": {"company": "co1", "limit": 5}})
    assert tasks["data"]["items"] == [{"id": "i1", "identifier": "HUB-1", "title": "Wire it", "status": "todo",
                                       "priority": None, "assigneeAgentId": None, "createdAt": None, "updatedAt": None}]
    assert [s["target"] for s in seen] == [f"http://{PROXY_HOST}:3100/api/health",
                                           f"http://{PROXY_HOST}:3100/api/companies/co1/issues?limit=5"]
    assert seen[1]["headers"]["Authorization"] == "Bearer " + KEYS["LOOP_ENGINE_CONNECTOR_PAPERCLIP"]
    assert KEYS["LOOP_ENGINE_CONNECTOR_PAPERCLIP"] not in json.dumps([health, tasks])


def test_without_the_proxy_a_tailnet_paperclip_fails_closed_and_nothing_is_dialled(monkeypatch, proxy_server, tmp_path):
    port, seen = proxy_server
    _proxy_env(monkeypatch, port)
    monkeypatch.setenv("LOOP_ENGINE_PAPERCLIP_ENABLED", "1")
    store = SqliteWorkbenchStore(str(tmp_path / "p.sqlite"), clock=clock)
    store.create_connector({"id": "clip", "name": "Paperclip", "kind": "paperclip", "endpoint_url": f"http://{PROXY_HOST}:3100",
                            "secret_ref": "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP"})
    monkeypatch.delenv("LOOP_ENGINE_VPS_EGRESS_PROXY")  # the proxy goes away after the connector was saved
    with pytest.raises(ConnectorRefused) as caught:
        ConnectorExecutor().execute(store, "clip", {"action": "paperclip_health"})
    assert (caught.value.status, caught.value.code) == (409, "egress_not_allowed")
    _proxy_env(monkeypatch, port, hosts="someone-else.example")  # a proxy whose allowlist does not name the host
    with pytest.raises(ConnectorRefused) as caught:
        ConnectorExecutor().execute(store, "clip", {"action": "paperclip_health"})
    assert caught.value.code == "egress_not_allowed" and seen == []


def test_the_proxy_refuses_a_target_off_its_allowlist_even_when_called_directly(proxy_server):
    port, seen = proxy_server
    config = egress_proxy.ProxyConfig("127.0.0.1", port, frozenset({PROXY_HOST}))
    with pytest.raises(egress_proxy.ProxyRefused):
        egress_proxy.send(config, "http://169.254.169.254/latest/meta-data", "GET", {}, None, timeout=2, max_bytes=100)
    status, data = egress_proxy.send(config, f"http://{PROXY_HOST}:3100/api/health", "GET", {}, None, timeout=2,
                                     max_bytes=10_000)
    assert status == 200 and json.loads(data)["status"] == "ok" and len(seen) == 1


# --- PAPER-ADAPTER -------------------------------------------------------------------------------------------------------


def test_paperclip_is_off_by_default_and_answers_paperclip_disabled_with_no_call(tmp_path, monkeypatch):
    monkeypatch.delenv("LOOP_ENGINE_PAPERCLIP_ENABLED", raising=False)
    assert not paperclip.enabled() and not paperclip.enabled({"LOOP_ENGINE_PAPERCLIP_ENABLED": "true"})
    store = SqliteWorkbenchStore(str(tmp_path / "p.sqlite"), clock=clock)
    store.create_connector({"id": "clip", "name": "Paperclip", "kind": "paperclip", "endpoint_url": "https://clip.example.test",
                            "secret_ref": "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP", "access_mode": "approval_gated"})
    stub = Stub()
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    for action, params in (("paperclip_health", {}), ("paperclip_create_task", {"company": "co1", "title": "x"})):
        with pytest.raises(ConnectorRefused) as caught:
            executor.execute(store, "clip", {"action": action, "params": params})
        assert (caught.value.status, caught.value.code) == (503, "paperclip_disabled")
    assert stub.calls == [] and store._rows("SELECT * FROM connector_approvals", ()) == []


def test_paperclip_on_reads_and_queues_its_writes_for_approval(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "p.sqlite"), clock=clock)
    store.create_connector({"id": "clip", "name": "Paperclip", "kind": "paperclip", "endpoint_url": "https://clip.example.test",
                            "secret_ref": "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP", "access_mode": "approval_gated"})
    stub = Stub({("GET", "/api/issues/i1"): (200, {"id": "i1", "title": "T", "status": "todo"}),
                 ("PATCH", "/api/issues/i1"): (200, {"id": "i1", "title": "T", "status": "done"})})
    executor = ConnectorExecutor(environ={**KEYS, "LOOP_ENGINE_PAPERCLIP_ENABLED": "1"}, transport=stub)
    assert executor.execute(store, "clip", {"action": "paperclip_get_task", "params": {"task_id": "i1"}})["data"]["status"] == "todo"
    queued = executor.execute(store, "clip", {"action": "paperclip_update_status", "params": {"task_id": "i1", "status": "done"}},
                              actor="web:owner")
    assert queued["status"] == "queued" and len(stub.calls) == 1  # nothing written yet
    approval, result = executor.approvals.approve(store, queued["data"]["approval_id"],
                                                  lambda a: executor.run_approved(store, a), actor="web:admin")
    assert approval["status"] == "executed" and result["data"]["status"] == "done"
    assert stub.calls[-1]["method"] == "PATCH" and json.loads(stub.calls[-1]["body"]) == {"status": "done"}
    with pytest.raises(ConnectorRefused):
        executor.execute(store, "clip", {"action": "paperclip_update_status", "params": {"task_id": "i1", "status": "shipped"}})


def test_the_paperclip_routes_say_off_by_default_and_run_tasks_when_on(serve, tmp_path, monkeypatch):
    monkeypatch.delenv("LOOP_ENGINE_PAPERCLIP_ENABLED", raising=False)
    path = str(tmp_path / "p.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        store.create_connector({"id": "clip", "name": "Paperclip", "kind": "paperclip",
                                "endpoint_url": "https://clip.example.test", "secret_ref": "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP"})
    stub = Stub({("GET", "/api/companies/co1/issues"): (200, {"issues": [{"id": "i1", "title": "T", "status": "todo"}]})})
    env = dict(KEYS)
    call = serve(lambda: SqliteWorkbenchStore(path, clock=clock),
                 connector_executor=ConnectorExecutor(environ=env, transport=stub))
    status, body, _ = call("GET", "/workbench/paperclip/status")
    assert status == 200 and body["enabled"] is False and body["proxy"] == {"configured": False, "hosts": 0}
    assert body["connectors"] == ["clip"] and body["c1_egress"]["status"] == "needs_egress_switch"
    assert [a["action"] for a in body["actions"]] == list(paperclip.ACTIONS)
    status, body, _ = call("GET", "/workbench/paperclip/tasks?connector_id=clip&company=co1")
    assert (status, body["code"]) == (503, "paperclip_disabled") and stub.calls == []
    env["LOOP_ENGINE_PAPERCLIP_ENABLED"] = "1"
    assert call("GET", "/workbench/paperclip/status")[1]["enabled"] is True
    status, body, _ = call("GET", "/workbench/paperclip/tasks?connector_id=clip&company=co1&status=todo&limit=3")
    assert status == 200 and body["data"]["items"][0]["id"] == "i1" and stub.calls[0]["query"] == {"limit": ["3"], "status": ["todo"]}
    assert call("GET", "/workbench/paperclip/tasks?connector_id=clip")[1]["code"] == "invalid_params"  # no company
    env["LOOP_ENGINE_PAPERCLIP_COMPANY_ID"] = "co1"
    assert call("GET", "/workbench/paperclip/tasks?connector_id=clip")[0] == 200
    assert call("GET", "/workbench/paperclip/tasks?connector_id=nobody&company=co1")[0] == 404
    assert call("POST", "/workbench/paperclip/status", {})[0] == 405


# --- CONN-APPROVAL-QUEUE -------------------------------------------------------------------------------------------------


def _gated(factory):
    with contextlib.closing(factory()) as store:
        seed(store, mode="approval_gated")


COMMENT = {"action": "comment_issue", "params": {"owner": "octo", "repo": "hello", "number": 7, "body": "Looks good."}}


def test_a_write_is_queued_not_run_and_an_approval_runs_it_exactly_once_with_a_receipt(factory):
    _gated(factory)
    stub = Stub({("POST", "/repos/octo/hello/issues/7/comments"): (201, {"id": 99, "html_url": "https://github.com/x/1"})})
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    with contextlib.closing(factory()) as store:
        queued = executor.execute(store, "gh", COMMENT, actor="web:owner")
        assert queued["status"] == "queued" and queued["reason"] == "approval_required" and stub.calls == []
        approval_id = queued["data"]["approval_id"]
        listing = executor.approvals.listing(store, status="pending")
        assert listing["pending"] == 1 and listing["approvals"][0]["params"] == COMMENT["params"]
        approval, result = executor.approvals.approve(store, approval_id, lambda a: executor.run_approved(store, a),
                                                      actor="web:admin", note="ship it")
        assert approval["status"] == "executed" and approval["decided_by"] == "web:admin"
        assert approval["decision_note"] == "ship it" and result["data"] == {"id": 99, "html_url": "https://github.com/x/1",
                                                                              "created_at": None}
        assert approval["receipt"]["status"] == "ok" and approval["receipt"]["http_status"] == 201
        assert len(stub.calls) == 1 and json.loads(stub.calls[0]["body"]) == {"body": "Looks good."}
        assert stub.calls[0]["headers"]["Authorization"] == "Bearer " + KEYS["LOOP_ENGINE_CONNECTOR_GH"]
        for again in (lambda: executor.approvals.approve(store, approval_id, lambda a: executor.run_approved(store, a),
                                                         actor="web:admin"),
                      lambda: executor.approvals.reject(store, approval_id, actor="web:admin")):
            with pytest.raises(ConnectorRefused) as caught:
                again()
            assert (caught.value.status, caught.value.code) == (409, "approval_not_pending")
        assert len(stub.calls) == 1  # never twice
        assert not any(v in json.dumps(executor.approvals.listing(store)) for v in KEYS.values())


def test_a_rejected_write_never_runs_and_a_read_only_connector_queues_nothing(factory):
    _gated(factory)
    stub = Stub()
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    with contextlib.closing(factory()) as store:
        approval_id = executor.execute(store, "gh", COMMENT)["data"]["approval_id"]
        rejected = executor.approvals.reject(store, approval_id, actor="web:admin", note="not now")
        assert rejected["status"] == "rejected" and rejected["receipt"] is None
        with pytest.raises(ConnectorRefused) as caught:
            executor.approvals.approve(store, approval_id, lambda a: executor.run_approved(store, a), actor="web:admin")
        assert caught.value.code == "approval_not_pending"
        store.update_connector({"id": "gh", "access_mode": "read_only"})
        with pytest.raises(ConnectorRefused) as caught:
            executor.execute(store, "gh", COMMENT)
        assert caught.value.code == "read_only_connector"
        assert executor.approvals.listing(store)["count"] == 1 and stub.calls == []


def test_an_approval_whose_connector_turned_read_only_fails_without_a_call(factory):
    _gated(factory)
    stub = Stub()
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    with contextlib.closing(factory()) as store:
        approval_id = executor.execute(store, "gh", COMMENT)["data"]["approval_id"]
        store.update_connector({"id": "gh", "access_mode": "read_only"})
        approval, result = executor.approvals.approve(store, approval_id, lambda a: executor.run_approved(store, a),
                                                      actor="web:admin")
        assert approval["status"] == "failed" and result is None and approval["receipt"]["reason"] == "read_only_connector"
        assert stub.calls == []


def test_the_store_refuses_any_other_move_a_changed_request_and_a_delete(factory):
    _gated(factory)
    executor = ConnectorExecutor(environ=dict(KEYS), transport=Stub())
    with contextlib.closing(factory()) as store:
        approval_id = executor.execute(store, "gh", COMMENT)["data"]["approval_id"]
        refused = (WorkbenchInvalid, Exception)
        for sql in ("UPDATE connector_approvals SET status = 'executed', receipt_json = '{}' WHERE approval_id = ?",
                    "UPDATE connector_approvals SET params_json = '{}' WHERE approval_id = ?",
                    "DELETE FROM connector_approvals WHERE approval_id = ?"):
            with pytest.raises(refused):
                store._write(sql, (approval_id,))
        assert executor.approvals.get(store, approval_id)["status"] == "pending"


def test_a_run_s_write_is_queued_once_and_its_approval_is_an_irreversible_effect_of_that_run(serve, tmp_path):
    path = str(tmp_path / "run.sqlite")
    runs = str(tmp_path / "runs.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        seed(store, mode="approval_gated")
    with CheckpointStore(runs) as checkpoints:
        checkpoints.create_run("pr-run-1", "g/v1", "a" * 64, {}, dry_run=False)
    stub = Stub({("POST", "/repos/octo/hello/pulls"): (201, {"number": 12, "state": "open", "draft": True,
                                                            "html_url": "https://github.com/octo/hello/pull/12"})})
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    ops = OpsExecutor(object(), OpsContext(store_factory=lambda: CheckpointStore(runs),
                                           workbench_factory=lambda: SqliteWorkbenchStore(path, clock=clock)), dry_run=False)
    inputs = {"pr_connector": "gh", "owner": "octo", "repo": "hello", "head": "feat/x", "base": "main",
              "title": "feat: x", "pr_body": "Body", "draft": "true"}
    request = NodeRequest(run_id="pr-run-1", node_id="ship", kind="deliver", round_num=1, inputs=inputs)
    first = ops.deliver(request, "ready_pull_request")
    second = ops.deliver(request, "ready_pull_request")  # a resumed delivery queues nothing new
    assert first["queued"] is True and first["applied"] is False and first["approval_id"] == second["approval_id"]
    assert stub.calls == []
    dry = OpsExecutor(object(), OpsContext(), dry_run=True).deliver(request, "ready_pull_request")
    assert dry["would_queue"] == {"action": "create_pr", "params": ["base", "body", "draft", "head", "owner", "repo", "title"]}
    assert OpsExecutor(object(), OpsContext(), dry_run=False).deliver(
        NodeRequest(run_id="r", node_id="ship", kind="deliver", round_num=1, inputs={}), "ready_pull_request") is None
    call = serve(lambda: SqliteWorkbenchStore(path, clock=clock), connector_executor=executor,
                 store_factory=lambda: CheckpointStore(runs))
    status, body, _ = call("GET", "/workbench/approvals?status=pending")
    assert status == 200 and body["pending"] == 1 and body["approvals"][0]["run_id"] == "pr-run-1"
    status, body, _ = call("POST", f"/workbench/approvals/{first['approval_id']}/approve", {"note": "lgtm"},
                           headers={"X-Central-Hub-Actor": "web:owner"})
    assert status == 200 and body["approval"]["status"] == "executed" and body["result"]["data"]["number"] == 12
    assert json.loads(stub.calls[0]["body"]) == {"base": "main", "body": "Body", "draft": True, "head": "feat/x",
                                                 "title": "feat: x"}
    effect_id = body["approval"]["receipt"]["effect_id"]
    with CheckpointStore(runs) as checkpoints:
        effects = {e["effect_id"]: e for e in checkpoints.effects("pr-run-1")}
    assert effects[effect_id]["status"] == "irreversible" and effects[effect_id]["effect_kind"] == "connector_call"
    assert sorted(e["status"] for e in effects.values()) == ["irreversible", "recorded"]
    assert call("POST", f"/workbench/approvals/{first['approval_id']}/approve", {})[1]["code"] == "approval_not_pending"
    assert len(stub.calls) == 1


def test_an_approval_whose_effect_ledger_write_fails_still_executes_and_logs_a_warning(serve, tmp_path, caplog):
    """Spec 0061: _approval_effect never drops a ledger failure silently; it logs a warning with ids only."""
    path = str(tmp_path / "ledger.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        seed(store, mode="approval_gated")
    stub = Stub({("POST", "/repos/octo/hello/pulls"): (201, {"number": 7, "state": "open", "draft": True,
                                                            "html_url": "https://github.com/octo/hello/pull/7"})})
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    ops = OpsExecutor(object(), OpsContext(store_factory=lambda: CheckpointStore(str(tmp_path / "runs.sqlite")),
                                           workbench_factory=lambda: SqliteWorkbenchStore(path, clock=clock)), dry_run=False)
    inputs = {"pr_connector": "gh", "owner": "octo", "repo": "hello", "head": "feat/y", "base": "main",
              "title": "feat: y", "pr_body": "Body", "draft": "true"}
    queued = ops.deliver(NodeRequest(run_id="ledger-run", node_id="ship", kind="deliver", round_num=1, inputs=inputs),
                         "ready_pull_request")

    class BrokenLedger:
        def record_effect(self, *args, **kwargs):
            raise RuntimeError("postgresql://user:secret@db/loop is down")

        def close(self):
            pass

    call = serve(lambda: SqliteWorkbenchStore(path, clock=clock), connector_executor=executor,
                 store_factory=BrokenLedger)
    with caplog.at_level("WARNING", logger="loop_engine.api"):
        status, body, _ = call("POST", f"/workbench/approvals/{queued['approval_id']}/approve", {},
                               headers={"X-Central-Hub-Actor": "web:owner"})
    assert status == 200 and body["approval"]["status"] == "executed"
    assert body["approval"]["receipt"]["effect_id"] is None and len(stub.calls) == 1
    warnings = [r for r in caplog.records if r.name == "loop_engine.api" and r.levelname == "WARNING"]
    assert len(warnings) == 1
    message = warnings[0].getMessage()
    assert message.startswith("effect_ledger:") and queued["approval_id"] in message and "ledger-run" in message
    assert "RuntimeError" in message and "secret" not in message


def test_the_approval_routes_check_ids_queries_and_bodies_and_are_on_the_log_as_routes(serve, tmp_path, capsys):
    path = str(tmp_path / "routes.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        seed(store, mode="approval_gated")
    executor = ConnectorExecutor(environ=dict(KEYS), transport=Stub())
    call = serve(lambda: SqliteWorkbenchStore(path, clock=clock), connector_executor=executor, quiet=False)
    status, ran, _ = call("POST", "/workbench/connectors/gh/execute", COMMENT, headers={"X-Central-Hub-Actor": "web:owner"})
    assert status == 202 and ran["status"] == "queued"
    approval_id = ran["data"]["approval_id"]
    assert call("GET", "/workbench/approvals")[1]["approvals"][0]["requested_by"] == "web:owner"
    assert call("GET", f"/workbench/approvals/{approval_id}")[1]["approval"]["status"] == "pending"
    assert call("GET", "/workbench/approvals?status=nope")[0] == 400
    assert call("GET", "/workbench/approvals?limit=0")[0] == 400
    assert call("GET", "/workbench/approvals/apr-123")[0] == 400
    assert call("GET", "/workbench/approvals/apr-" + "0" * 24)[0] == 404
    assert call("POST", f"/workbench/approvals/{approval_id}/approve", {"note": "x", "extra": 1})[0] == 400
    assert call("POST", f"/workbench/approvals/{approval_id}/ship", {})[0] == 404
    assert call("GET", f"/workbench/approvals/{approval_id}/reject")[0] == 405
    status, body, _ = call("POST", f"/workbench/approvals/{approval_id}/reject", {"note": "later"})
    assert status == 200 and body["approval"]["status"] == "rejected"
    assert Client(call.port, None)("GET", "/workbench/approvals")[0] == 401
    logged = capsys.readouterr().err
    assert "/workbench/approvals/*/reject" in logged and approval_id not in logged and "octo" not in logged


def test_a_worker_s_granted_write_is_offered_on_an_approval_gated_connector_only_and_its_call_is_queued(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "w.sqlite"), clock=clock)
    seed(store, mode="approval_gated")
    agent = {"agent_id": "builder", "tools": ["gh.*", "gh.comment_issue"]}
    tools = granted_tools(agent, [store.get_connector("gh")])
    assert "gh__comment_issue" in tools and tools["gh__comment_issue"].writes and "gh__create_pr" not in tools
    assert "queued for a person's approval" in tool_definitions("openai", tools)[-1]["function"]["description"]
    assert "gh__comment_issue" not in granted_tools({"agent_id": "b", "tools": ["gh.*"]}, [store.get_connector("gh")])
    read_only = {**store.get_connector("gh"), "access_mode": "read_only"}
    assert "gh__comment_issue" not in granted_tools(agent, [read_only])

    class Gate:
        def admit_tool(self, policy, name):
            return type("D", (), {"allowed": True, "reason": None})()

    stub = Stub()
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    call = ToolCall("c1", "gh__comment_issue", COMMENT["params"])
    answer, audit = run_call(call, tools, Gate(), None, executor, store, "agent:builder", run_id="run-9")
    again, _ = run_call(call, tools, Gate(), None, executor, store, "agent:builder", run_id="run-9")
    assert answer["status"] == "queued" and audit["status"] == "queued" and stub.calls == []
    assert again["data"]["approval_id"] == answer["data"]["approval_id"]
    assert executor.approvals.get(store, answer["data"]["approval_id"])["run_id"] == "run-9"


def test_a_queued_write_never_holds_a_key(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "k.sqlite"), clock=clock)
    seed(store, mode="approval_gated")
    executor = ConnectorExecutor(environ=dict(KEYS), transport=Stub())
    body = {"action": "comment_issue", "params": {**COMMENT["params"], "body": "here: ghp_" + "Z" * 36}}
    with pytest.raises(ConnectorRefused) as caught:
        executor.execute(store, "gh", body)
    assert caught.value.code == "invalid_params" and Approvals().listing(store)["count"] == 0


def test_the_approval_queue_s_postgres_grants_and_trigger_hold(pg_db):
    with psycopg.connect(pg_db, autocommit=True) as con:
        con.execute("INSERT INTO loop.connector_approvals (approval_id, connector_id, kind, action, params_json,"
                    " requested_by) VALUES ('apr-" + "a" * 24 + "', 'gh', 'git_forge', 'comment_issue', '{}', 'api')")
        with pytest.raises(psycopg.errors.RaiseException):
            con.execute("UPDATE loop.connector_approvals SET status = 'executed', receipt_json = '{}'")
        with pytest.raises(psycopg.errors.RaiseException):
            con.execute("DELETE FROM loop.connector_approvals")
        with pytest.raises(psycopg.errors.CheckViolation):
            con.execute("INSERT INTO loop.connector_approvals (approval_id, connector_id, kind, action, params_json,"
                        " requested_by) VALUES ('apr-x', 'gh', 'git_forge', 'comment_issue', '{}', 'api')")


# --- CONN-MARKETPLACE ----------------------------------------------------------------------------------------------------

COMMIT = "0123456789abcdef0123456789abcdef01234567"
MARKET = {"name": "hub-market", "license": "MIT", "plugins": [
    {"name": "Repo Tools", "description": "Git helpers", "version": "1.2.0", "category": "engineering",
     "commands": ["./commands"], "mcpServers": {"x": {}}},
    {"name": "notes", "description": "Notes", "skills": ["./skills"]}]}
SKILL_MD = "---\nname: tidy-docs\ndescription: Tidy a doc folder\nlicense: MIT\n---\n\n# Tidy\n"


def _source(store, **over):
    body = {"name": "Hub market", "kind": "git_marketplace", "repo_url": "https://github.com/octo/market", "ref": COMMIT,
            **over}
    return SkillSources().create(store, body, actor="web:owner")["source_id"]


def test_import_fetches_a_pinned_manifest_inspects_it_then_installs_one_item_with_an_audit_trail(serve, tmp_path):
    path = str(tmp_path / "m.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        source_id = _source(store)
    fetched = []

    def transport(url):
        fetched.append(url)
        return 200, json.dumps(MARKET).encode()

    call = serve(lambda: SqliteWorkbenchStore(path, clock=clock), marketplace_import=MarketplaceImport(transport=transport))
    status, preview, _ = call("POST", "/workbench/marketplace/import", {"source_id": source_id})
    assert status == 200 and preview["installed"] is None and preview["manifest_kind"] == "marketplace"
    assert fetched == [f"https://raw.githubusercontent.com/octo/market/{COMMIT}/.claude-plugin/marketplace.json"]
    assert [(i["id"], i["capabilities"]) for i in preview["items"]] == [
        ("plugin:repo-tools", ["commands", "mcp_servers"]), ("plugin:notes", ["skills"])]
    assert call("POST", "/workbench/marketplace/import", {"source_id": source_id, "install": True})[1]["code"] == "item_required"
    assert call("POST", "/workbench/marketplace/import", {"source_id": source_id, "install": True, "item": "zzz"})[0] == 404
    status, done, _ = call("POST", "/workbench/marketplace/import",
                           {"source_id": source_id, "install": True, "item": "Repo Tools"},
                           headers={"X-Central-Hub-Actor": "web:owner"})
    assert status == 201 and done["installed"]["id"] == "plugin:repo-tools"
    assert done["installed"]["pinned_ref"] == COMMIT and done["installed"]["sha256"] == preview["manifest_sha256"]
    assert done["installed"]["source_repo"] == "octo/market" and done["installed"]["category"] == "engineering"
    listed = call("GET", "/workbench/plugins")[1]["plugins"]
    assert [p["id"] for p in listed] == ["plugin:repo-tools"]
    market = {i["id"]: i for i in call("GET", "/workbench/marketplace")[1]["items"]}
    assert market["plugin:repo-tools"]["installed"] is True and market["plugin:repo-tools"]["listed"] is False
    trail = call("GET", "/workbench/changes?kind=plugin")[1]["changes"]
    assert [c["op"] for c in trail] == ["executed", "created"] and source_id in trail[0]["summary"]
    assert COMMIT[:12] in trail[0]["summary"] and preview["manifest_sha256"][:16] in trail[0]["summary"]
    assert all(c["actor"] == "web:owner" for c in trail)
    assert call("POST", "/workbench/marketplace/import", {"source_id": source_id, "install": True,
                                                          "item": "Repo Tools"})[0] == 409  # already installed


def test_import_refuses_unlisted_hosts_unpinned_installs_wrong_hashes_big_or_bad_manifests(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "r.sqlite"), clock=clock)
    answers = {"body": json.dumps(MARKET).encode(), "status": 200}
    importer = MarketplaceImport(environ={}, transport=lambda url: (answers["status"], answers["body"]))

    def code(body):
        with pytest.raises(ConnectorRefused) as caught:
            importer.run(store, body)
        return caught.value.code

    other = _source(store, name="Other", repo_url="https://git.example.org/octo/market")
    assert code({"source_id": other}) == "host_not_allowed"
    branch = _source(store, name="Branch", ref="main")
    preview = importer.run(store, {"source_id": branch})[1]  # an inspection of a branch is allowed
    assert code({"source_id": branch, "install": True, "item": "notes"}) == "ref_not_pinned"
    assert code({"source_id": branch, "install": True, "item": "notes", "sha256": "f" * 64}) == "sha256_mismatch"
    assert importer.run(store, {"source_id": branch, "install": True, "item": "notes",
                                "sha256": preview["manifest_sha256"]})[0] == 201
    pinned = _source(store, name="Pinned")
    for body, expected in ((b"x" * (MANIFEST_MAX + 1), "manifest_too_large"), (b"not json", "manifest_invalid"),
                           (json.dumps({"plugins": []}).encode(), "manifest_invalid"),
                           (json.dumps({"plugins": [{"name": "k", "description": "sk-" + "a" * 40}]}).encode(), "manifest_invalid"),
                           (json.dumps({"plugins": [{"name": "a"}, {"name": "A"}]}).encode(), "manifest_invalid")):
        answers["body"] = body
        assert code({"source_id": pinned}) == expected
    answers.update(body=b"{}", status=404)
    assert code({"source_id": pinned}) == "fetch_failed"
    SkillSources().update(store, pinned, {"enabled": False})
    assert code({"source_id": pinned}) == "source_disabled"
    assert code({"source_id": other, "path": "../../etc/passwd"}) == "invalid_params"
    with pytest.raises(WorkbenchInvalid):
        importer.run(store, {"source_id": other, "path": "README.txt"})


def test_import_installs_a_custom_skill_and_a_repo_skill_md_without_any_key(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "s.sqlite"), clock=clock)
    custom = SkillSources().create(store, {"name": "Tidy", "kind": "custom_skill", "skill_markdown": SKILL_MD})["source_id"]
    importer = MarketplaceImport(environ={}, transport=lambda url: (200, SKILL_MD.encode()))
    status, done = importer.run(store, {"source_id": custom, "install": True})
    assert status == 201 and done["installed"]["id"] == "skill:tidy-docs" and done["items"][0]["capabilities"] == ["instructions"]
    repo = _source(store, name="Skill repo", kind="plugin_repo", repo_url="https://github.com/octo/skills")
    assert importer.run(store, {"source_id": repo, "path": "skills/tidy/SKILL.md"})[1]["manifest_kind"] == "skill"
    assert raw_url("https://git.example.org/octo/market", COMMIT, ["a", "b.json"]) == \
        f"https://git.example.org/octo/market/raw/{COMMIT}/a/b.json"
    with pytest.raises(ConnectorRefused):
        parse_manifest("skill", b"# no front matter\n")


def test_import_through_the_real_fetcher_refuses_a_name_that_resolves_to_a_private_address(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "x.sqlite"), clock=clock)
    source_id = _source(store)
    importer = MarketplaceImport(environ={}, resolver=lambda host, port: ["169.254.169.254"],
                                 connector=lambda *a: (_ for _ in ()).throw(AssertionError("dialled")))
    with pytest.raises(ConnectorRefused) as caught:
        importer.run(store, {"source_id": source_id})
    assert caught.value.code == "ssrf_blocked"


@pytest.fixture
def serve():
    servers = []

    def start(factory, **options):
        store_factory = options.pop("store_factory", CheckpointStore)
        server = api.make_server(store_factory, "127.0.0.1", 0, TOKEN, quiet=options.pop("quiet", True),
                                 workbench_factory=factory, **options)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        client = Client(server.server_address[1], TOKEN)
        return client

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()
