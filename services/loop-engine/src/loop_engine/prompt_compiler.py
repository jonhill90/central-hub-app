"""On-the-fly local prompt compiler (SPEC-0091).

Pure Python stdlib module that turns raw operator text into a structured,
grounded brief with model/effort recommendations from ``effort_router``,
D-0005 6+2 pillar checks, grounded capability pointers, and an optional
fail-open local OpenAI-compatible GPU rewrite (`LOCAL_PROMPT_COMPILER_URL`).
"""

from __future__ import annotations

import http.client
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from .effort_router import route_effort

COMPILER_URL_ENV = "LOCAL_PROMPT_COMPILER_URL"
COMPILER_MODEL_ENV = "LOCAL_PROMPT_COMPILER_MODEL"
DEFAULT_TIMEOUT_SECONDS = 2.5
MAX_RAW_TEXT_LEN = 8000
_TOKEN_RE = re.compile(r"[a-z0-9][a-z0-9_-]{2,}")


class PromptCompilerInvalid(ValueError):
    """Raised when a prompt compile request payload is invalid."""


def _validate_endpoint_url(raw_url: str) -> str | None:
    url = raw_url.strip()
    if not url:
        return None
    try:
        parsed = urllib.parse.urlparse(url)
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    if parsed.username or parsed.password:
        return None
    return url


def _extract_grounded_pointers(
    text: str,
    manifest: dict[str, Any] | None = None,
    packs: list[dict[str, Any]] | None = None,
) -> list[dict[str, str]]:
    tokens = set(_TOKEN_RE.findall(text.lower()))
    if not tokens:
        return []
    pointers: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()

    def _consider(kind: str, item_id: str, label: str, haystack: str) -> None:
        if len(pointers) >= 8:
            return
        key = (kind, item_id)
        if key in seen or not item_id:
            return
        item_tokens = set(_TOKEN_RE.findall(haystack.lower()))
        overlap = sorted(tokens & item_tokens)
        if overlap:
            seen.add(key)
            pointers.append({
                "kind": kind,
                "id": item_id,
                "label": label or item_id,
                "reason": f"matched keywords: {', '.join(overlap[:3])}",
            })

    if isinstance(manifest, dict):
        for pack in manifest.get("packs") or []:
            if isinstance(pack, dict):
                pid = str(pack.get("id") or pack.get("pack_id") or "")
                name = str(pack.get("name") or pid)
                _consider("pack", pid, name, f"{pid} {name} {pack.get('description', '')}")
        for conn in manifest.get("connectors") or []:
            if isinstance(conn, dict):
                cid = str(conn.get("id") or "")
                name = str(conn.get("name") or cid)
                _consider("connector", cid, name, f"{cid} {name} {conn.get('kind', '')}")
        for mem in manifest.get("memory_providers") or []:
            if isinstance(mem, dict):
                mid = str(mem.get("id") or mem.get("name") or "")
                _consider("memory_provider", mid, mid, f"{mid} {mem.get('kind', '')}")

    if isinstance(packs, list):
        for pack in packs:
            if isinstance(pack, dict):
                pid = str(pack.get("id") or pack.get("pack_id") or "")
                name = str(pack.get("name") or pid)
                _consider("pack", pid, name, f"{pid} {name} {pack.get('description', '')}")

    return pointers


def _deterministic_clean_prompt(raw_text: str, pointers: list[dict[str, str]], effort: dict[str, Any]) -> str:
    collapsed = " ".join(raw_text.strip().split())
    lines = [
        "## Objective",
        collapsed,
        "",
        "## Routing",
        f"- Recommended model: `{effort['recommended_model']}` (effort: `{effort['recommended_effort']}`)",
        f"- Complexity tier: `{effort['complexity_tier']}`",
    ]
    if effort.get("downshift_warning"):
        lines.append(f"- Downshift warning: {effort['downshift_warning']}")
    if pointers:
        lines.append("")
        lines.append("## Grounded Pointers")
        for ptr in pointers:
            lines.append(f"- `{ptr['kind']}:{ptr['id']}` — {ptr['label']} ({ptr['reason']})")
    return "\n".join(lines)


def _try_local_gpu_compile(
    raw_text: str,
    pointers: list[dict[str, str]],
    effort: dict[str, Any],
    endpoint_url: str,
    model: str,
    timeout: float,
) -> str | None:
    payload = {
        "model": model,
        "temperature": 0,
        "max_tokens": 512,
        "messages": [
            {
                "role": "system",
                "content": (
                    "Rewrite the operator note into a concise, actionable engineering brief with Objective, "
                    "Constraints, and Done Gate. Preserve facts only."
                ),
            },
            {
                "role": "user",
                "content": json.dumps(
                    {
                        "raw_text": raw_text,
                        "grounded_pointers": pointers,
                        "recommended_model": effort["recommended_model"],
                        "recommended_effort": effort["recommended_effort"],
                    }
                ),
            },
        ],
    }
    req = urllib.request.Request(
        endpoint_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    bounded_timeout = max(0.1, min(timeout, 3.0))
    try:
        with urllib.request.urlopen(req, timeout=bounded_timeout) as resp:  # noqa: S310
            if getattr(resp, "status", 200) != 200:
                return None
            data = json.loads(resp.read(64 * 1024).decode("utf-8"))
    except (
        http.client.HTTPException,
        urllib.error.URLError,
        TimeoutError,
        OSError,
        ValueError,
        json.JSONDecodeError,
    ):
        return None
    choices = data.get("choices") if isinstance(data, dict) else None
    if not isinstance(choices, list) or not choices:
        return None
    message = choices[0].get("message") if isinstance(choices[0], dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, str) and content.strip():
        return content.strip()
    return None


def compile_prompt(
    payload: Any,
    *,
    manifest: dict[str, Any] | None = None,
    packs: list[dict[str, Any]] | None = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """Compile raw operator text into a grounded, routed engineering brief."""
    if not isinstance(payload, dict):
        raise PromptCompilerInvalid("body must be a JSON object")
    raw_text = payload.get("text")
    if raw_text is None:
        raw_text = payload.get("raw_text")
    if not isinstance(raw_text, str) or not raw_text.strip():
        raise PromptCompilerInvalid("text must be a non-empty string")
    if len(raw_text) > MAX_RAW_TEXT_LEN or "\x00" in raw_text:
        raise PromptCompilerInvalid(f"text must be at most {MAX_RAW_TEXT_LEN} characters with no NUL byte")

    effort_payload: dict[str, Any] = {"description": raw_text[:4000]}
    for key in ("task_class", "requested_effort", "file_count", "novel_architecture"):
        if key in payload:
            effort_payload[key] = payload[key]
    effort = route_effort(effort_payload)

    pointers = _extract_grounded_pointers(raw_text, manifest=manifest, packs=packs)
    compiler_backend = "deterministic_local"
    clean_prompt = ""

    raw_url = os.environ.get(COMPILER_URL_ENV, "")
    endpoint_url = _validate_endpoint_url(raw_url)
    if endpoint_url is not None:
        model = os.environ.get(COMPILER_MODEL_ENV, "local-compiler").strip() or "local-compiler"
        gpu_result = _try_local_gpu_compile(raw_text, pointers, effort, endpoint_url, model, timeout_seconds)
        if gpu_result is not None:
            clean_prompt = gpu_result
            compiler_backend = "local_gpu"

    if not clean_prompt:
        clean_prompt = _deterministic_clean_prompt(raw_text, pointers, effort)

    return {
        "clean_prompt": clean_prompt,
        "grounded_pointers": pointers,
        "recommended_model": effort["recommended_model"],
        "recommended_effort": effort["recommended_effort"],
        "downshift_warning": effort["downshift_warning"],
        "pillar_checks": effort["pillar_checks"],
        "compiler_backend": compiler_backend,
    }


__all__ = [
    "COMPILER_MODEL_ENV",
    "COMPILER_URL_ENV",
    "PromptCompilerInvalid",
    "compile_prompt",
]
