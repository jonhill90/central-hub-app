"""Spec 0058: usable agent boxes. The stdlib RFC 6455 frames (ws.py); a box's short-lived token (box_auth.py), its
projected file in the Job and its Secret on the mock cluster, and the four routes it reaches and every one it does not;
the interactive terminal (box_tty.py) through serve's WebSocket relay with a real local PTY (stdin, output, resize, a
clean close and its exit code) and through the Kubernetes exec stream of the mock cluster; and the read-only watch relay
(box_watch.py) to a loopback ttyd stub, which never forwards a byte the other way and never dials anything but loopback.
"""

import base64
import datetime
import json
import os
import re
import socket
import socketserver
import sqlite3
import struct
import threading
import time
import urllib.parse

import pytest
from test_spec0046 import SA_TOKEN, _K8s, _serve_tls, clock, sa, tls  # noqa: F401 - sa and tls are fixtures
from test_workbench import Client

from loop_engine import api, cli, ws
from loop_engine.box_auth import (SCOPES, BoxTokenConfig, BoxTokenInvalid, BoxTokens, derive_key, looks_like_a_box_token,
                                  redact_box_tokens)
from loop_engine.box_live import BoxController, BoxRefused, K8sClient, get_box, manifests_for_box
from loop_engine.box_runner import TOKEN_FILE, box_spec, security_checklist
from loop_engine.box_tty import K8S_COMMAND, TtySessions
from loop_engine.box_watch import WatchRefused, WatchRelay, _PortForwardStream, check_target, parse_target
from loop_engine.checkpoint import CheckpointStore
from loop_engine.workbench import SqliteWorkbenchStore

TOKEN = "spec58-" + "t" * 24 + "-not-a-real-token"
KEY = b"k" * 32
IMAGE = "ghcr.io/example/agent-box@sha256:" + "a" * 64
WATCH_IMAGE = "ghcr.io/example/agent-box-watch@sha256:" + "c" * 64
AGENT = {"agent_id": "builder", "display_name": "Builder", "role": "Builds specs"}
ROW = {"agent_id": "builder", "box_runtime": "k8s-job", "box_target": "c1", "box_gui_vnc": False, "skills": []}


# --- helpers -----------------------------------------------------------------------------------------------------------


@pytest.fixture
def wb(tmp_path):
    path = str(tmp_path / "wb58.sqlite")
    made = lambda: SqliteWorkbenchStore(path, clock=clock)  # noqa: E731
    with made() as store:
        store.upsert_agent(AGENT, mode="create")
    return made


class Now:
    def __init__(self) -> None:
        self.t = 1_800_000_000.0

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def serve():
    servers = []

    def start(workbench_factory, store_factory=CheckpointStore, **options):
        server = api.make_server(store_factory, "127.0.0.1", 0, TOKEN, quiet=True, workbench_factory=workbench_factory,
                                 **options)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], TOKEN), server.server_address[1]

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


class WsClient:
    """A test's WebSocket client: masked frames out, unmasked frames in."""

    def __init__(self, port: int, path: str, token: str = TOKEN) -> None:
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=10)
        self.reader = ws.Reader(self.sock.recv, self.sock.settimeout)
        ws.client_handshake(self.sock.sendall, self.reader, host=f"127.0.0.1:{port}", path=path,
                            headers={"Authorization": f"Bearer {token}"}, deadline=time.monotonic() + 10)
        self.out = bytearray()
        self.texts: list[dict] = []
        self.closed: int | None = None

    def send(self, opcode: int, data: bytes) -> None:
        self.sock.sendall(ws.encode(opcode, data, mask=True))

    def pump(self, until, timeout: float = 10.0) -> None:
        deadline = time.monotonic() + timeout
        while not until() and self.closed is None:
            opcode, data = self.reader.message(max_size=1 << 20, require_mask=False, deadline=deadline)
            if opcode == ws.BINARY:
                self.out += data
            elif opcode == ws.TEXT:
                self.texts.append(json.loads(data))
            elif opcode == ws.CLOSE:
                self.closed = struct.unpack(">H", data[:2])[0] if len(data) >= 2 else 1005

    def text(self) -> str:
        return self.out.decode("utf-8", errors="replace")

    def close(self) -> None:
        self.sock.close()


def _upgrade_raw(port: int, path: str, token: str = TOKEN) -> tuple[socket.socket, ws.Reader]:
    sock = socket.create_connection(("127.0.0.1", port), timeout=10)
    reader = ws.Reader(sock.recv, sock.settimeout)
    ws.client_handshake(sock.sendall, reader, host="x", path=path, headers={"Authorization": f"Bearer {token}"},
                        deadline=time.monotonic() + 10)
    return sock, reader


def _feed(data: bytes) -> ws.Reader:
    chunks = iter([data, b""])
    return ws.Reader(lambda _n: next(chunks))


# --- ws.py ---------------------------------------------------------------------------------------------------------------


def test_frames_round_trip_masked_and_not_in_each_length_form_and_fragments_join():
    for size in (0, 125, 126, 65_535, 65_536, 70_000):
        payload = os.urandom(size)
        for mask in (True, False):
            r = _feed(ws.encode(ws.BINARY, payload, mask=mask))
            assert r.message(max_size=1 << 20, require_mask=mask) == (ws.BINARY, payload)
    parts = bytes([0x01, 0x83]) + b"\x00\x00\x00\x00abc" + bytes([0x89, 0x80]) + b"\x00" * 4 + bytes([0x80, 0x82]) + b"\x00" * 4 + b"de"
    r = _feed(parts)
    assert r.message(require_mask=True) == (ws.PING, b"")  # a control frame between fragments comes first
    assert r.message(require_mask=True) == (ws.TEXT, b"abcde")
    assert ws.accept_key("dGhlIHNhbXBsZSBub25jZQ==") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="  # RFC 6455's own example


def test_a_server_refuses_an_unmasked_or_oversized_frame_and_a_client_a_masked_one():
    with pytest.raises(ws.WsError) as no_mask:
        _feed(ws.encode(ws.BINARY, b"x")).message(require_mask=True)
    assert no_mask.value.close_code == 1002
    with pytest.raises(ws.WsError) as big:
        _feed(ws.encode(ws.BINARY, b"x" * 100, mask=True)).message(max_size=99, require_mask=True)
    assert big.value.close_code == 1009
    with pytest.raises(ws.WsError):
        _feed(ws.encode(ws.BINARY, b"x", mask=True)).message(require_mask=False)
    with pytest.raises(ws.WsError):
        ws.check_key("short")


def test_a_timeout_in_the_middle_of_a_frame_loses_no_byte():
    a, b = socket.socketpair()
    frame = ws.encode(ws.BINARY, b"hello world", mask=True)
    r = ws.Reader(a.recv, a.settimeout)
    b.sendall(frame[:5])
    with pytest.raises(TimeoutError):
        r.message(require_mask=True, deadline=time.monotonic() + 0.2)
    b.sendall(frame[5:])
    assert r.message(require_mask=True, deadline=time.monotonic() + 2) == (ws.BINARY, b"hello world")
    a.close()
    b.close()


# --- box_auth.py ---------------------------------------------------------------------------------------------------------


def test_a_token_carries_exactly_its_box_s_claims_and_is_refused_forged_expired_early_or_revoked():
    now = Now()
    tokens = BoxTokens(KEY, ttl=1800, clock=now)
    token, claims = tokens.mint("bx-0123456789abcdef", "builder", "run-1")
    assert token.startswith("chbx1.") and looks_like_a_box_token(token) and len(token) < 600
    assert set(claims) == {"v", "box_id", "agent_id", "run_id", "scopes", "iat", "exp", "jti"}
    assert claims["scopes"] == list(SCOPES) and claims["exp"] - claims["iat"] == 1800 and re.fullmatch("[0-9a-f]{32}", claims["jti"])
    assert tokens.verify(token) == claims
    head, body, sig = token.split(".")
    forged = json.loads(base64.urlsafe_b64decode(body + "=="))
    forged["scopes"] = ["box:heartbeat", "admin"]
    forged_body = base64.urlsafe_b64encode(json.dumps(forged).encode()).rstrip(b"=").decode()
    refusals = {
        "malformed": ["", "Bearer x", "chbx1.a.b", token + "x" * 3000],
        "bad_signature": [f"{head}.{forged_body}.{sig}", f"{head}.{body}.{sig[:-2]}AA",
                          BoxTokens(b"other-key-" * 4, clock=now).mint("bx-0123456789abcdef", "builder")[0]],
    }
    for code, bad in refusals.items():
        for value in bad:
            with pytest.raises(BoxTokenInvalid) as exc:
                tokens.verify(value)
            assert exc.value.code == code
    later = BoxTokens(KEY, clock=lambda: now.t + 3600)
    with pytest.raises(BoxTokenInvalid) as early:
        tokens.verify(later.mint("bx-0123456789abcdef", "builder")[0])
    assert early.value.code == "not_yet_valid"
    now.t += 1800
    with pytest.raises(BoxTokenInvalid) as expired:
        tokens.verify(token)
    assert expired.value.code == "expired"
    now.t -= 1800
    assert tokens.revoke_box("bx-0123456789abcdef") == 1
    with pytest.raises(BoxTokenInvalid) as revoked:
        tokens.verify(token)
    assert revoked.value.code == "revoked"
    assert redact_box_tokens(f"auth {token} end") == "auth <redacted box token> end"


def test_a_token_never_takes_an_admin_or_vault_scope_and_lives_at_most_four_hours():
    tokens = BoxTokens(KEY)
    for scopes in (["admin"], ["secrets:read"], ["box:heartbeat", "box:heartbeat"], [], ["vault:write"]):
        with pytest.raises(ValueError):
            tokens.mint("bx-0123456789abcdef", "builder", scopes=scopes)
    for ttl in (59, 14_401):
        with pytest.raises(ValueError):
            tokens.mint("bx-0123456789abcdef", "builder", ttl=ttl)
        with pytest.raises(BoxTokenConfig):
            BoxTokens(KEY, ttl=ttl)
    with pytest.raises(ValueError):
        tokens.mint("not-a-box", "builder")
    assert tokens.mint("bx-0123456789abcdef", "builder", scopes=["box:heartbeat"])[1]["scopes"] == ["box:heartbeat"]


def test_box_tokens_are_off_by_default_and_fail_closed_without_a_key():
    assert BoxTokens.from_env({}, bearer_token=TOKEN) is None
    with pytest.raises(BoxTokenConfig):
        BoxTokens.from_env({"LOOP_ENGINE_BOX_TOKENS": "1"}, bearer_token=None)
    with pytest.raises(BoxTokenConfig):
        BoxTokens.from_env({"LOOP_ENGINE_BOX_TOKENS": "1", "LOOP_ENGINE_BOX_TOKEN_SECRET": "short"}, bearer_token=TOKEN)
    with pytest.raises(BoxTokenConfig):  # never the bearer token itself
        BoxTokens.from_env({"LOOP_ENGINE_BOX_TOKENS": "1", "LOOP_ENGINE_BOX_TOKEN_SECRET": TOKEN * 2},
                           bearer_token=TOKEN * 2)
    with pytest.raises(BoxTokenConfig):
        BoxTokens.from_env({"LOOP_ENGINE_BOX_TOKENS": "1", "LOOP_ENGINE_BOX_TOKEN_TTL_SECONDS": "99999"}, bearer_token=TOKEN)
    derived = BoxTokens.from_env({"LOOP_ENGINE_BOX_TOKENS": "1"}, bearer_token=TOKEN)
    own = BoxTokens.from_env({"LOOP_ENGINE_BOX_TOKENS": "1", "LOOP_ENGINE_BOX_TOKEN_SECRET": "s" * 40}, bearer_token=TOKEN)
    token, _ = derived.mint("bx-0123456789abcdef", "builder")
    assert BoxTokens(derive_key(TOKEN)).verify(token)["agent_id"] == "builder"
    with pytest.raises(BoxTokenInvalid):
        own.verify(token)
    assert derive_key(TOKEN) != TOKEN.encode()


# --- box_runner.py: the projected file and the sidecar ----------------------------------------------------------------------


def test_the_token_is_a_read_only_0400_projected_file_and_the_watch_sidecar_binds_loopback_only():
    spec = box_spec(ROW, environ={"LOOP_ENGINE_BOX_IMAGE": IMAGE}, box_token=True, watch_image=WATCH_IMAGE)
    checks = {c["id"]: c["ok"] for c in spec["checklist"]}
    assert all(checks.values()) and {"box_token_file_only", "watch_loopback_only"} <= set(checks)
    assert spec["box_token"] is True and spec["watch_sidecar"] is True and spec["image_kind"] == "agent-box"
    pod = spec["manifests"]["job"]["spec"]["template"]["spec"]
    box, side = pod["containers"]
    volume = next(v for v in pod["volumes"] if v["name"] == "box-token")
    assert volume["projected"]["defaultMode"] == 0o400 == 256
    assert volume["projected"]["sources"] == [{"secret": {"name": "hub-box-builder-token", "items": [
        {"key": "box-token", "path": "box-token", "mode": 256}]}}]
    assert {"name": "box-token", "mountPath": "/var/run/secrets/central-hub", "readOnly": True} in box["volumeMounts"]
    assert {"name": "HUB_BOX_TOKEN_FILE", "value": TOKEN_FILE} in box["env"]
    assert not any("valueFrom" in e or looks_like_a_box_token(e["value"]) for c in pod["containers"] for e in c["env"])
    assert side["name"] == "watch" and side["image"] == WATCH_IMAGE and "ports" not in side
    assert {e["name"]: e["value"] for e in side["env"]}["HUB_WATCH_BIND"] == "127.0.0.1"
    assert side["securityContext"] == box["securityContext"] and side["resources"]["limits"]
    assert {"name": "watch", "mountPath": "/var/run/hub-watch", "readOnly": True} in side["volumeMounts"]
    assert "0.0.0.0" not in spec["manifest_yaml"] and "box token's Secret is made by loop-engine" in spec["manifest_yaml"]
    job, policy = spec["manifests"]["job"], spec["manifests"]["network_policy"]

    def broken(change):
        bad = json.loads(json.dumps(job))
        change(bad["spec"]["template"]["spec"])
        return {c["id"]: c["ok"] for c in security_checklist(bad, policy, box_token=True, watch=True)}

    assert broken(lambda p: p["containers"][1]["env"].__setitem__(0, {"name": "HUB_WATCH_BIND", "value": "0.0.0.0"}))[
        "watch_loopback_only"] is False
    assert broken(lambda p: p["containers"][1].__setitem__("ports", [{"containerPort": 7681}]))["watch_loopback_only"] is False
    assert broken(lambda p: p["volumes"][2]["projected"].__setitem__("defaultMode", 0o644))["box_token_file_only"] is False
    assert broken(lambda p: p["containers"][0]["volumeMounts"][2].pop("readOnly"))["writable_only_emptydir"] is False
    leaked = broken(lambda p: p["containers"][0]["env"].append(
        {"name": "T", "value": BoxTokens(KEY).mint("bx-0123456789abcdef", "builder")[0]}))
    assert leaked["box_token_file_only"] is False and leaked["no_raw_keys_in_env"] is False
    plain = box_spec(ROW, environ={"LOOP_ENGINE_BOX_IMAGE": IMAGE})
    assert len(plain["manifests"]["job"]["spec"]["template"]["spec"]["containers"]) == 1
    assert (plain["checks_passed"], plain["checks_total"]) == (15, 15)


def test_a_box_s_manifests_name_its_own_token_secret_and_box_id():
    spec = box_spec(ROW, environ={"LOOP_ENGINE_BOX_IMAGE": IMAGE}, box_token=True)
    job, _ = manifests_for_box(spec["manifests"], "hub-box-builder-01234567", "bx-0123456789abcdef", "hub-agents", "builder")
    pod = job["spec"]["template"]["spec"]
    assert pod["volumes"][2]["projected"]["sources"][0]["secret"]["name"] == "hub-box-builder-01234567-token"
    assert {"name": "HUB_BOX_ID", "value": "bx-0123456789abcdef"} in pod["containers"][0]["env"]


# --- the mock cluster: Secrets and a tty exec ------------------------------------------------------------------------------


class _K8s58(_K8s):
    """spec 0046's mock, plus Secrets in hub-agents and an exec with a tty that echoes stdin and reports resizes."""

    def _handle(self, method):
        s = self.state
        url = urllib.parse.urlsplit(self.path)
        secrets_path = "/api/v1/namespaces/hub-agents/secrets"
        if url.path == secrets_path and method == "POST" or url.path.startswith(secrets_path + "/") and method == "DELETE":
            body = self._body()
            s["seen"].append((method, url.path, url.query))
            if self.headers.get("Authorization") != f"Bearer {SA_TOKEN}":
                return self._answer(401, {})
            if method == "POST":
                if s.get("refuse_secret"):
                    return self._answer(403, {"kind": "Status", "message": "secrets is forbidden"})
                s["secrets"][body["metadata"]["name"]] = body
                return self._answer(201, {"kind": "Secret"})
            name = url.path.rsplit("/", 1)[1]
            s["deleted"].append(("secret", name, None))
            return self._answer(200 if s["secrets"].pop(name, None) else 404, {})
        query = urllib.parse.parse_qs(url.query)
        if method == "GET" and url.path.endswith("/exec") and query.get("tty") == ["true"]:
            return self._tty(query)
        return super()._handle(method)

    def _tty(self, query):
        self.state["tty_queries"].append(query)
        assert self.headers.get("Sec-WebSocket-Protocol") == "v4.channel.k8s.io"
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", ws.accept_key(self.headers["Sec-WebSocket-Key"]))
        self.end_headers()
        self.wfile.flush()
        reader = ws.Reader(self.rfile.read1)
        line = b""
        while True:
            try:
                opcode, data = reader.message(max_size=1 << 20, require_mask=True)
            except ws.WsClosed:
                break
            if opcode == ws.CLOSE:
                break
            if data[:1] == b"\x04":
                size = json.loads(data[1:])
                self.wfile.write(ws.encode(ws.BINARY, b"\x01" + f"[size {size['Width']}x{size['Height']}]".encode()))
            elif data[:1] == b"\x00":
                line += data[1:]
                self.wfile.write(ws.encode(ws.BINARY, b"\x01" + data[1:]))
                if b"exit\n" in line:
                    self.wfile.write(ws.encode(ws.BINARY, b"\x03" + json.dumps({"status": "Success"}).encode()))
                    self.wfile.write(ws.encode(ws.CLOSE, ws.close_payload(1000)))
                    break
            self.wfile.flush()
        self.close_connection = True


@pytest.fixture
def k8s(tls, sa):  # noqa: F811 - spec 0046's fixtures
    cert, _ = tls
    (sa / "ca.crt").write_text(open(cert).read())
    _K8s.state = {"seen": [], "policies": {}, "jobs": {}, "pods": {}, "logs": {}, "deleted": [], "commands": [],
                  "secrets": {}, "tty_queries": []}
    server = _serve_tls(_K8s58, tls)
    url = f"https://127.0.0.1:{server.server_address[1]}"
    yield url, sa, _K8s.state
    server.shutdown()
    server.server_close()


def live(k8s, **options):
    url, sa_dir, _ = k8s
    client = K8sClient(url, token_file=str(sa_dir / "token"), ca_file=str(sa_dir / "ca.crt"))
    return BoxController(live=True, client=client, clock=clock, **options)


def test_a_live_launch_mints_the_token_into_a_secret_between_the_policy_and_the_job_and_never_shows_it(k8s, wb):
    _, _, state = k8s
    tokens = BoxTokens(KEY)
    boxes = live(k8s, tokens=tokens)
    with wb() as store:
        detail = boxes.launch(store, {"agent_id": "builder", "run_id": "run-58"}, actor="web:admin")
        box = detail["box"]
        posts = [p for m, p, _ in state["seen"] if m == "POST"]
        assert [p.rsplit("/", 1)[1] for p in posts] == ["networkpolicies", "secrets", "jobs"]
        (name, secret), = state["secrets"].items()
        assert name == box["k8s_job_name"] + "-token" and secret["immutable"] is True and secret["type"] == "Opaque"
        token = secret["stringData"]["box-token"]
        claims = tokens.verify(token)
        assert (claims["box_id"], claims["agent_id"], claims["run_id"]) == (box["box_id"], "builder", "run-58")
        job = state["jobs"][box["k8s_job_name"]]
        assert token not in json.dumps(job) and token not in json.dumps(detail)
        assert {c["id"] for c in boxes.status(store) and box_spec(ROW, box_token=True)["checklist"]} >= {"box_token_file_only"}
        lines = [e["line"] for e in boxes.detail(store, box["box_id"])["events"]]
        assert any(f"box token minted: jti {claims['jti']}" in line for line in lines)
        assert not any(token in line for line in lines)
        state["logs"][f"{box['k8s_job_name']}-x7k2p"] += f"leaked {token}\n"
        after = boxes.detail(store, box["box_id"])
        assert "leaked <redacted box token>" in [e["line"] for e in after["events"]]
        stopped = boxes.stop(store, box["box_id"], actor="web:admin")
        assert ("secret", name, None) in state["deleted"] and name not in state["secrets"]
        assert any("box token revoked (1 minted" in e["line"] for e in stopped["events"])
        with pytest.raises(BoxTokenInvalid) as exc:
            tokens.verify(token)
        assert exc.value.code == "revoked"
        dry = boxes.launch(store, {"agent_id": "builder", "dry_run": True})
        assert any("no box token was minted" in e["line"] for e in dry["events"]) and len(state["secrets"]) == 0


def test_a_refused_secret_or_job_takes_back_what_was_made_and_revokes_the_token(k8s, wb):
    _, _, state = k8s
    tokens = BoxTokens(KEY)
    boxes = live(k8s, tokens=tokens)
    with wb() as store:
        state["refuse_secret"] = True
        box = boxes.launch(store, {"agent_id": "builder"})["box"]
        assert box["status"] == "failed" and not state["jobs"] and not state["policies"]
        state["refuse_secret"], state["refuse_job"] = False, True
        box = boxes.launch(store, {"agent_id": "builder"})["box"]
        assert box["status"] == "failed" and not state["secrets"] and not state["policies"]
        assert tokens._by_box == {}


# --- the four routes a box token reaches, and none else ------------------------------------------------------------------


def test_a_box_token_reaches_its_own_heartbeat_events_box_and_run_only(k8s, wb, serve, tmp_path):
    _, _, state = k8s
    now = Now()
    tokens = BoxTokens(KEY, clock=now)
    boxes = live(k8s, tokens=tokens, secrets=(TOKEN,))  # as serve builds it: its bearer token is redacted
    runs = str(tmp_path / "runs.sqlite")
    with CheckpointStore(runs) as cs:
        cs.create_run("run-58", "g.json", "0" * 64, {})
        cs.create_run("run-other", "g.json", "0" * 64, {})
    client, port = serve(wb, store_factory=lambda: CheckpointStore(runs), box_controller=boxes)
    status, made, _ = client("POST", "/workbench/boxes", {"agent_id": "builder", "run_id": "run-58"})
    assert status == 201
    box_id = made["box"]["box_id"]
    status, other, _ = client("POST", "/workbench/boxes", {"agent_id": "builder"})
    token = state["secrets"][made["box"]["k8s_job_name"] + "-token"]["stringData"]["box-token"]
    box = Client(port, token)

    status, beat, _ = box("POST", f"/workbench/boxes/{box_id}/heartbeat", {})
    assert status == 200 and beat["box_id"] == box_id and beat["status"] == "running" and beat["token_expires_at"]
    status, posted, _ = box("POST", f"/workbench/boxes/{box_id}/events",
                            {"lines": [{"kind": "stdout", "line": "agent: cloned"}, {"kind": "stderr", "line": f"x {TOKEN}"}]})
    assert status == 200 and posted["appended"] == 2
    status, read, _ = box("GET", f"/workbench/boxes/{box_id}")
    lines = [e["line"] for e in read["events"]]
    assert status == 200 and "agent: cloned" in lines and "the box reported in with its token (first heartbeat)" in lines
    assert not any(TOKEN in line for line in lines)
    status, run, _ = box("GET", "/runs/run-58")
    assert status == 200 and run["run"]["run_id"] == "run-58"

    forbidden = [
        ("GET", "/runs/run-other", None, "box_token_wrong_run"),
        ("GET", "/runs", None, "box_token_route"),
        ("GET", f"/workbench/boxes/{other['box']['box_id']}", None, "box_token_wrong_box"),
        ("POST", f"/workbench/boxes/{other['box']['box_id']}/heartbeat", {}, "box_token_wrong_box"),
        ("POST", f"/workbench/boxes/{box_id}/exec", {"command": "ls"}, "box_token_route"),
        ("POST", f"/workbench/boxes/{box_id}/stop", {}, "box_token_route"),
        ("POST", f"/workbench/boxes/{box_id}/tty", {}, "box_token_route"),
        ("GET", "/workbench/boxes", None, "box_token_route"),
        ("GET", "/workbench/agents", None, "box_token_route"),
        ("GET", "/workbench/secrets/status", None, "box_token_route"),
        ("POST", "/workbench/secrets", {"namespace": "providers", "slug": "x", "value": "y"}, "box_token_route"),
        ("GET", "/graphs", None, "box_token_route"),
        ("POST", "/workbench/harness/poll", {"worker_id": "w"}, "box_token_route"),
    ]
    for method, path, body, code in forbidden:
        status, answer, _ = box(method, path, body)
        assert (status, answer.get("code")) == (403, code), (method, path, status, answer)
    limited = Client(port, tokens.mint(box_id, "builder", "run-58", scopes=["box:heartbeat"])[0])
    assert limited("GET", f"/workbench/boxes/{box_id}")[:2] == (403, {"error": "the box token has no box:read scope",
                                                                    "code": "box_token_scope"})
    assert limited("GET", "/runs/run-58")[1]["code"] == "box_token_scope"
    wrong_agent = Client(port, tokens.mint(box_id, "someone", "run-58")[0])
    assert wrong_agent("GET", f"/workbench/boxes/{box_id}")[:2] == (401, {"error": "unauthorized", "code": "box_token_revoked"})
    # The admin token never posts a box's own lines.
    assert client("POST", f"/workbench/boxes/{box_id}/heartbeat", {})[1]["code"] == "box_token_required"
    assert client("POST", f"/workbench/boxes/{box_id}/events", {"lines": []})[0] == 403

    now.t += 1801
    status, answer, headers = box("POST", f"/workbench/boxes/{box_id}/heartbeat", {})
    assert (status, answer["code"]) == (401, "box_token_expired") and "invalid_token" in headers["WWW-Authenticate"]
    now.t -= 1801
    assert box("GET", f"/workbench/boxes/{box_id}")[0] == 200
    assert client("POST", f"/workbench/boxes/{box_id}/stop", {})[0] == 200
    assert box("GET", f"/workbench/boxes/{box_id}")[:2] == (401, {"error": "unauthorized", "code": "box_token_revoked"})
    tokens._revoked.clear()  # a restart forgets the list: the ended box still refuses its token
    assert box("POST", f"/workbench/boxes/{box_id}/heartbeat", {})[1]["code"] == "box_token_revoked"
    assert Client(port, "chbx1.not.valid")("GET", "/workbench/agents")[1]["code"] == "box_token_malformed"
    status, answer, _ = Client(port, token[:-3] + "AAA")("GET", f"/workbench/boxes/{box_id}")
    assert (status, answer["code"]) == (401, "box_token_bad_signature")


def test_without_box_tokens_a_box_shaped_bearer_is_just_unauthorized(wb, serve):
    client, port = serve(wb)
    token = BoxTokens(KEY).mint("bx-0123456789abcdef", "builder")[0]
    assert Client(port, token)("GET", "/workbench/boxes/bx-0123456789abcdef")[:2] == (401, {"error": "unauthorized"})
    status, answer, _ = client("GET", "/workbench/boxes/status")
    assert answer["box_tokens_enabled"] is False and answer["tty_transport"] == "off"


# --- the terminal: a real local PTY through serve's WebSocket relay ------------------------------------------------------


def _dry_box(wb, **body) -> str:
    controller = body.pop("controller", None) or BoxController()
    with wb() as store:
        return controller.launch(store, {"agent_id": "builder", "dry_run": True, **body})["box"]["box_id"]


def test_the_terminal_relays_stdin_output_resize_and_a_clean_close_over_a_websocket(wb, serve):
    boxes = BoxController()
    ttys = TtySessions(boxes, mode="local", store_factory=wb, local_argv=["/bin/sh", "-i"])
    client, port = serve(wb, box_controller=boxes, tty_sessions=ttys)
    box_id = _dry_box(wb)
    status, made, headers = client("POST", f"/workbench/boxes/{box_id}/tty", {"cols": 80, "rows": 24},
                                   headers={"X-Central-Hub-Actor": "web:admin"})
    assert status == 201 and made["session"]["status"] == "open" and made["session"]["transport"] == "local"
    session = made["session"]
    assert headers["Location"] == session["ws_path"] == f"/workbench/boxes/{box_id}/tty/{session['session_id']}"
    term = WsClient(port, session["ws_path"])
    term.send(ws.BINARY, b"echo hello-$((6*7))\n")
    term.pump(lambda: "hello-42" in term.text())
    term.send(ws.TEXT, json.dumps({"type": "resize", "cols": 100, "rows": 30}).encode())
    term.send(ws.TEXT, json.dumps({"type": "input", "data": "stty size\n"}).encode())
    term.pump(lambda: "30 100" in term.text())
    term.send(ws.PING, b"p")
    term.send(ws.BINARY, b"exit 3\n")
    term.pump(lambda: False, timeout=15)
    assert term.closed == 1000 and term.texts[-1] == {"type": "exit", "exit_code": 3, "reason": "ended"}
    term.close()
    status, read, _ = client("GET", f"{session['ws_path']}?after=0")
    assert status == 200 and read["session"]["status"] == "closed" and read["session"]["exit_code"] == 3
    assert read["session"]["cols"] == 100 and read["session"]["bytes_in"] > 20
    assert "hello-42" in base64.b64decode(read["output_b64"]).decode(errors="replace")
    with wb() as store:
        lines = [r["line"] for r in store._rows("SELECT line FROM box_events WHERE box_id = ? ORDER BY seq", (box_id,))]
    assert f"terminal {session['session_id']} opened by web:admin (local, 80x24)" in lines
    assert any(re.fullmatch(rf"terminal {session['session_id']} closed \(ended\): \d+ bytes in, \d+ bytes out, exit 3", line)
               for line in lines)
    assert not any("hello" in line or "stty" in line for line in lines)  # the keys typed are never stored


def test_the_terminal_also_reads_and_writes_over_plain_http_and_closes_on_delete(wb, serve):
    boxes = BoxController()
    ttys = TtySessions(boxes, mode="local", store_factory=wb)
    client, _ = serve(wb, box_controller=boxes, tty_sessions=ttys)
    box_id = _dry_box(wb)
    session = client("POST", f"/workbench/boxes/{box_id}/tty", {})[1]["session"]
    path = session["ws_path"]
    assert (session["cols"], session["rows"]) == (80, 24)
    assert client("POST", path, {"input": "echo via-$((1+1))-http\n", "cols": 120, "rows": 40})[0] == 200
    seen, after = b"", 0
    deadline = time.monotonic() + 10
    while b"via-2-http" not in seen and time.monotonic() < deadline:
        status, read, _ = client("GET", f"{path}?after={after}&wait_ms=1000")
        seen += base64.b64decode(read["output_b64"])
        after = read["next_offset"]
    assert b"via-2-http" in seen and read["session"]["cols"] == 120
    status, closed, _ = client("DELETE", path)
    assert status == 200 and closed["session"]["status"] == "closed" and closed["session"]["close_reason"] == "closed"
    assert client("POST", path, {"input": "x"})[1]["code"] == "session_closed"
    for bad, code in [({"input": "x" * 8193}, "invalid_body"), ({"cols": 80}, "invalid_body"), ({}, "invalid_body"),
                      ({"cols": 501, "rows": 10}, "invalid_body")]:
        assert client("POST", path, bad)[1]["code"] in (code, "session_closed")
    assert client("GET", f"{path}?wait_ms=9999")[0] == 400
    assert client("GET", f"/workbench/boxes/{box_id}/tty/tty-{'0' * 32}")[1]["code"] == "no_such_session"
    assert client("GET", f"/workbench/boxes/{box_id}/tty/nope")[1]["code"] == "invalid_session_id"


def test_the_terminal_is_off_by_default_bounded_and_closes_with_its_box(wb, serve):
    client, _ = serve(wb)
    box_id = _dry_box(wb)
    status, answer, _ = client("POST", f"/workbench/boxes/{box_id}/tty", {})
    assert (status, answer["code"]) == (503, "tty_disabled")
    boxes = BoxController()
    ttys = TtySessions(boxes, mode="local", store_factory=wb)
    client, port = serve(wb, box_controller=boxes, tty_sessions=ttys)
    one = client("POST", f"/workbench/boxes/{box_id}/tty", {})[1]["session"]
    client("POST", f"/workbench/boxes/{box_id}/tty", {})
    assert client("POST", f"/workbench/boxes/{box_id}/tty", {})[1]["code"] == "too_many_sessions"
    assert client("POST", f"/workbench/boxes/{box_id}/tty", {"cols": 0})[1]["code"] == "invalid_body"
    sock, reader = _upgrade_raw(port, one["ws_path"])
    sock.sendall(ws.encode(ws.BINARY, b"x" * 70_000, mask=True))  # past FRAME_MAX
    opcode, data = reader.message(require_mask=False, deadline=time.monotonic() + 10)
    while opcode != ws.CLOSE:
        opcode, data = reader.message(require_mask=False, deadline=time.monotonic() + 10)
    assert struct.unpack(">H", data[:2])[0] == 1009
    sock.close()
    sock, reader = _upgrade_raw(port, one["ws_path"])
    sock.sendall(ws.encode(ws.BINARY, b"unmasked"))
    opcode, data = reader.message(require_mask=False, deadline=time.monotonic() + 10)
    while opcode != ws.CLOSE:
        opcode, data = reader.message(require_mask=False, deadline=time.monotonic() + 10)
    assert struct.unpack(">H", data[:2])[0] == 1002
    sock.close()
    with pytest.raises(ws.WsError):  # the WebSocket needs the admin token too
        _upgrade_raw(port, one["ws_path"], token="wrong-" + "x" * 20)
    ttys.close_box(box_id)
    assert all(s["status"] == "closed" for s in
               (client("GET", f"/workbench/boxes/{box_id}/tty/{sid}")[1]["session"] for sid in
                [k for k in ttys._sessions]))


def test_an_idle_session_closes_itself(wb):
    boxes = BoxController()
    ttys = TtySessions(boxes, mode="local", store_factory=wb, idle_timeout=1)
    box_id = _dry_box(wb)
    with wb() as store:
        session = ttys.open(store, box_id, {})["session"]
    deadline = time.monotonic() + 10
    while ttys._sessions[session["session_id"]].status == "open" and time.monotonic() < deadline:
        time.sleep(0.1)
    assert ttys._sessions[session["session_id"]].close_reason == "idle"


def test_the_k8s_terminal_is_the_pod_s_exec_stream_with_stdin_and_a_tty(k8s, wb):
    _, _, state = k8s
    boxes = live(k8s)
    ttys = TtySessions(boxes, mode="k8s", store_factory=wb)
    with wb() as store:
        box_id = boxes.launch(store, {"agent_id": "builder"})["box"]["box_id"]
        session = ttys.open(store, box_id, {"cols": 90, "rows": 20}, actor="web:admin")["session"]
    query = state["tty_queries"][0]
    assert query["command"] == list(K8S_COMMAND) and query["tty"] == ["true"] and query["stdin"] == ["true"]
    assert query["container"] == ["box"] and "stderr" not in query
    sid = session["session_id"]
    ttys.send(box_id, sid, {"input": "hello\n", "cols": 100, "rows": 30})
    out, after = b"", 0
    deadline = time.monotonic() + 10
    while (b"hello" not in out or b"[size 100x30]" not in out) and time.monotonic() < deadline:
        read = ttys.read(box_id, sid, after, 500)
        out += base64.b64decode(read["output_b64"])
        after = read["next_offset"]
    assert b"[size 90x20]" in out and b"hello" in out and b"[size 100x30]" in out
    ttys.send(box_id, sid, {"input": "exit\n"})
    while ttys._sessions[sid].status == "open" and time.monotonic() < deadline:
        time.sleep(0.05)
    assert (ttys._sessions[sid].close_reason, ttys._sessions[sid].channel.exit_code) == ("ended", 0)
    with wb() as store, pytest.raises(BoxRefused) as dry:
        ttys.open(store, _dry_box(wb, controller=boxes), {})
    assert dry.value.code == "box_not_running"
    with pytest.raises(Exception):
        TtySessions(BoxController(), mode="k8s")  # k8s needs live boxes


def test_serve_refuses_a_local_terminal_off_loopback_and_box_tokens_without_a_key(tmp_path, monkeypatch, capsys):
    db = str(tmp_path / "s.sqlite")
    CheckpointStore(db).close()
    monkeypatch.setenv("SPEC58_TOKEN", TOKEN)
    monkeypatch.setenv("LOOP_ENGINE_BOX_TTY", "local")
    assert cli.main(["serve", "--db", db, "--host", "0.0.0.0", "--port", "0", "--bearer-token-env", "SPEC58_TOKEN"]) == 2
    assert "loopback only" in capsys.readouterr().err
    monkeypatch.setenv("LOOP_ENGINE_BOX_TTY", "off")
    monkeypatch.setenv("LOOP_ENGINE_BOX_TOKENS", "1")
    assert cli.main(["serve", "--db", db, "--host", "127.0.0.1", "--port", "0"]) == 2
    assert "refusing to start" in capsys.readouterr().err
    monkeypatch.setenv("LOOP_ENGINE_BOX_TOKENS", "0")
    monkeypatch.setenv("LOOP_ENGINE_BOX_WATCH_IMAGE", "ghcr.io/example/agent-box-watch:latest")
    assert cli.main(["serve", "--db", db, "--host", "127.0.0.1", "--port", "0"]) == 2
    assert "pinned by digest" in capsys.readouterr().err


# --- the watch: a loopback ttyd stub ---------------------------------------------------------------------------------------


class _Ttyd(socketserver.BaseRequestHandler):
    """ttyd's /ws as the relay sees it: the opening JSON first, then output ('0'), a title ('1') and preferences ('2')."""

    state: dict = {}

    def handle(self):
        s = self.state
        reader = ws.Reader(self.request.recv, self.request.settimeout)
        head = reader.until(b"\r\n\r\n").decode()
        s["heads"].append(head)
        key = re.search(r"(?im)^sec-websocket-key: *(\S+)", head).group(1)
        self.request.sendall(ws.server_answer(key, "tty"))
        opcode, init = reader.message(require_mask=True, deadline=time.monotonic() + 5)
        s["inits"].append(init)
        for message in (b"1watch title", b"2{}", b"0$ git status\r\n", b"0On branch main\r\n"):
            self.request.sendall(ws.encode(ws.BINARY, message))
        while True:
            try:
                opcode, data = reader.message(require_mask=True, deadline=time.monotonic() + 30)
            except (ws.WsClosed, TimeoutError, OSError):
                return
            if opcode == ws.CLOSE:
                return
            s["received"].append(data)


@pytest.fixture
def ttyd():
    _Ttyd.state = {"heads": [], "inits": [], "received": []}
    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), _Ttyd)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1], _Ttyd.state
    server.shutdown()
    server.server_close()


def test_the_watch_relay_shows_the_sidecar_s_output_and_never_forwards_a_byte_to_it(wb, serve, ttyd):
    port_ttyd, state = ttyd
    boxes = BoxController(watch_image=WATCH_IMAGE)
    watch = WatchRelay(boxes, mode="local", target=("127.0.0.1", port_ttyd))
    client, port = serve(wb, box_controller=boxes, watch_relay=watch)
    box_id = _dry_box(wb, controller=boxes, watch=True)
    plain = _dry_box(wb, controller=boxes)
    status, shot, _ = client("GET", f"/workbench/boxes/{box_id}/watch?snapshot=1")
    assert status == 200 and (shot["enabled"], shot["status"], shot["bind"], shot["port"]) == (True, "ready", "127.0.0.1", 7681)
    text = base64.b64decode(shot["snapshot_b64"]).decode()
    assert text == "$ git status\r\nOn branch main\r\n" and "watch title" not in text
    assert "GET /ws HTTP/1.1" in state["heads"][0] and "Sec-WebSocket-Protocol: tty" in state["heads"][0]
    assert json.loads(state["inits"][0]) == {"AuthToken": "", "columns": 120, "rows": 40}
    assert client("GET", f"/workbench/boxes/{box_id}/watch")[1]["snapshot_b64"] is None
    assert client("GET", f"/workbench/boxes/{plain}/watch")[1]["status"] == "disabled"
    assert client("GET", f"/workbench/boxes/{box_id}/watch?snapshot=2")[0] == 400
    view = WsClient(port, f"/workbench/boxes/{box_id}/watch")
    view.pump(lambda: "On branch main" in view.text())
    view.send(ws.BINARY, b"rm -rf /workspace\n")
    view.send(ws.TEXT, b'{"type":"input","data":"x"}')
    view.send(ws.PING, b"still-there")
    time.sleep(0.5)
    view.send(ws.CLOSE, ws.close_payload(1000))
    view.pump(lambda: False, timeout=5)
    view.close()
    time.sleep(0.3)
    assert view.closed == 1000 and state["received"] == []  # read-only: nothing the viewer sent reached the sidecar
    with pytest.raises(ws.WsError):  # a box without the sidecar has no relay to upgrade to
        _upgrade_raw(port, f"/workbench/boxes/{plain}/watch")


def test_the_watch_is_off_by_default_unavailable_without_its_image_and_unreachable_when_the_sidecar_is_down(wb, serve):
    client, _ = serve(wb)
    box_id = _dry_box(wb)
    answer = client("GET", f"/workbench/boxes/{box_id}/watch")[1]
    assert (answer["enabled"], answer["status"]) == (False, "disabled") and "LOOP_ENGINE_BOX_TTY" in answer["detail"]
    status, refused, _ = client("POST", "/workbench/boxes", {"agent_id": "builder", "dry_run": True, "watch": True})
    assert (status, refused["code"]) == (409, "watch_unavailable")
    boxes = BoxController(watch_image=WATCH_IMAGE)
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        dead = free.getsockname()[1]
    client, _ = serve(wb, box_controller=boxes, watch_relay=WatchRelay(boxes, mode="local", target=("127.0.0.1", dead)))
    box_id = _dry_box(wb, controller=boxes, watch=True)
    assert client("GET", f"/workbench/boxes/{box_id}/watch?snapshot=1")[1]["status"] == "unreachable"
    with pytest.raises(Exception):
        BoxController(watch_image="ghcr.io/example/agent-box-watch:latest")
    defaulted = BoxController(watch_image=WATCH_IMAGE, watch_default=True)
    with wb() as store:
        assert defaulted.launch(store, {"agent_id": "builder", "dry_run": True})["box"]["command_summary"].startswith("[watch] ")


@pytest.mark.parametrize("host", ["0.0.0.0", "192.0.2.10", "example.com", "::", "169.254.169.254", ""])
def test_the_watch_relay_refuses_every_target_but_loopback(host):
    with pytest.raises(WatchRefused) as exc:
        check_target(host, 7681)
    assert exc.value.code == "watch_target_not_loopback"
    with pytest.raises(WatchRefused):
        WatchRelay(BoxController(), mode="local", target=(host, 7681))
    assert check_target("127.0.0.1", 7681) == ("127.0.0.1", 7681) and check_target("::1", 7681) == ("::1", 7681)
    assert parse_target("[::1]:7681") == ("::1", 7681)
    with pytest.raises(Exception):
        WatchRelay.from_env(BoxController(), "local", {"LOOP_ENGINE_BOX_WATCH_TARGET": f"{host or 'x'}:7681"})


def test_the_portforward_stream_strips_each_channel_s_port_prefix_and_ends_on_an_error():
    a, b = socket.socketpair()
    port = struct.pack("<H", 7681)
    b.sendall(ws.encode(ws.BINARY, b"\x00" + port) + ws.encode(ws.BINARY, b"\x01" + port)
              + ws.encode(ws.BINARY, b"\x00HTTP/1.1 101") + ws.encode(ws.BINARY, b"\x01refused"))
    stream = _PortForwardStream(a, ws.Reader(a.recv, a.settimeout))
    stream.settimeout(5)
    assert stream.recv(100) == b"HTTP/1.1 101"
    assert stream.recv(100) == b""  # an error on channel 1 ends the stream
    stream.sendall(b"GET /ws")
    opcode, data = ws.Reader(b.recv, b.settimeout).message(require_mask=True, deadline=time.monotonic() + 5)
    assert data == b"\x00GET /ws"
    a.close()
    b.close()


def test_the_box_routes_log_only_their_own_names():
    assert api._logged_route("/workbench/boxes/bx-0123456789abcdef/tty/tty-" + "a" * 32) == "/workbench/boxes/*/tty/*"
    assert api._logged_route("/workbench/boxes/bx-0123456789abcdef/watch?snapshot=1") == "/workbench/boxes/*/watch"
    assert api._logged_route("/workbench/boxes/bx-0123456789abcdef/heartbeat") == "/workbench/boxes/*/heartbeat"


def test_spec_0058_needs_no_schema_change():
    """The token, the terminal and the watch keep nothing new in the database (spec 0058's design)."""
    db = sqlite3.connect(":memory:")
    from loop_engine.workbench import SQLITE_WORKBENCH_SCHEMA

    db.executescript(SQLITE_WORKBENCH_SCHEMA)
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert not any("token" in t or "tty" in t or "watch" in t for t in tables)
    assert get_box is not None and datetime is not None
