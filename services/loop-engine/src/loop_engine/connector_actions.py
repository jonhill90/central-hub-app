"""The parts every connector action is made of (specs 0046 and 0059). Standard library only.

`Request` is one call under a connector's endpoint (a method, a path of checked, percent-encoded segments, a query, an
optional body) and `Action` one entry of a kind's catalog: its summary, its parameters, whether it writes, whether it
needs the connector's key, how its request is built and how the upstream's answer is cut down to the fields a page may
show. `ConnectorRefused` is a refusal with a fixed sentence and code. connector_exec.py runs them; connector_reads.py
(the lab systems' reads) and paperclip.py (Paperclip's catalog) declare theirs with these, so neither imports the
executor.
"""

from __future__ import annotations

import re
import unicodedata
import urllib.parse
from dataclasses import dataclass
from typing import Any, Callable, Mapping

TEXT_MAX = 32_768
LIMIT_DEFAULT = 10
LIMIT_MAX = 20
LIST_MAX = 200
PATH_MAX = 512
QUERY_MAX = 200
ENCODED_REFUSED = re.compile(r"%(?:2e|2f|5c|00)", re.IGNORECASE)
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


class ConnectorRefused(Exception):
    """An action refused before (or instead of) a call: `status` the HTTP status, `code` a fixed reason and `detail`
    a fixed sentence naming a field at most, never a value."""

    def __init__(self, status: int, code: str, detail: str) -> None:
        super().__init__(detail)
        self.status, self.code, self.detail = status, code, detail

    def body(self) -> dict:
        return {"error": self.detail, "code": self.code}


class Unsupported(Exception):
    """An answer the action cannot use (a binary file, a folder where a file was asked): status `unsupported`."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def bad(detail: str) -> ConnectorRefused:
    return ConnectorRefused(400, "invalid_params", detail)


@dataclass(frozen=True)
class Request:
    method: str
    path: str
    query: tuple[tuple[str, str], ...] = ()
    accept: str = "application/json"
    as_text: bool = False
    body: bytes | None = None
    content_type: str | None = None
    empty_ok: bool = False  # a write answered 204 with no body is a success


@dataclass(frozen=True)
class Action:
    summary: str
    params: tuple[str, ...]
    writes: bool
    build: Callable[[Mapping[str, Any]], Request] | None = None
    shape: Callable[[Any, Mapping[str, Any]], tuple[Any, bool]] | None = None
    key: str = "required"  # "required" (secret_ref_missing without one) or "optional" (the call goes keyless)
    # Spec 0078: the parameters that are an upstream's opaque ids (Cloudflare's 32 hex digits), which `build` checks
    # against a fixed alphabet: the approval queue's look-alike-key test passes them, and only them.
    ids: tuple[str, ...] = ()


# --- the parameters ------------------------------------------------------------------------------------------------------


def plain(value: Any, what: str, high: int, *, multiline: bool = False) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= high:
        raise bad(f"{what} is a string of 1 to {high} characters")
    allowed = ("\n", "\t") if multiline else ()
    if any(unicodedata.category(ch) in ("Cc", "Cs") and ch not in allowed for ch in value):
        raise bad(f"{what} has a control character")
    return value


def limit(params: Mapping[str, Any], high: int = LIMIT_MAX) -> int:
    value = params.get("limit", LIMIT_DEFAULT)
    if type(value) is not int or not 1 <= value <= high:
        raise bad(f"limit is a whole number from 1 to {high}")
    return value


def name(params: Mapping[str, Any], key: str, rule: re.Pattern = NAME, what: str | None = None) -> str:
    """One path segment from a fixed alphabet (a node, a realm, a namespace, a mount): never '.' or '..'."""
    value = params.get(key)
    if not isinstance(value, str) or not rule.match(value) or value in (".", ".."):
        raise bad(what or f"{key} is 1 to 64 letters, digits, '.', '_' or '-'")
    return value


def check_path(value: Any, what: str = "path", *, folder: bool = False) -> list[str]:
    """A path inside the repository or vault, as its segments: no leading '/', no backslash, no control character, no
    empty, '.' or '..' segment (so nothing climbs out of the folder it names). A folder may be '' (the root) and may end
    with '/'. The same holds of the path percent-decoded (up to three times, until it stops changing), and no encoded
    '.', '/', '\\' or NUL is taken at all, so an upstream that decodes again still finds nothing that climbs."""
    if not isinstance(value, str) or len(value) > PATH_MAX:
        raise bad(f"{what} is a string of at most {PATH_MAX} characters")
    if folder:
        value = value[:-1] if value.endswith("/") else value
        if value == "":
            return []
    forms = [value]
    for _ in range(3):
        decoded = urllib.parse.unquote(forms[-1])
        if decoded == forms[-1]:
            break
        forms.append(decoded)
    for form in forms:
        if ENCODED_REFUSED.search(form):
            raise bad(f"{what} has no percent-encoded '.', '/', '\\' or NUL")
        if not form or form.startswith("/") or "\\" in form:
            raise bad(f"{what} is relative: no leading '/' and no backslash")
        if any(unicodedata.category(ch) in ("Cc", "Cs") for ch in form):
            raise bad(f"{what} has a control character")
        if any(s in ("", ".", "..") for s in form.split("/")):
            raise bad(f"{what} has no empty, '.' or '..' segment")
    return value.split("/")


def quoted(segments: list[str]) -> str:
    return "/".join(urllib.parse.quote(s, safe="") for s in segments)


def seg(value: str) -> str:
    return urllib.parse.quote(value, safe="")


def known(params: Any, allowed: tuple[str, ...]) -> Mapping[str, Any]:
    if not isinstance(params, dict):
        raise bad("params is a JSON object")
    unknown = sorted(k for k in params if k not in allowed)
    if unknown:
        raise bad("unknown param: " + ", ".join(str(k)[:32] for k in unknown[:5]))
    return params


# --- the answers ---------------------------------------------------------------------------------------------------------


def cut(value: Any, high: int) -> Any:
    return value[:high] if isinstance(value, str) else value


def scalar(value: Any, high: int = 200) -> Any:
    """A value a page may show as it is: a string (cut), a number, a boolean or None; anything else is None."""
    if isinstance(value, str):
        return value[:high]
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, (int, float)):
        return value
    return None


def pick(raw: Mapping[str, Any], keys: tuple[str, ...], high: int = 200) -> dict:
    return {k: scalar(raw.get(k), high) for k in keys}


def items_of(raw: Any, *keys: str) -> list:
    """The list an answer carries: itself, or the first of `keys` holding one; ValueError when there is none."""
    if isinstance(raw, list):
        return raw
    if isinstance(raw, dict):
        for k in keys:
            if isinstance(raw.get(k), list):
                return raw[k]
    raise ValueError("no list")


def listed(items: list[dict], high: int) -> tuple[dict, bool]:
    shown = items[:high]
    return {"items": shown, "count": len(shown), "total": len(items), "truncated": len(items) > high}, len(items) > high


__all__ = ["Action", "ConnectorRefused", "LIMIT_DEFAULT", "LIMIT_MAX", "LIST_MAX", "PATH_MAX", "QUERY_MAX", "Request",
           "TEXT_MAX", "Unsupported", "bad", "check_path", "cut", "items_of", "known", "limit", "listed", "name", "pick",
           "plain", "quoted", "scalar", "seg"]
