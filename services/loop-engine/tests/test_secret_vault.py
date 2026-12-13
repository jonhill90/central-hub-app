"""Spec 0084: the vault's `credentials` namespace and its human-only reveal (secret_vault.py's `reveal`, POST
/workbench/secrets/<namespace>/<slug>/reveal). A reveal needs X-Central-Hub-Reveal: human and a non-blank actor; it is
recorded on the change trail and in one log line with the actor and the reference only; no refusal, trail row or log
line ever holds the value or its hint; and no live call (`resolve`) ever reads a credential."""

from __future__ import annotations

import datetime
import json
import logging
import threading

import pytest
from test_workbench import Client

from loop_engine import api, secret_vault
from loop_engine.checkpoint import CheckpointStore
from loop_engine.secret_resolver import SecretResolutionError, resolve_connector_secret, resolve_provider_secret
from loop_engine.secret_vault import (DisabledVault, FileVault, VaultError, check_namespace, parse_ref,
                                      resolve_secret, secret_ref)
from loop_engine.workbench import SqliteWorkbenchStore

TOKEN = "spec84-" + "t" * 24 + "-not-a-real-token"
# Made-up values, long enough for a hint, never a real provider's shape.
CREDENTIAL = "test-only-console-pass-" + "K" * 12 + "w9Zq"
PROVIDER_KEY = "test-only-provider-key-" + "P" * 12 + "a1b2"
HUMAN = {"X-Central-Hub-Reveal": "human", "X-Central-Hub-Actor": "web:admin"}
ACTOR = {"X-Central-Hub-Actor": "web:admin"}


@pytest.fixture
def factory(tmp_path):
    path = str(tmp_path / "wb.sqlite")
    return lambda: SqliteWorkbenchStore(path)


@pytest.fixture
def serve():
    servers = []

    def start(factory, vault):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True, workbench_factory=factory,
                                 vault=vault)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], TOKEN)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def trail(factory) -> list[dict]:
    with factory() as store:
        return store.list_changes(entity_kind="secret")["changes"]


# --- the rules ----------------------------------------------------------------------------------------------------------------


def test_credentials_is_a_third_namespace_with_its_own_references():
    assert secret_vault.NAMESPACES == ("providers", "connectors", "credentials")
    assert check_namespace("credentials") == "credentials"
    assert secret_ref("credentials", "proxmox-root") == "vault:credentials/proxmox-root"
    assert parse_ref("vault:credentials/proxmox-root") == ("credentials", "proxmox-root")
    for bad in ("vault:credential/x", "vault:credentials/", "vault:credentials/A", "vault:credentials/a/b"):
        assert parse_ref(bad) is None
    with pytest.raises(VaultError) as caught:
        check_namespace("secrets")
    assert caught.value.detail == "namespace is providers, connectors or credentials"


def test_the_file_vault_keeps_credentials_beside_providers_and_lists_them(tmp_path):
    vault = FileVault(tmp_path / "vault")
    assert vault.put("credentials", "proxmox-root", CREDENTIAL) == {
        "secret_ref": "vault:credentials/proxmox-root", "stored": True, "hint": "w9Zq"}
    vault.put("providers", "anthropic", PROVIDER_KEY)
    assert vault.status()["refs"] == ["vault:providers/anthropic", "vault:credentials/proxmox-root"]
    assert vault.delete("credentials", "proxmox-root")["deleted"] is True
    assert vault.refs() == ["vault:providers/anthropic"]


def test_no_live_call_ever_resolves_a_credential(tmp_path):
    vault = FileVault(tmp_path / "vault")
    vault.put("credentials", "proxmox-root", CREDENTIAL)
    with pytest.raises(VaultError) as caught:
        resolve_secret("vault:credentials/proxmox-root", vault)
    assert caught.value.code == "vault_invalid" and CREDENTIAL not in caught.value.detail
    with pytest.raises(VaultError):
        vault.resolve("vault:credentials/proxmox-root")
    # A provider's or a connector's live call is refused too, and never says the value.
    for resolve in (lambda: resolve_provider_secret("anthropic", "https://api.anthropic.com",
                                                    "vault:credentials/proxmox-root", vault=vault),
                    lambda: resolve_connector_secret("vault:credentials/proxmox-root", vault=vault)):
        with pytest.raises(SecretResolutionError) as refused:
            resolve()
        assert CREDENTIAL not in str(refused.value)


def test_reveal_answers_the_value_its_hint_and_when_and_nothing_found_is_vault_not_found(tmp_path):
    vault = FileVault(tmp_path / "vault")
    vault.put("credentials", "proxmox-root", "  " + CREDENTIAL + " ")
    answer = vault.reveal("credentials", "proxmox-root")
    assert set(answer) == {"secret_ref", "found", "value", "hint", "revealed_at"}
    assert answer["secret_ref"] == "vault:credentials/proxmox-root" and answer["found"] is True
    assert answer["value"] == CREDENTIAL and answer["hint"] == "w9Zq"
    when = datetime.datetime.fromisoformat(answer["revealed_at"].replace("Z", "+00:00"))
    assert when.tzinfo is not None and abs((datetime.datetime.now(datetime.timezone.utc) - when).total_seconds()) < 60
    vault.put("providers", "short", "short-key")
    assert vault.reveal("providers", "short")["hint"] is None
    with pytest.raises(VaultError) as caught:
        vault.reveal("credentials", "missing")
    assert (caught.value.code, caught.value.detail) == ("vault_not_found", "nothing is stored under that reference")
    for namespace, slug in (("secrets", "a"), ("credentials", "../x"), ("credentials", "A"), (None, "a")):
        with pytest.raises(VaultError) as caught:
            vault.reveal(namespace, slug)
        assert caught.value.code == "vault_invalid"


def test_reveal_on_a_disabled_vault_is_vault_disabled():
    with pytest.raises(VaultError) as caught:
        DisabledVault().reveal("credentials", "proxmox-root")
    assert caught.value.code == "vault_disabled"


# --- the route ----------------------------------------------------------------------------------------------------------------


def test_a_human_reveal_answers_the_value_no_store_and_audits_only_the_actor_and_reference(serve, factory, tmp_path,
                                                                                           caplog):
    vault = FileVault(tmp_path / "vault")
    call = serve(factory, vault)
    assert call("POST", "/workbench/secrets", {"namespace": "credentials", "slug": "proxmox-root",
                                               "value": CREDENTIAL}, headers=ACTOR)[0] == 201
    with caplog.at_level(logging.INFO, logger="loop_engine.api"):
        status, body, headers = call("POST", "/workbench/secrets/credentials/proxmox-root/reveal", headers=HUMAN)
    assert status == 200 and headers["Cache-Control"] == "no-store"
    assert body["secret_ref"] == "vault:credentials/proxmox-root" and body["found"] is True
    assert body["value"] == CREDENTIAL and body["hint"] == "w9Zq" and body["revealed_at"].endswith("Z")
    rows = trail(factory)
    assert [(r["entity_id"], r["op"], r["summary"], r["actor"]) for r in rows][0] == (
        "credentials/proxmox-root", "executed", "secret revealed", "web:admin")
    assert CREDENTIAL not in json.dumps(rows) and "w9Zq" not in json.dumps(rows)
    logged = caplog.text
    assert "secret revealed: vault:credentials/proxmox-root by web:admin" in logged
    assert CREDENTIAL not in logged and "w9Zq" not in logged
    # A provider's key is revealed the same way, to a person.
    vault.put("providers", "anthropic", PROVIDER_KEY)
    assert call("POST", "/workbench/secrets/providers/anthropic/reveal", headers=HUMAN)[1]["value"] == PROVIDER_KEY


@pytest.mark.parametrize("headers", [ACTOR, {**ACTOR, "X-Central-Hub-Reveal": "agent"},
                                     {**ACTOR, "X-Central-Hub-Reveal": ""}, {**ACTOR, "X-Central-Hub-Reveal": "1"}])
def test_a_reveal_without_x_central_hub_reveal_human_is_403_and_touches_nothing(serve, factory, tmp_path, headers):
    vault = FileVault(tmp_path / "vault")
    vault.put("credentials", "proxmox-root", CREDENTIAL)
    call = serve(factory, vault)
    status, body, headers_out = call("POST", "/workbench/secrets/credentials/proxmox-root/reveal", headers=headers)
    assert (status, body["code"]) == (403, "human_reveal_required")
    assert headers_out["Cache-Control"] == "no-store" and CREDENTIAL not in json.dumps(body)
    assert trail(factory) == []


@pytest.mark.parametrize("actor", [None, "", "   ", "bad actor!"])
def test_a_reveal_without_a_good_actor_is_400(serve, factory, tmp_path, actor):
    vault = FileVault(tmp_path / "vault")
    vault.put("credentials", "proxmox-root", CREDENTIAL)
    call = serve(factory, vault)
    headers = {"X-Central-Hub-Reveal": "human"} if actor is None else {"X-Central-Hub-Reveal": "human",
                                                                         "X-Central-Hub-Actor": actor}
    status, body, _ = call("POST", "/workbench/secrets/credentials/proxmox-root/reveal", headers=headers)
    assert status == 400 and "X-Central-Hub-Actor" in body["error"] and CREDENTIAL not in json.dumps(body)
    assert trail(factory) == []


def test_a_reveal_of_nothing_stored_is_404_and_leaves_no_trail_row(serve, factory, tmp_path):
    call = serve(factory, FileVault(tmp_path / "vault"))
    status, body, headers = call("POST", "/workbench/secrets/credentials/missing/reveal", headers=HUMAN)
    assert (status, body) == (404, {"error": "nothing is stored under that reference", "code": "vault_not_found"})
    assert headers["Cache-Control"] == "no-store"
    assert trail(factory) == []


def test_a_reveal_on_a_disabled_vault_or_without_a_workbench_is_503(serve, factory, tmp_path):
    status, body, _ = serve(factory, DisabledVault())("POST", "/workbench/secrets/credentials/a/reveal", headers=HUMAN)
    assert (status, body["code"]) == (503, "vault_disabled")
    assert trail(factory) == []
    vault = FileVault(tmp_path / "vault")
    vault.put("credentials", "a" * 12, CREDENTIAL)
    status, body, _ = serve(None, vault)("POST", f"/workbench/secrets/credentials/{'a' * 12}/reveal", headers=HUMAN)
    assert status == 503 and CREDENTIAL not in json.dumps(body)


def test_the_reveal_route_refuses_bad_paths_methods_queries_and_a_missing_token(serve, factory, tmp_path):
    vault = FileVault(tmp_path / "vault")
    vault.put("credentials", "proxmox-root", CREDENTIAL)
    call = serve(factory, vault)
    assert call("GET", "/workbench/secrets/credentials/proxmox-root/reveal", headers=HUMAN)[0] == 405
    assert call("DELETE", "/workbench/secrets/credentials/proxmox-root/reveal", headers=HUMAN)[0] == 405
    assert call("POST", "/workbench/secrets/credentials/proxmox-root/reveal?x=1", headers=HUMAN)[0] == 400
    assert call("POST", "/workbench/secrets/credentials/proxmox-root/peek", headers=HUMAN)[0] == 404
    assert call("POST", "/workbench/secrets/other/proxmox-root/reveal", headers=HUMAN)[0] == 400
    assert call("POST", "/workbench/secrets/credentials/A/reveal", headers=HUMAN)[0] == 400
    status, body, _ = call("POST", "/workbench/secrets/credentials/proxmox-root/reveal",
                           headers={**HUMAN, "Authorization": "Bearer wrong"})
    assert status == 401 and CREDENTIAL not in json.dumps(body)
    assert trail(factory) == []


@pytest.mark.parametrize("actor", ["mcp:agent", "worker:run", "agent:builder", "box:1"])
def test_a_reveal_refuses_non_human_actor_prefixes(serve, factory, tmp_path, actor):
    vault = FileVault(tmp_path / "vault")
    vault.put("credentials", "proxmox-root", CREDENTIAL)
    call = serve(factory, vault)
    status, body, _ = call("POST", "/workbench/secrets/credentials/proxmox-root/reveal",
                           headers={"X-Central-Hub-Reveal": "human", "X-Central-Hub-Actor": actor})
    assert (status, body["code"]) == (403, "human_reveal_required")
    assert CREDENTIAL not in json.dumps(body)
    assert trail(factory) == []


def test_a_reveal_enforces_dedicated_reveal_token_when_configured(serve, factory, tmp_path, monkeypatch):
    monkeypatch.setenv("LOOP_ENGINE_VAULT_REVEAL_TOKEN", "reveal-secret-xyz")
    vault = FileVault(tmp_path / "vault")
    vault.put("credentials", "proxmox-root", CREDENTIAL)
    call = serve(factory, vault)
    status, body, _ = call("POST", "/workbench/secrets/credentials/proxmox-root/reveal", headers=HUMAN)
    assert (status, body["code"]) == (403, "human_reveal_token_required")
    assert CREDENTIAL not in json.dumps(body)
    status, body, _ = call("POST", "/workbench/secrets/credentials/proxmox-root/reveal",
                           headers={**HUMAN, "X-Central-Hub-Reveal-Token": "wrong"})
    assert (status, body["code"]) == (403, "human_reveal_token_required")
    assert CREDENTIAL not in json.dumps(body)
    assert trail(factory) == []
    status, body, _ = call("POST", "/workbench/secrets/credentials/proxmox-root/reveal",
                           headers={**HUMAN, "X-Central-Hub-Reveal-Token": "reveal-secret-xyz"})
    assert status == 200 and body["value"] == CREDENTIAL
