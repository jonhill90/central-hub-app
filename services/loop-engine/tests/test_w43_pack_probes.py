"""W43-S1c tests for the 7 fixed pack probes and strict-FOSS memory-providers pack."""

from __future__ import annotations

from pathlib import Path

from loop_engine import pack_probes, packs


def _repo_packs_dir() -> Path:
    return Path(__file__).resolve().parents[3] / "packs"


def test_keycloak_probes_well_known_oidc(monkeypatch) -> None:
    seen: list[str] = []

    def fake_get(url: str, timeout: float):
        seen.append(url)
        return 200, {"issuer": "https://example.invalid/realms/lab"}, "", 5

    monkeypatch.setenv("KEYCLOAK_URL", "https://example.invalid")
    monkeypatch.setattr(pack_probes, "_http_get_json", fake_get)
    res = pack_probes._probe_keycloak(1.0)
    assert res["status"] == "live"
    assert seen == ["https://example.invalid/realms/lab/.well-known/openid-configuration"]


def test_local_gpu_health_200_with_auth_gated_models_is_live(monkeypatch) -> None:
    def fake_get(url: str, timeout: float):
        if url.endswith("/health"):
            return 200, {"status": "ok"}, "", 4
        return 401, None, "http_401", 4

    monkeypatch.setenv("LOCAL_GPU_URL", "https://example.invalid")
    monkeypatch.setattr(pack_probes, "_http_get_json", fake_get)
    res = pack_probes._probe_local_gpu(1.0)
    assert res["status"] == "live"
    assert "/health 200" in res["summary"]


def test_obsidian_notebook_5000_plus_notes_is_live(tmp_path: Path, monkeypatch) -> None:
    for i in range(5000):
        (tmp_path / f"note_{i}.md").write_text("# note\n", encoding="utf-8")
    monkeypatch.setenv("OBSIDIAN_NOTEBOOK_DIR", str(tmp_path))
    res = pack_probes._probe_obsidian_notebook(5.0)
    assert res["status"] == "live"
    assert res["summary"] == "5000+ notes indexed"


def test_paperclip_unset_is_not_configured(monkeypatch) -> None:
    monkeypatch.delenv("PAPERCLIP_URL", raising=False)
    monkeypatch.setattr(pack_probes.shutil, "which", lambda _name: None)
    res = pack_probes._probe_paperclip(1.0)
    assert res["status"] == "not_configured"


def test_kubernetes_and_proxmox_report_honest_remote_statuses(monkeypatch) -> None:
    monkeypatch.setattr(pack_probes.shutil, "which", lambda _name: None)
    k8s = pack_probes._probe_kubernetes(1.0)
    assert k8s["status"] == "cluster_side"

    monkeypatch.delenv("PROXMOX_API_URL", raising=False)
    px = pack_probes._probe_proxmox(1.0)
    assert px["status"] == "remote_probe"


def test_memory_providers_built_in_sqlite_fts5_is_live(monkeypatch) -> None:
    monkeypatch.delenv("PGVECTOR_URL", raising=False)
    monkeypatch.delenv("QDRANT_URL", raising=False)
    res = pack_probes._probe_memory_providers(1.0)
    assert res["pack_id"] == "memory-providers"
    assert res["status"] == "live"
    assert "sqlite-fts5" in res["summary"]


def test_no_mem0_in_active_packs_or_probes() -> None:
    packs_dir = _repo_packs_dir()
    listed_ids = {p["id"] for p in packs.list_packs(packs_dir=packs_dir)}
    assert "mem0-qdrant" not in listed_ids
    assert "memory-providers" in listed_ids
    assert "mem0-qdrant" not in pack_probes.PACK_IDS
    assert "memory-providers" in pack_probes.PACK_IDS
