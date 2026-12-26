"""Tests for W27-S3: Automated Tool Mastery Runner & Live Capability Manifest."""

from __future__ import annotations

import json
import threading
import urllib.request
from pathlib import Path

import pytest

from loop_engine.api import _scrub_secrets, make_server
from loop_engine.checkpoint import CheckpointStore
from loop_engine.tool_mastery import (
    MAX_SKILL_MD_LINES,
    STAGES,
    ToolMasteryInvalid,
    ToolMasteryStore,
    build_skill_md_draft,
)


def test_tool_mastery_plan_and_list(tmp_path: Path) -> None:
    db_path = tmp_path / "mastery.db"
    with ToolMasteryStore(db_path) as store:
        card = store.plan(
            "ripgrep",
            source_url="https://example.org/ripgrep",
            description="Fast regex code search tool.",
            capabilities=["regex search", "gitignore aware"],
            verdict="PENDING",
        )
        assert card["tool_name"] == "ripgrep"
        assert card["verdict"] == "PENDING"
        assert [s["stage"] for s in card["stages"]] == list(STAGES)
        assert len(card["config_hash"]) == 64

        draft = card["skill_md_draft"]
        assert draft.startswith("---\nname: ripgrep\ndescription: ")
        assert len(draft.splitlines()) <= MAX_SKILL_MD_LINES

        cards = store.list_cards(tool_name="ripgrep", verdict="PENDING")
        assert len(cards) == 1
        assert cards[0]["id"] == card["id"]
        assert store.get_card(card["id"]) == card


def test_skill_md_draft_caps_multiline_inputs() -> None:
    long_desc = "\n".join(f"line-{i}" for i in range(300))
    long_caps = [f"cap-{i}\nextra-{i}\nmore-{i}" for i in range(50)]
    draft = build_skill_md_draft("multiline-tool", long_desc, capabilities=long_caps)
    assert len(draft.splitlines()) <= MAX_SKILL_MD_LINES


def test_tool_mastery_rejects_secrets_and_invalid_inputs(tmp_path: Path) -> None:
    with ToolMasteryStore(tmp_path / "mastery.db") as store:
        with pytest.raises(ToolMasteryInvalid):
            store.plan("bad name with spaces")
        with pytest.raises(ToolMasteryInvalid):
            store.plan("tool-a", verdict="MAYBE")
        with pytest.raises(ToolMasteryInvalid):
            store.plan("tool-a", verdict="PASS")  # evidence-gated
        with pytest.raises(ToolMasteryInvalid):
            store.plan("tool-a", description=123)  # type: ignore[arg-type]
        with pytest.raises(ToolMasteryInvalid):
            store.plan("tool-a", description="leak sk-1234567890abcdef1234567890")


def test_scrub_secrets_recursive() -> None:
    payload = {
        "name": "ok",
        "api_key": "should-be-redacted",
        "access_key": "ak",
        "signing_key": "sk",
        "client_secret": "cs",
        "bearer": "b",
        "cookie": "c",
        "jwt": "j",
        "dsn": "postgres://user:pass@host/db",
        "note": "Authorization Bearer tok123 and sk-abc123456789 and ghp_1234567890abcdef",
        "safe_slug": "task-runner",
        "aws": "AKIA1234567890ABCDEF",
        "gh_pat": "github_pat_1234567890abcdef",
        "pem": ("-----" + "BEGIN RSA " + "PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----" + "END RSA " + "PRIVATE KEY-----"),
        "nested": {
            "token": "secret-tok",
            "password": "pw",
            "auth_header": "Bearer xyz",
            "credential": "cred",
            "items": [{"secret": "s", "key": "k", "safe": "visible"}],
        },
    }
    scrubbed = _scrub_secrets(payload)
    assert scrubbed["name"] == "ok"
    assert scrubbed["api_key"] == "[REDACTED]"
    assert scrubbed["access_key"] == "[REDACTED]"
    assert scrubbed["signing_key"] == "[REDACTED]"
    assert scrubbed["client_secret"] == "[REDACTED]"
    assert scrubbed["bearer"] == "[REDACTED]"
    assert scrubbed["cookie"] == "[REDACTED]"
    assert scrubbed["jwt"] == "[REDACTED]"
    assert scrubbed["dsn"] == "[REDACTED]"
    assert "tok123" not in scrubbed["note"]
    assert "sk-abc123456789" not in scrubbed["note"]
    assert "ghp_1234567890abcdef" not in scrubbed["note"]
    assert scrubbed["safe_slug"] == "task-runner"
    assert scrubbed["aws"] == "[REDACTED]"
    assert scrubbed["gh_pat"] == "[REDACTED]"
    assert "MIIEowIBAAKCAQEA" not in scrubbed["pem"]
    assert scrubbed["pem"] == "[REDACTED]"
    assert scrubbed["nested"]["token"] == "[REDACTED]"
    assert scrubbed["nested"]["password"] == "[REDACTED]"
    assert scrubbed["nested"]["auth_header"] == "[REDACTED]"
    assert scrubbed["nested"]["credential"] == "[REDACTED]"
    assert scrubbed["nested"]["items"][0] == {"secret": "[REDACTED]", "key": "[REDACTED]", "safe": "visible"}


def test_http_manifest_and_mastery_routes(tmp_path: Path) -> None:
    cp_db = tmp_path / "cp.db"
    mastery_db = tmp_path / "mastery.db"
    server = make_server(
        host="127.0.0.1",
        port=0,
        store_factory=lambda: CheckpointStore(cp_db),
        token=None,
        quiet=True,
        mastery_factory=lambda: ToolMasteryStore(mastery_db),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        base = f"http://127.0.0.1:{server.server_port}"

        req = urllib.request.Request(
            f"{base}/api/v1/mastery/plan",
            data=json.dumps({
                "tool_name": "fd-find",
                "description": "Fast file finder.",
                "capabilities": ["find files"],
                "verdict": "PENDING",
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            assert resp.status == 201
            created = json.loads(resp.read().decode("utf-8"))
        assert created["card"]["tool_name"] == "fd-find"

        with urllib.request.urlopen(f"{base}/api/v1/mastery/cards", timeout=5) as resp:
            assert resp.status == 200
            listing = json.loads(resp.read().decode("utf-8"))
        assert listing["count"] == 1
        assert listing["cards"][0]["tool_name"] == "fd-find"

        with urllib.request.urlopen(f"{base}/api/v1/capabilities/manifest", timeout=5) as resp:
            assert resp.status == 200
            manifest = json.loads(resp.read().decode("utf-8"))
        assert manifest["schema_version"] == "1"
        assert "http_facade" in manifest["memory_providers"]
        assert "sqlite" in manifest["memory_providers"]
        assert manifest["flags"]["evaluated"]["mastery_cards"] == 1
        assert manifest["flags"]["evaluated"]["tools"] == ["fd-find"]
    finally:
        server.shutdown()
        server.server_close()
