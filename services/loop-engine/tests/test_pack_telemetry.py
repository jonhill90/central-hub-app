import pytest

from loop_engine.pack_probe_daemon import publish
from test_harness_dispatch import engine  # noqa: F401
from test_pack_telemetry_e2e import ADMIN_TOKEN, WORKER_TOKEN, _http


def test_worker_snapshot_contract(engine):
    port, store = engine
    url = f"http://127.0.0.1:{port}"
    payload = {"worker_id": "publisher", "packs": {
        "antigravity": {"status": "auth_needed", "latency_ms": 12},
        "codex": {"status": "ok", "latency_ms": 10},
    }}
    assert not publish(url, ADMIN_TOKEN, payload)
    assert publish(url, WORKER_TOKEN, payload)
    assert store.get_pack_telemetry("antigravity")["status"] == "auth_needed"
    assert store.get_pack_telemetry("codex")["status"] == "live"
    assert store.get_pack_telemetry("codex")["latency_ms"] == 10
    assert _http(port, "POST", "/workbench/pack-telemetry", {}, WORKER_TOKEN)[0] == 400


# --- SPEC-0129: every shipped pack is a categorized integration (mod) with blocks, never a skill ----------------------

def _shipped_manifests():
    import json as _json
    from pathlib import Path as _Path

    here = _Path(__file__).resolve().parent.parent
    trees = [here / "packs", here.parent.parent / "packs"]
    found = []
    for tree in trees:
        if tree.is_dir():
            found += [(p.parent.name, _json.loads(p.read_text(encoding="utf-8"))) for p in sorted(tree.glob("*/pack.json"))]
    return found


def test_every_pack_manifest_has_a_valid_category_and_is_an_integration_not_a_skill():
    from loop_engine.packs import PACK_CATEGORIES, PACK_KIND, WIDGET_PRIMITIVES, list_pack_widgets, validate_pack

    manifests = _shipped_manifests()
    assert len(manifests) >= 22
    seen = set()
    for pack_id, data in manifests:
        assert data.get("category") in PACK_CATEGORIES, pack_id
        assert data.get("kind") == PACK_KIND, pack_id
        assert "skill" not in data["category"].lower() and "skill" not in data["kind"], pack_id
        assert data["widgets"], f"{pack_id} ships no placeable widget block"
        assert all(w["primitive"] in WIDGET_PRIMITIVES for w in data["widgets"]), pack_id
        assert isinstance(data["connector"].get("probe"), dict) and data["connector"]["probe"], f"{pack_id} has no probe"
        validate_pack(data, expected_id=pack_id)
        seen.add(data["category"])
    assert seen == set(PACK_CATEGORIES)
    listed = list_pack_widgets()
    assert listed and all(item["category"] in PACK_CATEGORIES and item["kind"] == PACK_KIND for item in listed)


def test_pack_category_and_kind_are_enforced():
    import copy

    from loop_engine.packs import PackValidationError, validate_pack

    pack_id, data = _shipped_manifests()[0]
    for field, bad in (("category", "Skills"), ("category", ""), ("kind", "skill"), ("kind", "agent-skill")):
        broken = copy.deepcopy(data)
        broken[field] = bad
        with pytest.raises(PackValidationError):
            validate_pack(broken, expected_id=pack_id)
