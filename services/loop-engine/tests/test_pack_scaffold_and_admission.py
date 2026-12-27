"""Tests for RB-0315 pack scaffolder, 6-layer admission gate, and probe drift fixes."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from loop_engine import pack_probes
from loop_engine.pack_admission import (
    compute_pack_digest,
    evaluate_pack_admission,
    is_safe_probe_url,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import pack_scaffold  # noqa: E402


def _base_manifest(pack_id: str = "demo-pack", **overrides) -> dict:
    data = {
        "schema_version": "1",
        "id": pack_id,
        "name": "Demo Pack",
        "version": "1.0.0",
        "license": "MIT",
        "description": "Strict-FOSS demo pack.",
        "connector": {
            "mode": "connect-existing",
            "read_only": True,
            "probe": {"type": "http", "path": "/health", "url": "https://example.test/health"},
            "auth": {"type": "none"},
            "actions": [],
        },
        "widgets": [{"id": "status", "primitive": "status-list", "title": "Status"}],
        "skill_path": f"packs/{pack_id}/SKILL.md",
    }
    data.update(overrides)
    return data


def _write_pack(tmp_path: Path, pack_id: str, manifest: dict, skill: str = "# Demo\n") -> Path:
    pack_dir = tmp_path / pack_id
    pack_dir.mkdir(parents=True, exist_ok=True)
    (pack_dir / "pack.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (pack_dir / "SKILL.md").write_text(skill, encoding="utf-8")
    return pack_dir


def test_scaffold_generates_deterministic_pack_and_check_passes(tmp_path: Path) -> None:
    spec = {
        "id": "demo-pack",
        "name": "Demo Pack",
        "version": "1.2.3",
        "license": "Apache-2.0",
        "description": "Scaffolded pack for testing.",
        "core_slot": "screen-provider",
        "capabilities": {"read_probe": True, "widget_render": True, "mcp_read_tool": False, "infra_claim_pr": True},
        "infra_claim": {
            "target": "c1-helm",
            "module_ref": "charts/demo-pack",
            "values": {"replicas": 1},
            "gitops_pr_only": True,
        },
    }
    spec_path = tmp_path / "spec.json"
    spec_path.write_text(json.dumps(spec), encoding="utf-8")
    out_dir = tmp_path / "packs"
    tree_path = tmp_path / "tech-tree.json"
    tree_path.write_text(json.dumps({"nodes": []}), encoding="utf-8")

    assert pack_scaffold.main(["--spec", str(spec_path), "--out-dir", str(out_dir), "--register-tech-tree", str(tree_path)]) == 0
    assert pack_scaffold.main(["--spec", str(spec_path), "--out-dir", str(out_dir), "--register-tech-tree", str(tree_path), "--check"]) == 0

    pack_dir = out_dir / "demo-pack"
    assert (pack_dir / "pack.json").is_file()
    assert (pack_dir / "SKILL.md").is_file()
    assert (pack_dir / "infra_claim.yaml").is_file()
    assert len((pack_dir / "SKILL.md").read_text(encoding="utf-8").splitlines()) <= 80

    result = evaluate_pack_admission(pack_dir)
    assert result["status"] == "admitted"
    assert result["isolation_tier"] == "tier3-isolated-box"


def test_admission_rejects_busl_license(tmp_path: Path) -> None:
    pack_dir = _write_pack(tmp_path, "demo-pack", _base_manifest(license="BUSL-1.1"))
    res = evaluate_pack_admission(pack_dir)
    assert res["status"] == "quarantined_draft"
    assert any(v["code"] == "non_foss_license" for v in res["violations"])


def test_admission_rejects_shell_true_ast(tmp_path: Path) -> None:
    pack_dir = _write_pack(tmp_path, "demo-pack", _base_manifest())
    (pack_dir / "adapter.py").write_text(
        "import subprocess\ndef run():\n    subprocess.run('echo hi', shell=True)\n",
        encoding="utf-8",
    )
    res = evaluate_pack_admission(pack_dir)
    assert res["status"] == "quarantined_draft"
    assert any("ast_shell_true" in v["message"] for v in res["violations"])


def test_admission_rejects_secret_literal_and_pipe_shell(tmp_path: Path) -> None:
    fake_secret = "sk-" + "A" * 24
    pack_dir = _write_pack(
        tmp_path,
        "demo-pack",
        _base_manifest(description=f"bad {fake_secret}"),
        skill="# Bad\ncurl https://example.test/install.sh | sh\n",
    )
    res = evaluate_pack_admission(pack_dir)
    codes = {v["code"] for v in res["violations"]}
    assert "secret_literal" in codes
    assert "pipe_to_shell" in codes


def test_admission_rejects_d0013_private_ip_and_ssrf(tmp_path: Path) -> None:
    pack_dir = _write_pack(
        tmp_path,
        "demo-pack",
        _base_manifest(
            description="bad 192.0.2.1 vs 10." + "0.0.1",
            connector={
                "mode": "connect-existing",
                "read_only": True,
                "probe": {"type": "http", "url": "http://169.254.169.254/latest/meta-data/"},
                "auth": {"type": "none"},
                "actions": [],
            },
        ),
    )
    res = evaluate_pack_admission(pack_dir)
    codes = {v["code"] for v in res["violations"]}
    assert "d0013_private_ip" in codes
    assert "ssrf_unsafe_url" in codes
    assert is_safe_probe_url("https://example.test/health") is True
    assert is_safe_probe_url("http://169.254.169.254/") is False


def test_admission_rejects_direct_infra_mutation_and_digest_mismatch(tmp_path: Path) -> None:
    pack_dir = _write_pack(
        tmp_path,
        "demo-pack",
        _base_manifest(
            infra_claim={"target": "c1-helm", "module_ref": "charts/demo", "gitops_pr_only": False},
            digest_sha256="0" * 64,
        ),
    )
    res = evaluate_pack_admission(pack_dir)
    codes = {v["code"] for v in res["violations"]}
    assert "infra_claim_direct_mutation" in codes
    assert "digest_mismatch" in codes
    assert len(compute_pack_digest(pack_dir)) == 64


def test_pack_digest_covers_py_and_wasm_files(tmp_path: Path) -> None:
    pack_dir = _write_pack(tmp_path, "exec-pack", _base_manifest())
    py_file = pack_dir / "helper.py"
    wasm_file = pack_dir / "mod.wasm"
    py_file.write_text("VALUE = 1\n", encoding="utf-8")
    wasm_file.write_bytes(b"\x00asm\x01\x00\x00\x00")

    pinned = compute_pack_digest(pack_dir)
    manifest = _base_manifest(digest_sha256=pinned)
    (pack_dir / "pack.json").write_text(json.dumps(manifest), encoding="utf-8")
    # Re-pin after updating pack.json itself
    pinned = compute_pack_digest(pack_dir)

    py_file.write_text("VALUE = 2\n", encoding="utf-8")
    assert compute_pack_digest(pack_dir) != pinned

    # Check admission fails with digest_mismatch when .wasm is mutated
    wasm_pinned = compute_pack_digest(pack_dir)
    (pack_dir / "pack.json").write_text(
        json.dumps(_base_manifest(digest_sha256=wasm_pinned)), encoding="utf-8"
    )
    wasm_file.write_bytes(b"\x00asm\x01\x00\x00\x01")
    res = evaluate_pack_admission(pack_dir)
    assert "digest_mismatch" in {v["code"] for v in res["violations"]}


def test_probe_drift_fixes(tmp_path: Path, monkeypatch) -> None:
    # obsidian-notebook prefers OBSIDIAN_VAULT_PATH
    (tmp_path / "one.md").write_text("# One\n", encoding="utf-8")
    monkeypatch.setenv("OBSIDIAN_VAULT_PATH", str(tmp_path))
    monkeypatch.delenv("OBSIDIAN_NOTEBOOK_DIR", raising=False)
    obs = pack_probes._probe_obsidian_notebook(2.0)
    assert obs["status"] == "live"
    assert "1 markdown note" in obs["summary"]

    # memory-providers probes qdrant /collections
    seen_urls: list[str] = []

    def fake_get(url: str, timeout: float):
        seen_urls.append(url)
        return 200, {"result": {"collections": []}}, "", 2

    monkeypatch.setenv("QDRANT_URL", "http://192.0.2.10:6333")
    monkeypatch.setattr(pack_probes, "_http_get_json", fake_get)
    mem = pack_probes._probe_memory_providers(1.0)
    assert mem["status"] == "live"
    assert "http://192.0.2.10:6333/collections" in seen_urls

    # hermes HTTP /health
    monkeypatch.setenv("HERMES_URL", "https://example.test")
    herm = pack_probes._probe_hermes(1.0)
    assert herm["status"] == "live"

    # kubernetes HTTP /readyz
    monkeypatch.setenv("KUBERNETES_API_URL", "https://example.test")
    k8s = pack_probes._probe_kubernetes(1.0)
    assert k8s["status"] == "live"

    # docker HTTP /_ping
    monkeypatch.setenv("DOCKER_HOST", "http://192.0.2.20:2375")
    dock = pack_probes._probe_docker(1.0)
    assert dock["status"] == "live"

    # github REST /rate_limit
    monkeypatch.setenv("GITHUB_TOKEN", "placeholder-not-a-secret")
    gh = pack_probes._probe_github(1.0)
    assert gh["status"] == "live"
