"""Spec 0045: the workbench's write-only secret vault (file, Kubernetes Secret and OpenBao KV v2 backends, each over
loopback only, the two HTTPS ones against a mock server with a throwaway CA made for the test), `vault:` references
through the resolver, the store and PostgreSQL's CHECKs, the /workbench/secrets routes and their hygiene, and
ontology.json's projection into loop.ontology_* (idempotent, drift-repairing, granted to facts_reader). On SQLite and
PostgreSQL 16 (conftest's `pg_server`) where a test takes a store.
"""

import base64
import contextlib
import datetime
import json
import os
import re
import shutil
import sqlite3
import ssl
import stat
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
import pytest
from psycopg import sql
from test_workbench import Client

from conftest import SERVICE

from loop_engine import api, ontology, secret_vault
from loop_engine.checkpoint import CheckpointStore
from loop_engine.cli import main
from loop_engine.ontology import (ENTITY_KINDS, PREDICATES, VERSION, projection_status, source_sha256,
                                  sync_ontology_projection)
from loop_engine.secret_resolver import (SecretResolutionError, describe_connector_secret_status,
                                         describe_provider_secret_status, resolve_connector_secret,
                                         resolve_provider_secret)
from loop_engine.secret_vault import (DisabledVault, FileVault, K8sSecretVault, OpenBaoVault, VaultError, check_value,
                                      hint_of)
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid, check_connector_secret_ref, check_secret_ref

TOKEN = "spec45-" + "t" * 24 + "-not-a-real-token"
# A made-up key, shaped like a provider's so every rule that looks for a key's shape sees one.
SECRET = "sk-ant-api03-" + "Q" * 20 + "spec45zz"
CONNECTOR_SECRET = "glsa_" + "R" * 24 + "conn9876"
SA_TOKEN = "sa-jwt-" + "j" * 24
NOW = datetime.datetime(2026, 12, 6, 12, 0, tzinfo=datetime.timezone.utc)
ANTHROPIC = {"provider_id": "anthropic", "display_name": "Anthropic", "kind": "anthropic",
             "base_url": "https://api.anthropic.com"}
GRAFANA = {"id": "grafana", "name": "Grafana", "kind": "grafana", "endpoint_url": "https://grafana.example.com"}


def clock():
    return NOW


# --- the rules -------------------------------------------------------------------------------------------------------------


def test_a_value_is_one_line_of_at_most_8192_bytes_and_a_refusal_never_repeats_it():
    assert check_value("  " + SECRET + " ") == SECRET
    assert check_value("\t " + SECRET + " \t") == SECRET  # spaces and tabs at the ends, as the web app trims them
    assert hint_of(check_value("  sk-test-1234567890abcd  ")) == "abcd"
    assert check_value("é" * 4096) == "é" * 4096  # 8,192 bytes of UTF-8
    for bad in ("", "   ", "a" * 8193, "é" * 4097, "ab\ncd", "ab\x00cd", "ab\rcd", "ab\tcd", "ab\x7fcd", 42, None):
        with pytest.raises(VaultError) as caught:
            check_value(bad)
        assert caught.value.code == "vault_invalid"
        if isinstance(bad, str) and len(bad) > 3:
            assert bad.strip() not in caught.value.detail


def test_the_hint_is_the_last_four_characters_only_of_a_value_of_twelve_or_more():
    assert hint_of("a" * 11) is None
    assert hint_of("abcdefgh1234") == "1234"
    assert hint_of(SECRET) == "45zz"


@pytest.mark.parametrize("namespace, slug", [("secrets", "a"), ("providers", "A"), ("providers", "-a"),
                                             ("providers", "a/b"), ("providers", "../x"), ("connectors", "a" * 65),
                                             (None, "a"), ("providers", None)])
def test_a_namespace_is_providers_or_connectors_and_a_slug_a_workbench_slug(tmp_path, namespace, slug):
    with pytest.raises(VaultError) as caught:
        FileVault(tmp_path / "v").put(namespace, slug, SECRET)
    assert caught.value.code == "vault_invalid"
    assert not (tmp_path / "v").exists()


def test_a_vault_reference_is_taken_in_its_own_namespace_and_a_raw_key_still_refused():
    assert check_secret_ref("vault:providers/anthropic") == "vault:providers/anthropic"
    assert check_connector_secret_ref("vault:connectors/grafana") == "vault:connectors/grafana"
    for bad in ("vault:connectors/grafana", "vault:providers/../x", "vault:providers/", "vault:providers/A",
                "vault:other/x", "vault:providers/a/b", SECRET, "vault:" + SECRET, "vault:providers/sk-ant-abcdefgh"):
        with pytest.raises(WorkbenchInvalid) as caught:
            check_secret_ref(bad)
        assert SECRET not in str(caught.value)
    with pytest.raises(WorkbenchInvalid):
        check_connector_secret_ref("vault:providers/anthropic")


# --- the file backend --------------------------------------------------------------------------------------------------------


def test_the_file_vault_writes_0600_files_in_0700_folders_by_rename_and_answers_no_value(tmp_path):
    vault = FileVault(tmp_path / "vault")
    answer = vault.put("providers", "anthropic", SECRET)
    assert answer == {"secret_ref": "vault:providers/anthropic", "stored": True, "hint": "45zz"}
    assert SECRET not in json.dumps(answer)
    assert stat.S_IMODE(os.stat(tmp_path / "vault").st_mode) == 0o700
    assert stat.S_IMODE(os.stat(tmp_path / "vault" / "providers").st_mode) == 0o700
    assert stat.S_IMODE(os.stat(tmp_path / "vault" / "providers" / "anthropic").st_mode) == 0o600
    assert vault.get("providers", "anthropic") == SECRET
    assert vault.put("providers", "anthropic", "short-key")["hint"] is None  # replaced, and too short for a hint
    assert vault.get("providers", "anthropic") == "short-key"
    assert sorted(os.listdir(tmp_path / "vault" / "providers")) == ["anthropic"]  # no temporary file left
    vault.put("connectors", "grafana", CONNECTOR_SECRET)
    assert vault.status() == {"backend": "file", "writable": True,
                              "refs": ["vault:providers/anthropic", "vault:connectors/grafana"]}
    assert vault.delete("providers", "anthropic") == {"secret_ref": "vault:providers/anthropic", "deleted": True}
    assert vault.get("providers", "anthropic") is None
    assert vault.delete("providers", "anthropic")["deleted"] is True  # removing what is not there is the same answer
    assert vault.refs() == ["vault:connectors/grafana"]


def test_the_file_vault_never_follows_a_link(tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "anthropic").write_text("not-the-vaults-value-123")
    root = tmp_path / "vault"
    root.mkdir(mode=0o700)
    os.symlink(outside, root / "providers")
    vault = FileVault(root)
    with pytest.raises(VaultError):
        vault.get("providers", "anthropic")
    with pytest.raises(VaultError):
        vault.put("providers", "anthropic", SECRET)
    assert (outside / "anthropic").read_text() == "not-the-vaults-value-123"
    shutil.rmtree(root)
    root.mkdir(mode=0o700)
    (root / "providers").mkdir(mode=0o700)
    os.symlink(outside / "anthropic", root / "providers" / "anthropic")
    with pytest.raises(VaultError):
        vault.get("providers", "anthropic")


def test_the_disabled_vault_refuses_writes_and_reports_itself():
    vault = DisabledVault()
    assert vault.status() == {"backend": "disabled", "writable": False, "refs": []}
    for call in (lambda: vault.put("providers", "a", SECRET), lambda: vault.delete("providers", "a"),
                 lambda: vault.resolve("vault:providers/a")):
        with pytest.raises(VaultError) as caught:
            call()
        assert caught.value.code == "vault_disabled"


def test_the_backend_comes_from_the_environment_and_a_bad_setting_is_refused(tmp_path):
    assert isinstance(secret_vault.from_env({}), DisabledVault)
    assert isinstance(secret_vault.from_env({"LOOP_ENGINE_VAULT_BACKEND": "file",
                                             "LOOP_ENGINE_VAULT_DIR": str(tmp_path)}), FileVault)
    assert isinstance(secret_vault.from_env({"LOOP_ENGINE_VAULT_BACKEND": "file", "LOOP_ENGINE_VAULT_DIR": str(tmp_path)},
                                            backend="disabled"), DisabledVault)
    for env in ({"LOOP_ENGINE_VAULT_BACKEND": "s3"}, {"LOOP_ENGINE_VAULT_BACKEND": "file"},
                {"LOOP_ENGINE_VAULT_BACKEND": "openbao", "LOOP_ENGINE_VAULT_ADDR": "http://bao.example.com",
                 "LOOP_ENGINE_VAULT_ROLE": "hub"},
                {"LOOP_ENGINE_VAULT_BACKEND": "openbao", "LOOP_ENGINE_VAULT_ADDR": "https://bao.example.com"},
                {"LOOP_ENGINE_VAULT_BACKEND": "k8s-secret", "LOOP_ENGINE_VAULT_SA_DIR": str(tmp_path / "none")}):
        with pytest.raises(VaultError):
            secret_vault.from_env(env)


# --- the two HTTPS backends, against a loopback mock with its own CA ---------------------------------------------------------


@pytest.fixture(scope="module")
def tls(tmp_path_factory):
    """A throwaway self-signed certificate for localhost and 127.0.0.1, made now and never kept."""
    openssl = shutil.which("openssl")
    if openssl is None:
        pytest.skip("openssl is not installed")
    where = tmp_path_factory.mktemp("tls")
    cert, key = where / "cert.pem", where / "key.pem"
    subprocess.run([openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(key), "-out", str(cert),
                    "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
                   check=True, capture_output=True, timeout=60)
    return str(cert), str(key)


class _Mock(BaseHTTPRequestHandler):
    """A Kubernetes API server's Secret routes and OpenBao's Kubernetes login and KV v2 routes, in memory."""

    state: dict = {}

    def log_message(self, *args):
        pass

    def _answer(self, status, body=None):
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        return json.loads(self.rfile.read(length)) if length else None

    def _handle(self, method):
        s = self.state
        body = self._body()
        s["seen"].append((method, self.path, self.headers.get("Content-Type")))
        if self.path == "/redirect/v1/auth/kubernetes/login":
            self.send_response(302)
            self.send_header("Location", "https://example.com/")
            self.send_header("Content-Length", "0")
            return self.end_headers()
        k8s = "/api/v1/namespaces/hub/secrets"
        if self.path.startswith(k8s):
            if self.headers.get("Authorization") != f"Bearer {SA_TOKEN}":
                return self._answer(401, {"message": "Unauthorized"})
            secret = s.get("secret")
            if method == "POST" and self.path == k8s:
                s["secret"] = {"metadata": body["metadata"], "data": dict(body["data"])}
                return self._answer(201, s["secret"])
            if self.path != f"{k8s}/workbench-secrets":
                return self._answer(404, {})
            if secret is None:
                return self._answer(404, {"message": "not found"})
            if method == "GET":
                return self._answer(200, secret)
            if method == "PATCH":
                assert self.headers.get("Content-Type") == "application/merge-patch+json"
                for k, v in body["data"].items():
                    if v is None:
                        secret["data"].pop(k, None)
                    else:
                        secret["data"][k] = v
                return self._answer(200, secret)
        if self.path == "/v1/auth/kubernetes/login" and method == "POST":
            s["logins"] += 1
            if body != {"role": "hub-workbench", "jwt": SA_TOKEN}:
                return self._answer(403, {"errors": ["permission denied"]})
            s["token"] = f"bao-token-{s['logins']}"
            return self._answer(200, {"auth": {"client_token": s["token"], "lease_duration": 600}})
        if self.path.startswith("/v1/secret/"):
            if self.headers.get("X-Vault-Token") != s.get("token"):
                return self._answer(403, {"errors": ["permission denied"]})
            kind, _, rest = self.path[len("/v1/secret/"):].partition("/")
            if not rest.startswith("c1/workbench/"):
                return self._answer(404, {"errors": []})
            key = rest[len("c1/workbench/"):]
            kv = s["kv"]
            if kind == "data" and method == "GET":
                return self._answer(200, {"data": {"data": {"value": kv[key]}}}) if key in kv else self._answer(404, {"errors": []})
            if kind == "data" and method == "POST":
                kv[key] = body["data"]["value"]
                return self._answer(200, {"data": {"version": 1}})
            if kind == "metadata" and method == "DELETE":
                if s.get("metadata_forbidden"):
                    return self._answer(403, {"errors": ["permission denied"]})
                kv.pop(key, None)
                return self._answer(204)
            if kind == "data" and method == "DELETE":
                kv.pop(key, None)
                return self._answer(204)
            if kind == "metadata" and method == "LIST":
                keys = [k.split("/", 1)[1] for k in kv if k.startswith(key + "/")]
                return self._answer(200, {"data": {"keys": keys}}) if keys else self._answer(404, {"errors": []})
        return self._answer(404, {})

    def do_GET(self):  # noqa: N802
        self._handle("GET")

    def do_POST(self):  # noqa: N802
        self._handle("POST")

    def do_PATCH(self):  # noqa: N802
        self._handle("PATCH")

    def do_DELETE(self):  # noqa: N802
        self._handle("DELETE")

    def do_LIST(self):  # noqa: N802
        self._handle("LIST")


@pytest.fixture
def mock(tls):
    cert, key = tls
    _Mock.state = {"seen": [], "kv": {}, "logins": 0, "secret": None}
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Mock)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"https://127.0.0.1:{server.server_address[1]}", cert, _Mock.state
    server.shutdown()
    server.server_close()


@pytest.fixture
def sa_token(tmp_path):
    path = tmp_path / "token"
    path.write_text(SA_TOKEN + "\n")
    return str(path)


def test_the_k8s_secret_vault_creates_patches_reads_lists_and_removes_keys_of_one_secret(mock, sa_token):
    url, ca, state = mock
    vault = K8sSecretVault(url, namespace="hub", token_file=sa_token, ca_file=ca)
    assert vault.get("providers", "anthropic") is None and vault.refs() == []
    assert vault.put("providers", "anthropic", SECRET) == {
        "secret_ref": "vault:providers/anthropic", "stored": True, "hint": "45zz"}
    assert state["secret"]["metadata"]["name"] == "workbench-secrets"  # made on the first write
    vault.put("connectors", "grafana", CONNECTOR_SECRET)
    assert base64.b64decode(state["secret"]["data"]["providers__anthropic"]).decode() == SECRET
    assert vault.get("providers", "anthropic") == SECRET
    assert vault.resolve("vault:connectors/grafana") == CONNECTOR_SECRET
    assert vault.status() == {"backend": "k8s-secret", "writable": True,
                              "refs": ["vault:providers/anthropic", "vault:connectors/grafana"]}
    assert vault.delete("providers", "anthropic")["deleted"] is True
    assert "providers__anthropic" not in state["secret"]["data"]
    assert ("PATCH", "/api/v1/namespaces/hub/secrets/workbench-secrets", "application/merge-patch+json") in state["seen"]
    assert vault.get("providers", "anthropic") is None


def test_the_k8s_secret_vault_trusts_only_its_ca_and_says_nothing_of_the_value_when_refused(mock, sa_token, tmp_path):
    url, ca, state = mock
    other = K8sSecretVault(url, namespace="hub", token_file=sa_token, ca_file=None)  # the system's CAs, not the mock's
    with pytest.raises(VaultError) as caught:
        other.put("providers", "anthropic", SECRET)
    assert caught.value.code == "vault_unavailable" and SECRET not in str(caught.value)
    bad = tmp_path / "bad-token"
    bad.write_text("not-the-token")
    refused = K8sSecretVault(url, namespace="hub", token_file=str(bad), ca_file=ca)
    with pytest.raises(VaultError) as caught:
        refused.put("providers", "anthropic", SECRET)
    assert "401" in caught.value.detail and SECRET not in caught.value.detail
    with pytest.raises(VaultError):
        K8sSecretVault(url.replace("https", "http"), namespace="hub", token_file=sa_token, ca_file=ca)
    with pytest.raises(VaultError):
        K8sSecretVault(url, namespace="Not_A_Name", token_file=sa_token, ca_file=ca)


def test_the_openbao_vault_signs_in_with_the_service_account_and_keeps_kv_v2_secrets(mock, sa_token):
    url, ca, state = mock
    vault = OpenBaoVault(url, ca_file=ca, role="hub-workbench", jwt_file=sa_token)
    assert vault.put("providers", "anthropic", SECRET)["hint"] == "45zz"
    vault.put("connectors", "grafana", CONNECTOR_SECRET)
    assert state["kv"] == {"providers/anthropic": SECRET, "connectors/grafana": CONNECTOR_SECRET}
    assert ("POST", "/v1/secret/data/c1/workbench/providers/anthropic", "application/json") in state["seen"]
    assert vault.get("providers", "anthropic") == SECRET
    assert vault.status() == {"backend": "openbao", "writable": True,
                              "refs": ["vault:providers/anthropic", "vault:connectors/grafana"]}
    assert state["logins"] == 1  # the token is kept until its lease nears its end
    state["token"] = "rotated-elsewhere"  # the token was revoked: a 403, one sign-in again, and the call goes through
    assert vault.get("connectors", "grafana") == CONNECTOR_SECRET and state["logins"] == 2
    assert vault.delete("providers", "anthropic")["deleted"] is True
    assert ("DELETE", "/v1/secret/metadata/c1/workbench/providers/anthropic", None) in state["seen"]
    state["metadata_forbidden"] = True  # a policy without metadata delete: the data path's delete instead
    assert vault.delete("connectors", "grafana")["deleted"] is True and state["kv"] == {}
    assert vault.get("providers", "anthropic") is None and vault.refs() == []


def test_the_openbao_vault_refuses_a_wrong_role_a_redirect_and_plain_http(mock, sa_token):
    url, ca, state = mock
    with pytest.raises(VaultError) as caught:
        OpenBaoVault(url, ca_file=ca, role="other-role", jwt_file=sa_token).put("providers", "a", SECRET)
    assert caught.value.code == "vault_unavailable" and SECRET not in caught.value.detail
    with pytest.raises(VaultError) as caught:
        OpenBaoVault(url + "/redirect", ca_file=ca, role="hub-workbench", jwt_file=sa_token).get("providers", "a")
    assert "redirect" in caught.value.detail
    assert not any(path == "/" for _, path, _ in state["seen"])
    with pytest.raises(VaultError):
        OpenBaoVault(url.replace("https", "http"), ca_file=ca, role="hub-workbench", jwt_file=sa_token)


@pytest.mark.parametrize("field", ["auth_mount", "kv_mount", "prefix"])
@pytest.mark.parametrize("value", [".", "..", "a/..", "../a", "a/./b", "c1/../../sys", "/a", "a/", "a//b", "", ".hidden",
                                   "a b", "a" * 64])
def test_the_openbao_vault_refuses_a_mount_or_prefix_that_is_not_plain_path_segments(sa_token, field, value):
    with pytest.raises(VaultError) as caught:
        OpenBaoVault("https://127.0.0.1:1", ca_file=None, role="hub-workbench", jwt_file=sa_token, **{field: value})
    assert caught.value.code == "vault_unavailable"


def test_the_openbao_vault_takes_plain_mounts_and_a_prefix_of_up_to_eight_segments(sa_token):
    OpenBaoVault("https://127.0.0.1:1", ca_file=None, role="hub-workbench", jwt_file=sa_token, auth_mount="k8s-lab",
                 kv_mount="kv.v2", prefix="/".join(["a1"] * 8))
    with pytest.raises(VaultError):
        OpenBaoVault("https://127.0.0.1:1", ca_file=None, role="hub-workbench", jwt_file=sa_token,
                     prefix="/".join(["a1"] * 9))


def test_resolve_secret_reads_each_backend_end_to_end_for_a_provider_and_a_connector(mock, sa_token, tmp_path):
    url, ca, _ = mock
    for vault in (FileVault(tmp_path / "v"), K8sSecretVault(url, namespace="hub", token_file=sa_token, ca_file=ca),
                  OpenBaoVault(url, ca_file=ca, role="hub-workbench", jwt_file=sa_token)):
        assert describe_provider_secret_status("anthropic", "https://api.anthropic.com", "vault:providers/anthropic",
                                               vault=vault) == "not_mounted"
        vault.put("providers", "anthropic", SECRET)
        vault.put("connectors", "grafana", CONNECTOR_SECRET)
        assert resolve_provider_secret("anthropic", "https://api.anthropic.com", "vault:providers/anthropic",
                                       vault=vault) == SECRET
        assert describe_provider_secret_status("anthropic", "https://api.anthropic.com", "vault:providers/anthropic",
                                               vault=vault) == "ready"
        assert resolve_connector_secret("vault:connectors/grafana", vault=vault) == CONNECTOR_SECRET
        assert describe_connector_secret_status("vault:connectors/grafana", vault=vault) == "ready"
        assert secret_vault.resolve_secret("vault:providers/anthropic", vault) == SECRET
        with pytest.raises(SecretResolutionError) as caught:  # a key is still pinned to its provider's endpoint
            resolve_provider_secret("anthropic", "https://elsewhere.example.com", "vault:providers/anthropic",
                                    vault=vault)
        assert caught.value.code == "secret_ref_disallowed"
        vault.delete("providers", "anthropic")
        with pytest.raises(SecretResolutionError) as caught:
            resolve_provider_secret("anthropic", "https://api.anthropic.com", "vault:providers/anthropic", vault=vault)
        assert caught.value.code == "secret_not_mounted" and SECRET not in caught.value.detail
    assert describe_provider_secret_status("anthropic", "https://api.anthropic.com", "vault:providers/anthropic",
                                           vault=DisabledVault()) == "not_mounted"


# --- the stores and PostgreSQL ------------------------------------------------------------------------------------------------


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "wb45.sqlite")
        made = lambda: SqliteWorkbenchStore(path, clock=clock)  # noqa: E731
        made.kind, made.where = "sqlite", path
        return made
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    made = lambda: PgWorkbenchStore(dsn, clock=clock)  # noqa: E731
    made.kind, made.where = "pg", dsn
    return made


def pg(dsn: str, statement, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


def every_stored_text(factory) -> str:
    """Every row of every table of the store's database, as text: what a dump would show."""
    if factory.kind == "sqlite":
        con = sqlite3.connect(factory.where)
        try:
            tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
            return "\n".join(repr(row) for t in tables for row in con.execute(f'SELECT * FROM "{t}"'))
        finally:
            con.close()
    tables = [r[0] for r in pg(factory.where, "SELECT table_name FROM information_schema.tables"
                                              " WHERE table_schema = 'loop'")]
    return "\n".join(r[0] for t in tables for r in pg(
        factory.where, sql.SQL("SELECT row_to_json(t)::text FROM loop.{} t").format(sql.Identifier(t))))


def test_a_provider_and_a_connector_keep_a_vault_reference_and_never_the_key(factory):
    with factory() as store:
        made = store.upsert_provider({**ANTHROPIC, "secret_ref": "vault:providers/anthropic", "key_hint": "••••45zz"},
                                     mode="create")
        assert (made["secret_ref"], made["key_hint"]) == ("vault:providers/anthropic", "••••45zz")
        conn = store.create_connector({**GRAFANA, "secret_ref": "vault:connectors/grafana"})
        assert conn["secret_ref"] == "vault:connectors/grafana"
        for bad in ("vault:connectors/anthropic", SECRET):
            with pytest.raises(WorkbenchInvalid):
                store.upsert_provider({"provider_id": "anthropic", "secret_ref": bad}, mode="update")
        with pytest.raises(WorkbenchInvalid):
            store.update_connector({"id": "grafana", "secret_ref": "vault:providers/grafana"})


def test_postgres_takes_a_vault_reference_in_its_own_namespace_and_still_refuses_a_key(pg_db):
    provider = ("INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, secret_ref)"
                " VALUES (%s, 'P', 'openai_compatible', 'https://llm.example.com', %s)")
    pg(pg_db, provider, "ok", "vault:providers/ok")
    for i, ref in enumerate(("vault:connectors/ok", "vault:providers/sk-ant-abcdefgh", "vault:providers/../x",
                             "vault:providers/" + "a" * 40, "vault:" + SECRET, SECRET, "vault:providers/Upper")):
        with pytest.raises(psycopg.errors.CheckViolation):
            pg(pg_db, provider, f"bad{i}", ref)
    connector = ("INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url, secret_ref)"
                 " VALUES (%s, 'C', 'grafana', 'https://grafana.example.com', %s)")
    pg(pg_db, connector, "ok", "vault:connectors/ok")
    for i, ref in enumerate(("vault:providers/ok", "vault:connectors/ghp_abcdefgh", SECRET)):
        with pytest.raises(psycopg.errors.CheckViolation):
            pg(pg_db, connector, f"bad{i}", ref)
    pg(pg_db, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor, summary)"
              " VALUES ('secret', 'providers/ok', 'updated', 'api', 'secret saved')")


def test_migrating_a_spec_0044_database_keeps_every_row_and_runs_twice(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg(dsn, (SERVICE / "tests" / "loop_schema_before_0045.sql").read_text(encoding="utf-8"))
        pg(dsn, "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, secret_ref)"
                " VALUES ('o', 'O', 'openai', 'https://api.openai.com', 'env:OPENAI_API_KEY')")
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('provider', 'o', 'created', 'api')")
        with pytest.raises(psycopg.errors.CheckViolation):  # before 0045: no vault: reference
            pg(dsn, "UPDATE loop.workbench_providers SET secret_ref = 'vault:providers/o'")
        assert pg(dsn, "SELECT to_regclass('loop.ontology_meta') IS NULL") == [(True,)]
        for _ in range(2):
            pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        assert pg(dsn, "SELECT provider_id, secret_ref FROM loop.workbench_providers") == [("o", "env:OPENAI_API_KEY")]
        assert pg(dsn, "SELECT count(*) FROM loop.workbench_changes") == [(1,)]
        pg(dsn, "UPDATE loop.workbench_providers SET secret_ref = 'vault:providers/o'")
        names = {r[0] for r in pg(dsn, "SELECT conname FROM pg_constraint WHERE conrelid = 'loop.workbench_providers'::regclass")}
        assert {"workbench_providers_no_key", "workbench_providers_secret_ref_check"} <= names
        from loop_engine.pg_checkpoint import PgWorkbenchStore

        with PgWorkbenchStore(dsn) as store:
            assert sync_ontology_projection(store)["changed"] is True
            store.record_secret_change("providers", "o", "updated")
    finally:
        pg_server.drop_db(name)


def test_sqlite_an_old_file_gains_the_secret_change_kind_and_the_projection_tables_and_keeps_its_rows(tmp_path):
    path = str(tmp_path / "old.sqlite")
    with SqliteWorkbenchStore(path) as store:
        store.upsert_provider({**ANTHROPIC, "secret_ref": "env:ANTHROPIC_API_KEY"}, mode="create")
    con = sqlite3.connect(path)  # make the file as spec 0044 left it: the old entity_kind CHECK, no projection
    old = con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_changes'").fetchone()[0]
    con.executescript("PRAGMA legacy_alter_table = ON; DROP TABLE ontology_meta; DROP TABLE ontology_kinds;"
                      " DROP TABLE ontology_predicates; ALTER TABLE workbench_changes RENAME TO wc_old;"
                      + old.replace(", 'secret'", "") + "; INSERT INTO workbench_changes SELECT * FROM wc_old;"
                      " DROP TABLE wc_old;")
    con.close()
    with SqliteWorkbenchStore(path) as store:
        store.record_secret_change("providers", "anthropic", "updated", actor="web:admin")
        trail = store.list_changes()["changes"]
        assert [(c["entity_kind"], c["op"]) for c in trail] == [("secret", "updated"), ("provider", "created")]
        assert sync_ontology_projection(store)["changed"] is True


# --- the routes and their hygiene ---------------------------------------------------------------------------------------------


@pytest.fixture
def serve():
    servers = []

    def start(factory, vault, quiet=True):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=quiet, workbench_factory=factory,
                                 vault=vault)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], TOKEN)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_the_secret_routes_write_list_and_remove_and_no_answer_or_row_ever_holds_the_value(serve, factory, tmp_path,
                                                                                            capsys):
    vault = FileVault(tmp_path / "vault")
    call = serve(factory, vault, quiet=False)
    actor = {"X-Central-Hub-Actor": "web:admin"}
    assert call("GET", "/workbench/secrets/status")[:2] == (200, {"backend": "file", "writable": True, "refs": []})
    status, body, headers = call("POST", "/workbench/secrets",
                                 {"namespace": "providers", "slug": "anthropic", "value": SECRET}, headers=actor)
    assert (status, body) == (201, {"secret_ref": "vault:providers/anthropic", "stored": True, "hint": "45zz"})
    assert headers["Cache-Control"] == "no-store"
    status, body, _ = call("POST", "/workbench/providers", {**ANTHROPIC, "secret_ref": body["secret_ref"],
                                                             "key_hint": "••••" + body["hint"]}, headers=actor)
    assert (status, body["provider"]["secret_status"]) == (201, "ready")
    call("POST", "/workbench/secrets", {"namespace": "connectors", "slug": "grafana", "value": CONNECTOR_SECRET},
         headers=actor)
    status, body, _ = call("POST", "/workbench/connectors", {**GRAFANA, "secret_ref": "vault:connectors/grafana"})
    assert (status, body["connector"]["secret_status"]) == (201, "ready")
    assert call("GET", "/workbench/secrets/status")[1]["refs"] == ["vault:providers/anthropic",
                                                                   "vault:connectors/grafana"]
    assert call("DELETE", "/workbench/secrets/providers/anthropic", headers=actor)[:2] == (
        200, {"secret_ref": "vault:providers/anthropic", "deleted": True})
    assert call("GET", "/workbench/providers")[1]["providers"][0]["secret_status"] == "not_mounted"
    trail = call("GET", "/workbench/changes?kind=secret")[1]["changes"]
    assert [(c["entity_id"], c["op"], c["summary"], c["actor"]) for c in trail] == [
        ("providers/anthropic", "deleted", "secret removed", "web:admin"),
        ("connectors/grafana", "updated", "secret saved", "web:admin"),
        ("providers/anthropic", "updated", "secret saved", "web:admin")]
    stored = every_stored_text(factory)
    for text in (SECRET, CONNECTOR_SECRET, SECRET[:-4], base64.b64encode(SECRET.encode()).decode()):
        assert text not in stored
    assert "45zz" not in json.dumps(trail)  # the hint is on the provider row the admin saved, never on the trail
    logged = capsys.readouterr().err
    assert "/workbench/secrets" in logged and "anthropic" not in logged
    assert SECRET not in logged and CONNECTOR_SECRET not in logged


@pytest.mark.parametrize("body", [
    {"namespace": "secrets", "slug": "a", "value": SECRET}, {"namespace": "providers", "slug": "A", "value": SECRET},
    {"namespace": "providers", "slug": "a", "value": ""}, {"namespace": "providers", "slug": "a", "value": "x" * 8193},
    {"namespace": "providers", "slug": "a", "value": SECRET + "\n" + SECRET},
    {"namespace": "providers", "slug": "a", "value": SECRET + "\x00"},
    {"namespace": "providers", "slug": "a", "value": SECRET, "extra": 1}, {"namespace": "providers", "slug": "a"},
])
def test_a_bad_write_is_400_and_never_echoes_the_value(serve, tmp_path, body):
    path = str(tmp_path / "wb.sqlite")
    call = serve(lambda: SqliteWorkbenchStore(path), FileVault(tmp_path / "vault"))
    status, answer, _ = call("POST", "/workbench/secrets", body)
    assert status == 400 and SECRET not in json.dumps(answer) and "x" * 100 not in json.dumps(answer)
    assert not (tmp_path / "vault").exists()
    with SqliteWorkbenchStore(path) as store:
        assert store.list_changes()["changes"] == []  # nothing written, nothing recorded


def test_the_routes_refuse_a_disabled_vault_bad_paths_methods_and_a_missing_token(serve, tmp_path):
    path = str(tmp_path / "wb.sqlite")
    call = serve(lambda: SqliteWorkbenchStore(path), DisabledVault())
    assert call("GET", "/workbench/secrets/status")[:2] == (200, {"backend": "disabled", "writable": False, "refs": []})
    status, body, _ = call("POST", "/workbench/secrets", {"namespace": "providers", "slug": "a", "value": SECRET})
    assert (status, body["code"]) == (503, "vault_disabled") and SECRET not in json.dumps(body)
    assert call("DELETE", "/workbench/secrets/providers/a")[0] == 503
    with SqliteWorkbenchStore(path) as store:
        assert store.list_changes()["changes"] == []  # the refused write rolled its trail row back
    assert call("DELETE", "/workbench/secrets/other/a")[0] == 400
    assert call("GET", "/workbench/secrets")[0] == 405
    assert call("POST", "/workbench/secrets/status", {})[0] == 405
    assert call("GET", "/workbench/secrets/a/b/c")[0] == 404
    assert call("GET", "/workbench/secrets/status?x=1")[0] == 400
    assert call("POST", "/workbench/secrets", {"namespace": "providers", "slug": "a", "value": SECRET},
                headers={"Authorization": "Bearer wrong"})[0] == 401


# --- the ontology's projection ------------------------------------------------------------------------------------------------


def test_the_projection_is_written_once_and_then_a_no_op_and_answers_its_rows(factory):
    with factory() as store:
        first = sync_ontology_projection(store)
        assert first["changed"] is True and first["sha256"] == source_sha256()
        assert (first["kind_count"], first["predicate_count"]) == (len(ENTITY_KINDS), len(PREDICATES))
        again = sync_ontology_projection(store)
        assert again["changed"] is False and again["synced_at"] == first["synced_at"]
        kinds = store._rows("SELECT kind, label, version FROM ontology_kinds ORDER BY kind", ())
        assert [k["kind"] for k in kinds] == sorted(k["kind"] for k in ENTITY_KINDS)
        assert {k["version"] for k in kinds} == {VERSION}
        status = store._rows("SELECT predicate, subject_kinds_json, object_kinds_json, object_scalar, cardinality"
                             " FROM ontology_predicates WHERE predicate = 'status'", ())[0]
        assert (json.loads(status["subject_kinds_json"]), json.loads(status["object_kinds_json"]),
                bool(status["object_scalar"]), status["cardinality"]) == ("*", [], True, "one")
    state = projection_status(factory)
    assert (state["db_projected"], state["in_sync"], state["db_sha256"]) == (True, True, source_sha256())


def test_a_drifted_or_stale_projection_is_detected_and_replaced_whole(factory):
    with factory() as store:
        sync_ontology_projection(store)
        store._write("UPDATE ontology_kinds SET label = 'Changed by hand' WHERE kind = 'svc'", ())
    assert projection_status(factory)["in_sync"] is False
    with factory() as store:
        assert sync_ontology_projection(store)["changed"] is True
        # An older version's rows: a kind the source no longer has, and its meta row.
        with store._tx():
            store._write("DELETE FROM ontology_meta", ())
            store._insert("ontology_meta", {"version": "1.0", "sha256": "0" * 64, "kind_count": 15,
                                            "predicate_count": len(PREDICATES), "synced_at": NOW})
            store._insert("ontology_kinds", {"kind": "legacy", "label": "Legacy", "description": "gone",
                                             "version": "1.0", "synced_at": NOW})
    state = projection_status(factory)
    assert (state["db_projected"], state["in_sync"], state["db_sha256"]) == (False, False, "0" * 64)
    with factory() as store:
        assert sync_ontology_projection(store)["changed"] is True
        assert store._rows("SELECT count(*) AS n FROM ontology_kinds WHERE kind = 'legacy'", ())[0]["n"] == 0
        assert [m["version"] for m in store._rows("SELECT version FROM ontology_meta", ())] == [VERSION]
    assert projection_status(factory)["in_sync"] is True


def test_a_changed_ontology_json_replaces_the_rows_of_the_old_one(factory, monkeypatch):
    with factory() as store:
        sync_ontology_projection(store)
    extra = {"kind": "zone", "description": "A network zone", "examples": ["zone:lab"]}
    monkeypatch.setattr(ontology, "ENTITY_KINDS", ENTITY_KINDS + (extra,))
    monkeypatch.setitem(ontology.ONTOLOGY, "entity_kinds", list(ENTITY_KINDS) + [extra])
    assert projection_status(factory)["in_sync"] is False
    with factory() as store:
        result = sync_ontology_projection(store)
        assert result["changed"] is True and result["kind_count"] == len(ENTITY_KINDS) + 1
        assert result["sha256"] == source_sha256()
        assert store._rows("SELECT label FROM ontology_kinds WHERE kind = 'zone'", ())[0]["label"] == "zone"


def test_get_ontology_says_whether_the_store_holds_its_projection(serve, factory):
    call = serve(factory, DisabledVault())
    status, body, _ = call("GET", "/workbench/ontology")
    assert status == 200 and body["version"] == VERSION and body["predicates"]
    assert (body["db_projected"], body["projection"]["in_sync"], body["projection"]["source_sha256"]) == (
        False, False, source_sha256())
    with factory() as store:
        sync_ontology_projection(store)
    body = call("GET", "/workbench/ontology")[1]
    assert (body["db_projected"], body["db_sha256"], body["projection"]["in_sync"]) == (True, source_sha256(), True)
    assert body["synced_at"] == NOW.isoformat(timespec="microseconds")


def test_the_grants_give_facts_reader_select_and_facts_loader_replace_on_the_projection(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        with pg_server.admin() as con:
            for role in ("facts_reader", "facts_loader"):
                con.execute(f"DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN"
                            f" CREATE ROLE {role} NOLOGIN; END IF; END $$")
        pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        pg(dsn, "GRANT USAGE ON SCHEMA loop TO facts_reader, facts_loader")  # the platform's grant, made here

        def rights(role, table):
            return pg(dsn, "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) FROM"
                           " information_schema.role_table_grants WHERE grantee = %s AND table_schema = 'loop'"
                           " AND table_name = %s", role, table)[0][0]

        for table in ("ontology_meta", "ontology_kinds", "ontology_predicates"):
            assert rights("facts_reader", table) == "SELECT"
            assert rights("facts_loader", table) == "DELETE,INSERT,SELECT,UPDATE"
        from loop_engine.pg_checkpoint import PgWorkbenchStore

        with PgWorkbenchStore(dsn) as store:
            sync_ontology_projection(store)
        with psycopg.connect(dsn, autocommit=True) as con:  # read as facts_reader itself
            con.execute("SET ROLE facts_reader")
            assert con.execute("SELECT count(*) FROM loop.ontology_kinds").fetchone() == (len(ENTITY_KINDS),)
            assert con.execute("SELECT sha256 FROM loop.ontology_meta").fetchone() == (source_sha256(),)
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                con.execute("DELETE FROM loop.ontology_kinds")
    finally:
        pg_server.drop_db(name)


def test_the_ontology_sync_command_writes_once_then_reports_in_sync(tmp_path, capsys):
    path = str(tmp_path / "wb.sqlite")
    assert main(["ontology-sync", "--db", path, "--json"]) == 0
    first = json.loads(capsys.readouterr().out)
    assert first["changed"] is True and first["sha256"] == source_sha256()
    assert main(["ontology-sync", "--db", path]) == 0
    assert "already in sync, nothing written" in capsys.readouterr().out
    assert main(["ontology-sync"]) == 2


def test_serve_syncs_the_projection_at_its_start_and_names_its_vault(tmp_path):
    db = str(tmp_path / "serve.sqlite")
    CheckpointStore(db).close()
    env = {**os.environ, "PYTHONPATH": str(SERVICE / "src"), "LOOP_ENGINE_VAULT_BACKEND": "file",
           "LOOP_ENGINE_VAULT_DIR": str(tmp_path / "vault")}
    proc = subprocess.Popen([sys.executable, "-B", "-m", "loop_engine", "serve", "--db", db, "--port", "0"],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    try:
        line = proc.stdout.readline()
        assert re.search(r"listening on http://127\.0\.0\.1:\d+", line), line
        startup_err = proc.stderr.readline() + proc.stderr.readline()
    finally:
        proc.terminate()
        _, rest_err = proc.communicate(timeout=30)
    err = startup_err + rest_err
    assert "ontology 2.0 projection written" in err and "secret vault file" in err
    with SqliteWorkbenchStore(db) as store:
        assert store._rows("SELECT sha256 FROM ontology_meta", ())[0]["sha256"] == source_sha256()
    bad = subprocess.run([sys.executable, "-B", "-m", "loop_engine", "serve", "--db", db, "--port", "0",
                          "--vault-backend", "openbao"], capture_output=True, text=True, timeout=30,
                         env={**env, "LOOP_ENGINE_VAULT_ADDR": "http://bao.example.com"})
    assert bad.returncode == 2 and "secret vault" in bad.stderr
