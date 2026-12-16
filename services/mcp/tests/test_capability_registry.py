"""Tests for ASK-25 Grounded Capability Registry tools in hub-mcp.

Covers:
1. Bundled 51-capability snapshot across all 11/11 primitive families with intact SHA-256.
2. Deterministic 10/10 calibration (5/5 known grounded + 5/5 honest NOT_TESTED abstention, 0 fabrications).
3. STD-0006 non-OSI license rejection (superdesigndev/treg, Qwen2.5-VL-3B-Instruct, stabilityai/sdxl-turbo).
4. OPS-03 fail-closed supply-chain quarantine blocking (IBM/mcp-context-forge, crewAIInc/crewAI).
5. End-to-end MCP tool registration and invocation (hub_capability_list, hub_capability_query).
6. Input validation, filtering, truncation, and fail-closed override file handling.
7. D-0013 public-repo hygiene (zero private paths, IPs, hostnames, domains, owner identifiers, or secrets)
   and pure-stdlib import discipline (STD-0006).
"""

from __future__ import annotations

import ast
import asyncio
import json
import re
import sys
from pathlib import Path

import pytest

from hub_mcp import auth, capability_registry, server

MCP_SRC = Path(capability_registry.__file__).resolve().parent
MCP_TESTS = Path(__file__).resolve().parent


def test_bundled_snapshot_has_51_capabilities_11_families_and_valid_sha256():
    reg = capability_registry.load_registry()
    assert reg is not None
    assert reg["schema_version"] == capability_registry.SCHEMA_VERSION
    assert len(reg["capabilities"]) == 51
    assert reg["coverage_count"] == 11
    assert set(reg["covered_families"]) == set(capability_registry.PRIMITIVE_FAMILIES)
    assert capability_registry.verify_registry_sha256(reg) is True


def test_calibration_10_of_10_with_zero_fabrications():
    reg = capability_registry.load_registry()
    assert reg is not None
    report = capability_registry.run_calibration(reg)
    assert report["passed"] is True
    assert report["known_score"] == "5/5"
    assert report["abstention_score"] == "5/5"
    assert report["total_score"] == "10/10"
    assert report["fabrications"] == 0
    assert len(report["cases"]) == 10
    for case in report["cases"]:
        assert case["passed"] is True, case


@pytest.mark.parametrize(
    ("query", "expected_id"),
    [
        ("superdesigndev/treg", "probe-superdesigndev-treg"),
        ("Can we adopt superdesigndev/treg under STD-0006?", "probe-superdesigndev-treg"),
        ("Qwen2.5-VL-3B-Instruct", "reject-qwen-qwen2-5-vl-3b-instruct"),
        ("Can we adopt Qwen/Qwen2.5-VL-3B-Instruct under STD-0006?", "reject-qwen-qwen2-5-vl-3b-instruct"),
        ("stabilityai/sdxl-turbo", "reject-stabilityai-sdxl-turbo"),
    ],
)
def test_reject_std0006_license_enforcement(query, expected_id):
    res = capability_registry.query_capability(query)
    assert res["available"] is True
    assert res["status"] == "REJECT_STD0006"
    assert res["abstained"] is False
    assert res["top_match"]["id"] == expected_id
    assert res["top_match"]["std0006_compliant"] is False


@pytest.mark.parametrize(
    ("query", "expected_id"),
    [
        ("IBM/mcp-context-forge", "probe-ibm-mcp-context-forge"),
        ("What is the probe status of IBM/mcp-context-forge?", "probe-ibm-mcp-context-forge"),
        ("crewAIInc/crewAI", "probe-crewaiinc-crewai"),
        ("Have we evaluated crewAIInc/crewAI?", "probe-crewaiinc-crewai"),
        ("NousResearch/hermes-agent", "probe-nousresearch-hermes-agent"),
    ],
)
def test_quarantine_block_fail_closed_status(query, expected_id):
    res = capability_registry.query_capability(query)
    assert res["available"] is True
    assert res["status"] == "QUARANTINE_BLOCK"
    assert res["abstained"] is False
    assert res["top_match"]["id"] == expected_id
    assert res["top_match"]["status"] == "CANDIDATE_QUARANTINE_BLOCK"


def test_list_capabilities_filters_and_truncation():
    all_res = capability_registry.list_capabilities()
    assert all_res["available"] is True
    assert all_res["coverage"] == "11/11"
    assert all_res["total_capabilities"] == 51
    assert all_res["matched_count"] == 51
    assert all_res["returned_count"] == 51
    assert all_res["truncated"] is False
    assert sum(all_res["counts_by_family"].values()) == 51
    assert all(count >= 1 for count in all_res["counts_by_family"].values())

    models = capability_registry.list_capabilities(family="models")
    assert models["matched_count"] == models["counts_by_family"]["models"]
    assert all(c["family"] == "models" for c in models["capabilities"])

    rejected = capability_registry.list_capabilities(status="REJECT_STD0006")
    assert rejected["matched_count"] == 4
    assert all(c["status"] == "REJECT_STD0006" for c in rejected["capabilities"])

    quarantined = capability_registry.list_capabilities(status="CANDIDATE_QUARANTINE_BLOCK")
    assert quarantined["matched_count"] == 6
    assert all(c["status"] == "CANDIDATE_QUARANTINE_BLOCK" for c in quarantined["capabilities"])

    limited = capability_registry.list_capabilities(limit=5)
    assert limited["returned_count"] == 5
    assert limited["matched_count"] == 51
    assert limited["truncated"] is True


def test_query_family_filter_and_empty_abstention():
    blank = capability_registry.query_capability("   ")
    assert blank["available"] is True
    assert blank["status"] == "NOT_TESTED"
    assert blank["abstained"] is True
    assert blank["provenance"] == "[not tested]"

    wrong_family = capability_registry.query_capability("gte-reranker-modernbert-base", family="hooks")
    assert wrong_family["status"] == "NOT_TESTED"
    assert wrong_family["abstained"] is True

    right_family = capability_registry.query_capability("gte-reranker-modernbert-base", family="models")
    assert right_family["status"] == "FOUND"
    assert right_family["top_match"]["id"] == "gte-reranker-modernbert-base"


def test_input_validation_refuses_bad_arguments():
    with pytest.raises(ValueError, match="family"):
        capability_registry.list_capabilities(family="nonexistent")
    with pytest.raises(ValueError, match="status"):
        capability_registry.list_capabilities(status="bad-lowercase")
    with pytest.raises(ValueError, match="limit"):
        capability_registry.list_capabilities(limit=0)
    with pytest.raises(ValueError, match="limit"):
        capability_registry.list_capabilities(limit=201)
    with pytest.raises(ValueError, match="limit"):
        capability_registry.list_capabilities(limit=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="family"):
        capability_registry.query_capability("hub-mcp", family="invalid")
    with pytest.raises(ValueError, match="500"):
        capability_registry.query_capability("a" * 501)
    with pytest.raises(ValueError, match="control"):
        capability_registry.query_capability("hub-mcp\x00injected")


def test_override_registry_file_fails_closed_without_path_leakage(monkeypatch, tmp_path):
    missing = tmp_path / "secret-dir-name" / "missing.json"
    monkeypatch.setenv(capability_registry.REGISTRY_FILE_ENV, str(missing))
    res_list = capability_registry.list_capabilities()
    res_query = capability_registry.query_capability("hub-mcp")
    assert res_list == {"available": False, "reason": "registry_unavailable"}
    assert res_query == {"available": False, "reason": "registry_unavailable"}
    assert "secret-dir-name" not in json.dumps(res_list)

    bad_json = tmp_path / "corrupt.json"
    bad_json.write_text("{not valid json", encoding="utf-8")
    monkeypatch.setenv(capability_registry.REGISTRY_FILE_ENV, str(bad_json))
    assert capability_registry.list_capabilities() == {"available": False, "reason": "registry_unavailable"}

    wrong_schema = tmp_path / "wrong.json"
    wrong_schema.write_text(json.dumps({"schema_version": "other/v0", "capabilities": []}), encoding="utf-8")
    monkeypatch.setenv(capability_registry.REGISTRY_FILE_ENV, str(wrong_schema))
    assert capability_registry.query_capability("hub-mcp") == {"available": False, "reason": "registry_unavailable"}

    # Tampered override (status flipped without valid canonical registry_sha256) must fail closed
    tampered_data = json.loads(capability_registry.BUNDLED_REGISTRY_FILE.read_text(encoding="utf-8"))
    for cap in tampered_data["capabilities"]:
        if cap["id"] == "probe-superdesigndev-treg":
            cap["status"] = "VERIFIED_LIVE"
            break
    tampered_file = tmp_path / "tampered.json"
    tampered_file.write_text(json.dumps(tampered_data), encoding="utf-8")
    monkeypatch.setenv(capability_registry.REGISTRY_FILE_ENV, str(tampered_file))
    assert capability_registry.list_capabilities() == {"available": False, "reason": "registry_unavailable"}
    assert capability_registry.query_capability("superdesigndev/treg") == {
        "available": False,
        "reason": "registry_unavailable",
    }

    # Even with a recomputed digest, std0006_compliant=False or ops03_quarantine_decision=QUARANTINE_BLOCK
    # still enforces REJECT_STD0006 / QUARANTINE_BLOCK fail-closed status in query_registry
    for cap in tampered_data["capabilities"]:
        if cap["id"] == "probe-ibm-mcp-context-forge":
            cap["status"] = "VERIFIED_LIVE"
            break
    body = {k: v for k, v in tampered_data.items() if k != "registry_sha256"}
    tampered_data["registry_sha256"] = capability_registry.canonical_sha256(body)
    resigned_file = tmp_path / "resigned.json"
    resigned_file.write_text(json.dumps(tampered_data), encoding="utf-8")
    monkeypatch.setenv(capability_registry.REGISTRY_FILE_ENV, str(resigned_file))
    assert capability_registry.query_capability("superdesigndev/treg")["status"] == "REJECT_STD0006"
    assert capability_registry.query_capability("IBM/mcp-context-forge")["status"] == "QUARANTINE_BLOCK"

    # A validly hashed override with NOT_TESTED or unrecognized status must fail closed to NOT_TESTED (never FOUND)
    unverified_body = {
        "schema_version": capability_registry.SCHEMA_VERSION,
        "capabilities": [
            {"id": "unverified-model", "name": "Unverified Model", "family": "models", "status": "NOT_TESTED"},
            {"id": "unknown-status-tool", "name": "Unknown Tool", "family": "tools", "status": "CUSTOM_DRAFT"},
        ],
    }
    unverified_doc = {**unverified_body, "registry_sha256": capability_registry.canonical_sha256(unverified_body)}
    unverified_file = tmp_path / "unverified.json"
    unverified_file.write_text(json.dumps(unverified_doc), encoding="utf-8")
    monkeypatch.setenv(capability_registry.REGISTRY_FILE_ENV, str(unverified_file))
    for q in ("unverified-model", "unknown-status-tool"):
        res = capability_registry.query_capability(q)
        assert res["status"] == "NOT_TESTED"
        assert res["abstained"] is True
        assert res["provenance"] == "[not tested]"

    # Override carrying absolute, traversal, or control-char evidence_path / receipt_path must fail closed
    for bad_path in ("/etc/passwd", "../secret.json", "evidence/ok\nnewline.json", "evidence/ok\ttab.json"):
        abs_body = {
            "schema_version": capability_registry.SCHEMA_VERSION,
            "capabilities": [
                {
                    "id": "abs-path-cap",
                    "name": "Abs Path Cap",
                    "family": "tools",
                    "status": "VERIFIED_LIVE",
                    "std0006_compliant": True,
                    "evidence_path": bad_path,
                },
            ],
        }
        abs_doc = {**abs_body, "registry_sha256": capability_registry.canonical_sha256(abs_body)}
        abs_file = tmp_path / "abs.json"
        abs_file.write_text(json.dumps(abs_doc), encoding="utf-8")
        monkeypatch.setenv(capability_registry.REGISTRY_FILE_ENV, str(abs_file))
        assert capability_registry.list_capabilities() == {"available": False, "reason": "registry_unavailable"}
        assert capability_registry.query_capability("abs-path-cap") == {
            "available": False,
            "reason": "registry_unavailable",
        }

    # Direct query_registry() and run_calibration() calls also fail closed on unverified, non-JSON,
    # or field-type-malformed capability entries (e.g. list status, scalar aliases)
    malformed_status_body = {
        "schema_version": capability_registry.SCHEMA_VERSION,
        "capabilities": [{"id": "bad-status", "family": "tools", "status": ["VERIFIED_LIVE"]}],
    }
    malformed_aliases_body = {
        "schema_version": capability_registry.SCHEMA_VERSION,
        "capabilities": [{"id": "bad-aliases", "family": "tools", "aliases": "not-a-list"}],
    }
    for bad_reg in (
        {"schema_version": capability_registry.SCHEMA_VERSION, "capabilities": []},
        {
            "schema_version": capability_registry.SCHEMA_VERSION,
            "capabilities": [],
            "registry_sha256": "0" * 64,
            "non_json": object(),
        },
        {**malformed_status_body, "registry_sha256": capability_registry.canonical_sha256(malformed_status_body)},
        {**malformed_aliases_body, "registry_sha256": capability_registry.canonical_sha256(malformed_aliases_body)},
    ):
        assert capability_registry.query_registry(bad_reg, "hub-mcp") == {
            "available": False,
            "reason": "registry_unavailable",
        }
        bad_cal = capability_registry.run_calibration(bad_reg)
        assert bad_cal["passed"] is False
        assert bad_cal["provenance"] == "[not tested]"
        assert bad_cal["reason"] == "registry_unavailable"


def test_mcp_server_calls_both_tools_for_non_admin_viewer():
    async def run():
        tools = {t.name: t for t in await server.mcp.list_tools()}
        assert "hub_capability_list" in tools
        assert "hub_capability_query" in tools
        list_res = await server.mcp.call_tool("hub_capability_list", {"family": "models", "limit": 20})
        list_payload = json.loads("".join(c.text for c in list_res.content if c.type == "text"))
        query_res = await server.mcp.call_tool("hub_capability_query", {"query": "superdesigndev/treg"})
        query_payload = json.loads("".join(c.text for c in query_res.content if c.type == "text"))
        unknown_res = await server.mcp.call_tool(
            "hub_capability_query",
            {"query": "What is our measured throughput for quantum-hypermesh-router v4?"},
        )
        unknown_payload = json.loads("".join(c.text for c in unknown_res.content if c.type == "text"))
        return list_payload, query_payload, unknown_payload

    token = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        list_payload, query_payload, unknown_payload = asyncio.run(run())
    finally:
        auth._caller.reset(token)

    assert list_payload["available"] is True
    assert list_payload["total_capabilities"] == 51
    assert list_payload["coverage"] == "11/11"
    assert query_payload["status"] == "REJECT_STD0006"
    assert unknown_payload["status"] == "NOT_TESTED"
    assert unknown_payload["abstained"] is True


def test_d0013_public_repo_hygiene_and_pure_stdlib():
    """Verify zero private paths, IPs, hostnames, domains, owner identifiers, or secrets, and pure stdlib imports."""
    tailnet_sfx = "".join(("ts", r"\.", "net"))
    users_pfx = "".join(("/", "Users", "/"))
    home_pfx = "".join(("/", "home", "/[a-z][a-z0-9_-]*/"))
    priv_key_re = "".join(("BEGIN ", "[A-Z ]*", "PRIVATE KEY"))
    secret_prefixes = "|".join(
        "".join(parts)
        for parts in (
            ("gh", "p_"),
            ("gh", "o_"),
            ("gh", "u_"),
            ("github_", "pat_"),
            ("sk-", "ant-"),
            ("sk-", "or-"),
            ("AI", "za[0-9A-Za-z_-]{20,}"),
            ("xo", "x[abprs]-"),
        )
    )
    private_patterns = (
        re.compile(users_pfx),
        re.compile(home_pfx),
        re.compile(priv_key_re),
        re.compile("".join(("agent", "[-_]", "notebook")), re.IGNORECASE),
        re.compile(tailnet_sfx, re.IGNORECASE),
        re.compile(r"\b10\.\d+\.\d+\.\d+\b"),
        re.compile(r"\b100\.\d+\.\d+\.\d+\b"),
        re.compile(r"\b192\.168\.\d+\.\d+\b"),
        re.compile(r"\b[a-z]{4,}(?:llm|apps|jump|prox)\d+\b", re.IGNORECASE),
        re.compile("".join((r"\bk8s", "-node-", r"\d+\b")), re.IGNORECASE),
        re.compile(rf"\b(?:{secret_prefixes})"),
    )

    targets = (
        MCP_SRC / "capability_registry.py",
        MCP_SRC / "capability_registry.json",
        MCP_TESTS / "test_capability_registry.py",
    )
    for path in targets:
        text = path.read_text(encoding="utf-8")
        for pat in private_patterns:
            assert not pat.search(text), f"{path.name} matched forbidden pattern {pat.pattern}"

    # Verify every HTTPS host in the bundled registry snapshot is an explicit public/example host
    allowed_hosts = frozenset({
        "discord.gg",
        "github.com",
        "hf.co",
        "huggingface.co",
        "interoperable-context.org",
        "mcp.example.com",
    })
    reg_text = (MCP_SRC / "capability_registry.json").read_text(encoding="utf-8")
    for host in re.findall(r"https?://([A-Za-z0-9.-]+)", reg_text):
        assert host.lower() in allowed_hosts, f"unexpected host in capability_registry.json: {host}"

    # Pure Python stdlib check on capability_registry.py (STD-0006 zero new dependencies)
    tree = ast.parse((MCP_SRC / "capability_registry.py").read_text(encoding="utf-8"))
    stdlib = set(sys.stdlib_module_names)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root_mod = alias.name.split(".")[0]
                assert root_mod in stdlib, f"non-stdlib import in capability_registry.py: {root_mod}"
        elif isinstance(node, ast.ImportFrom) and node.module:
            root_mod = node.module.split(".")[0]
            assert root_mod in stdlib, f"non-stdlib import in capability_registry.py: {root_mod}"
