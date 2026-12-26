"""Tests for the Constrained 5-Tool Studio Layout API and Local Prompt Compiler (SPEC-0091)."""

from __future__ import annotations

import json
import urllib.request
from pathlib import Path
from unittest.mock import patch

import pytest

from loop_engine.prompt_compiler import COMPILER_URL_ENV, PromptCompilerInvalid, compile_prompt
from loop_engine.studio_api import (
    ALLOWED_WIDGET_TYPES,
    MAX_HISTORY,
    StudioLayoutInvalid,
    StudioLayoutStore,
    StudioWidgetNotFound,
)


def test_studio_five_ops_undo_and_persistence(tmp_path: Path):
    db_path = tmp_path / "studio.sqlite3"
    store = StudioLayoutStore(db_path)

    initial = store.list_widgets("room-alpha")
    assert initial["revision"] == 0
    assert initial["widgets"] == []
    assert initial["history_depth"] == 0

    added = store.add_widget(
        "room-alpha",
        {
            "id": "w-stats",
            "type": "stat-strip",
            "title": "Queue Health",
            "x": 0,
            "y": 0,
            "w": 6,
            "h": 2,
            "props": {"source": "queue", "limit": 5},
        },
    )
    assert added["revision"] == 1
    assert len(added["widgets"]) == 1
    assert added["history_depth"] == 1

    moved = store.move_resize_widget("room-alpha", "w-stats", 2, 1, 8, 3)
    assert moved["widgets"][0]["x"] == 2
    assert moved["widgets"][0]["y"] == 1
    assert moved["widgets"][0]["w"] == 8
    assert moved["widgets"][0]["h"] == 3

    updated = store.set_widget_props("room-alpha", "w-stats", {"source": "runs", "limit": 10})
    assert updated["widgets"][0]["props"] == {"limit": 10, "source": "runs"}

    # Reopen store from disk to verify SQLite persistence
    reopened = StudioLayoutStore(db_path)
    loaded = reopened.list_widgets("room-alpha")
    assert loaded["revision"] == 3
    assert loaded["widgets"][0]["props"] == {"limit": 10, "source": "runs"}

    undone = reopened.undo_layout("room-alpha")
    assert undone["undone"] is True
    assert undone["widgets"][0]["props"] == {"limit": 5, "source": "queue"}

    removed = reopened.remove_widget("room-alpha", "w-stats")
    assert removed["widgets"] == []

    with pytest.raises(StudioWidgetNotFound):
        reopened.remove_widget("room-alpha", "w-stats")


@pytest.mark.parametrize(
    ("x", "y", "w", "h"),
    [
        (-1, 0, 4, 2),
        (12, 0, 1, 2),
        (8, 0, 5, 2),  # x + w > 12
        (0, -1, 4, 2),
        (0, 0, 0, 2),
        (0, 0, 13, 2),
        (0, 0, 4, 0),
        (0, 0, 4, 25),
    ],
)
def test_studio_rejects_out_of_bounds_grid(tmp_path: Path, x: int, y: int, w: int, h: int):
    store = StudioLayoutStore(tmp_path / "bounds.sqlite3")
    with pytest.raises(StudioLayoutInvalid):
        store.add_widget(
            "room-bounds",
            {"id": "w-1", "type": "stat-strip", "title": "Bad", "x": x, "y": y, "w": w, "h": h},
        )


@pytest.mark.parametrize(
    "bad_text",
    [
        "<script>alert(1)</script>",
        "<iframe src='https://example.com'></iframe>",
        "javascript:alert(1)",
        "img onerror=alert(1)",
        "<b>bold</b>",
    ],
)
def test_studio_rejects_html_and_script_injection(tmp_path: Path, bad_text: str):
    store = StudioLayoutStore(tmp_path / "xss.sqlite3")
    with pytest.raises(StudioLayoutInvalid):
        store.add_widget(
            "room-xss",
            {"id": "w-bad", "type": "markdown-card", "title": bad_text, "x": 0, "y": 0, "w": 4, "h": 2},
        )
    with pytest.raises(StudioLayoutInvalid):
        store.add_widget(
            "room-xss",
            {
                "id": "w-bad-prop",
                "type": "markdown-card",
                "title": "Safe title",
                "x": 0,
                "y": 0,
                "w": 4,
                "h": 2,
                "props": {"content": bad_text},
            },
        )


def test_studio_rejects_unknown_widget_type_and_caps_history(tmp_path: Path):
    store = StudioLayoutStore(tmp_path / "hist.sqlite3")
    assert "stat-strip" in ALLOWED_WIDGET_TYPES
    with pytest.raises(StudioLayoutInvalid):
        store.add_widget(
            "room-hist",
            {"id": "w-unk", "type": "raw-html", "title": "Nope", "x": 0, "y": 0, "w": 4, "h": 2},
        )

    store.add_widget("room-hist", {"id": "w-1", "type": "stat-strip", "title": "One", "x": 0, "y": 0, "w": 4, "h": 2})
    for idx in range(MAX_HISTORY + 5):
        res = store.set_widget_props("room-hist", "w-1", {"step": idx})
    assert res["history_depth"] == MAX_HISTORY


def test_prompt_compiler_deterministic_fallback_and_downshift(monkeypatch):
    monkeypatch.delenv(COMPILER_URL_ENV, raising=False)
    res = compile_prompt(
        {
            "text": "fix typo in docs for github pack",
            "task_class": "typo",
            "requested_effort": "high",
        },
        packs=[{"id": "github", "name": "GitHub Pack", "description": "Read-only GitHub PRs and issues"}],
    )
    assert res["compiler_backend"] == "deterministic_local"
    assert res["recommended_effort"] == "none"
    assert res["downshift_warning"] is not None
    assert "reliability" in res["pillar_checks"]
    assert "understandability" in res["pillar_checks"]
    assert any(p["id"] == "github" for p in res["grounded_pointers"])


def test_prompt_compiler_mocked_local_gpu(monkeypatch):
    monkeypatch.setenv(COMPILER_URL_ENV, "http://127.0.0.1:8080/v1/chat/completions")

    class _FakeResp:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self, _n: int = -1) -> bytes:
            return json.dumps(
                {"choices": [{"message": {"content": "## Objective\nCompiled brief"}}]}
            ).encode("utf-8")

    with patch.object(urllib.request, "urlopen", return_value=_FakeResp()):
        res = compile_prompt({"text": "refactor multi-file endpoint adapter"})
    assert res["compiler_backend"] == "local_gpu"
    assert res["clean_prompt"] == "## Objective\nCompiled brief"


def test_prompt_compiler_rejects_empty_text():
    with pytest.raises(PromptCompilerInvalid):
        compile_prompt({"text": "   "})


@pytest.mark.parametrize(
    "bad_key",
    ["onclick", "onError", "onload", "innerHTML", "outerHTML", "dangerouslySetInnerHTML", "srcdoc", "__proto__", "constructor", "prototype"],
)
def test_studio_rejects_dangerous_prop_keys(bad_key: str):
    from loop_engine.studio_api import validate_props

    with pytest.raises(StudioLayoutInvalid):
        validate_props({bad_key: "alert(1)"})


def test_prompt_compiler_malformed_url_fails_open(monkeypatch):
    monkeypatch.setenv(COMPILER_URL_ENV, "http://[::1")
    res = compile_prompt({"text": "fix typo in readme"})
    assert res["compiler_backend"] == "deterministic_local"
    assert res["clean_prompt"]
