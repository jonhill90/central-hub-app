"""Optional System-1 pre-triage HTTP client (GLiClass / GLiNER compatible). Standard library only.

Provides bounded, fail-closed/advisory zero-shot classification (`classify`), entity extraction (`extract`), and
health probing (`health`) against an operator-configured System-1 service (`HUB_SYSTEM1_URL`).

When `HUB_SYSTEM1_URL` is unset, `system1_from_env()` returns `None` and makes zero HTTP calls.
Every transport error, redirect, size overrun, non-200 status, or malformed JSON payload raises `System1Error` with
a fixed redacted reason that never exposes API keys, URLs, IP addresses, or raw input text.
"""

from __future__ import annotations

import http.client
import json
import math
import os
import ssl
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Callable, Mapping, Sequence
from urllib.parse import urlsplit

from .embeddings import (
    HUB_KEY_FILE_ENV as EMBEDDINGS_KEY_FILE_ENV,
    MAX_KEY_FILE_BYTES,
    _has_control_char,
    _validate_api_key,
    read_api_key_file,
)

SYSTEM1_URL_ENV = "HUB_SYSTEM1_URL"
SYSTEM1_API_KEY_FILE_ENV = "HUB_SYSTEM1_API_KEY_FILE"
SYSTEM1_API_KEY_ENV = "HUB_SYSTEM1_API_KEY"
SYSTEM1_TIMEOUT_ENV = "HUB_SYSTEM1_TIMEOUT"
SYSTEM1_POLICY_MODE_ENV = "HUB_SYSTEM1_POLICY_MODE"

SYSTEM1_POLICY_MODES = ("off", "advisory", "fail_closed")
DEFAULT_SYSTEM1_TIMEOUT = 1.5
MIN_SYSTEM1_TIMEOUT = 0.2
MAX_SYSTEM1_TIMEOUT = 30.0
MAX_SYSTEM1_RESPONSE_BYTES = 1 * 1024 * 1024
MAX_TEXT_LEN = 32_000
MAX_LABELS = 64
MAX_LABEL_LEN = 128
MAX_ENTITIES = 256
USER_AGENT = "loop-engine-system1/1"


class System1Error(Exception):
    """A redacted System-1 transport, HTTP, or payload error. Never contains keys, URLs, or input text."""

    def __init__(self, message: str, *, code: str = "system1_error", status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass(frozen=True)
class System1Request:
    """One HTTP request to the System-1 service. `__repr__` hides headers and URL."""

    method: str
    url: str
    body: bytes | None = None
    headers: dict[str, str] = field(default_factory=dict)
    timeout: float = DEFAULT_SYSTEM1_TIMEOUT
    max_response_bytes: int = MAX_SYSTEM1_RESPONSE_BYTES

    def __repr__(self) -> str:
        nbytes = 0 if self.body is None else len(self.body)
        return f"System1Request(method={self.method!r}, bytes={nbytes}, timeout={self.timeout!r})"


@dataclass(frozen=True)
class System1Response:
    """One HTTP response from the System-1 service."""

    status: int
    body: bytes


System1Transport = Callable[[System1Request], Any]


def _normalize_system1_url(base_url: str) -> str:
    if not isinstance(base_url, str) or _has_control_char(base_url):
        raise ValueError(f"{SYSTEM1_URL_ENV} must be an http(s) base URL with no query or fragment")
    cleaned = base_url.strip()
    split = urlsplit(cleaned)
    if (
        split.scheme not in ("http", "https")
        or not split.hostname
        or split.query
        or split.fragment
        or split.username is not None
        or split.password is not None
        or any(c.isspace() for c in cleaned)
    ):
        raise ValueError(f"{SYSTEM1_URL_ENV} must be an http(s) base URL with no query or fragment")
    return cleaned.rstrip("/")


def _parse_system1_timeout(raw: str | None) -> float:
    if raw is None or not raw.strip():
        return DEFAULT_SYSTEM1_TIMEOUT
    try:
        value = float(raw.strip())
    except ValueError:
        raise ValueError(f"{SYSTEM1_TIMEOUT_ENV} must be a finite number of seconds") from None
    if not math.isfinite(value):
        raise ValueError(f"{SYSTEM1_TIMEOUT_ENV} must be a finite number of seconds")
    return max(MIN_SYSTEM1_TIMEOUT, min(MAX_SYSTEM1_TIMEOUT, value))


@dataclass(frozen=True)
class System1Config:
    """Validated configuration for `System1Client`. `__repr__` never exposes `api_key` or `base_url`."""

    base_url: str
    api_key: str | None = None
    timeout: float = DEFAULT_SYSTEM1_TIMEOUT
    policy_mode: str = "off"
    max_response_bytes: int = MAX_SYSTEM1_RESPONSE_BYTES

    def __post_init__(self) -> None:
        normalized = _normalize_system1_url(self.base_url)
        object.__setattr__(self, "base_url", normalized)
        if self.api_key is not None:
            _validate_api_key(self.api_key, env_name=SYSTEM1_API_KEY_ENV)
        if (
            isinstance(self.timeout, bool)
            or not isinstance(self.timeout, (int, float))
            or not math.isfinite(self.timeout)
            or self.timeout <= 0
        ):
            raise ValueError("timeout must be a positive finite number")
        object.__setattr__(self, "timeout", float(self.timeout))
        if not isinstance(self.policy_mode, str) or self.policy_mode not in SYSTEM1_POLICY_MODES:
            raise ValueError(f"{SYSTEM1_POLICY_MODE_ENV} must be one of {SYSTEM1_POLICY_MODES}")
        if (
            isinstance(self.max_response_bytes, bool)
            or not isinstance(self.max_response_bytes, int)
            or not 1024 <= self.max_response_bytes <= 16 * 1024 * 1024
        ):
            raise ValueError("max_response_bytes must be an integer between 1024 and 16777216")

    def __repr__(self) -> str:
        return (
            f"System1Config(policy_mode={self.policy_mode!r}, timeout={self.timeout!r}, "
            f"has_key={self.api_key is not None})"
        )


@dataclass(frozen=True)
class System1Classification:
    """Validated zero-shot classification result."""

    label: str
    score: float
    scores: dict[str, float]
    multi_label: bool = False
    model: str | None = None


@dataclass(frozen=True)
class System1Entity:
    """Validated named-entity extraction span."""

    text: str
    label: str
    score: float
    start: int | None = None
    end: int | None = None


def _direct_system1_transport(req: System1Request) -> System1Response:
    """Direct stdlib HTTP(S) transport for operator-configured `HUB_SYSTEM1_URL` endpoints.

    Enforces strict `http`/`https` scheme, no redirects, bounded response size, and redacted errors.
    """
    split = urlsplit(req.url or "")
    if (
        split.scheme not in ("http", "https")
        or not split.hostname
        or split.query
        or split.fragment
        or split.username is not None
        or split.password is not None
    ):
        raise System1Error("invalid system1 endpoint URL", code="url_refused")
    if req.method not in ("GET", "POST"):
        raise System1Error("unsupported system1 HTTP method", code="method_refused")
    if split.scheme == "https":
        conn: http.client.HTTPConnection = http.client.HTTPSConnection(
            split.hostname,
            split.port or 443,
            timeout=req.timeout,
            context=ssl.create_default_context(),
        )
    else:
        conn = http.client.HTTPConnection(split.hostname, split.port or 80, timeout=req.timeout)
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
        **req.headers,
        "Connection": "close",
    }
    try:
        conn.request(req.method, split.path or "/", body=req.body, headers=headers)
        resp = conn.getresponse()
        if 300 <= resp.status < 400:
            raise System1Error("system1 endpoint returned a redirect", code="redirect_refused", status=resp.status)
        limit = req.max_response_bytes
        data = resp.read(limit + 1)
        if len(data) > limit:
            raise System1Error("system1 response exceeded size limit", code="response_too_large")
        return System1Response(resp.status, data)
    except System1Error:
        raise
    except TimeoutError:
        raise System1Error("system1 request timed out", code="timeout") from None
    except ssl.SSLError:
        raise System1Error("system1 TLS handshake failed", code="tls_failed") from None
    except OSError:
        raise System1Error("system1 endpoint could not be reached", code="connect_failed") from None
    except http.client.HTTPException:
        raise System1Error("system1 HTTP protocol error", code="protocol_error") from None
    finally:
        conn.close()


def _check_text(text: Any) -> str:
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT_LEN or "\x00" in text:
        raise ValueError(f"text must be a non-empty string up to {MAX_TEXT_LEN} characters with no NUL")
    return text


def _check_labels(labels: Any) -> list[str]:
    if isinstance(labels, (str, bytes)) or not isinstance(labels, Sequence):
        raise ValueError("labels must be a non-empty sequence of label strings")
    out: list[str] = []
    seen: set[str] = set()
    for raw in labels:
        if not isinstance(raw, str):
            raise ValueError("each label must be a string")
        cleaned = raw.strip()
        if (
            not cleaned
            or len(cleaned) > MAX_LABEL_LEN
            or any(unicodedata.category(c).startswith("C") for c in cleaned)
        ):
            raise ValueError(f"each label must be 1 to {MAX_LABEL_LEN} non-control characters")
        if cleaned not in seen:
            seen.add(cleaned)
            out.append(cleaned)
    if not 1 <= len(out) <= MAX_LABELS:
        raise ValueError(f"labels must contain 1 to {MAX_LABELS} distinct labels")
    return out


def _check_score(value: Any, what: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise System1Error(f"system1 returned malformed {what}", code="malformed_payload")
    score = float(value)
    if not math.isfinite(score) or not 0.0 <= score <= 1.0:
        raise System1Error(f"system1 returned out-of-range {what}", code="malformed_payload")
    return score


def _parse_json_object(raw: Any, endpoint: str) -> dict[str, Any]:
    if not isinstance(raw, (bytes, bytearray)):
        raise System1Error(f"system1 {endpoint} returned malformed payload", code="malformed_payload")
    try:
        data = json.loads(bytes(raw).decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise System1Error(f"system1 {endpoint} returned malformed JSON", code="malformed_payload") from None
    if not isinstance(data, dict):
        raise System1Error(f"system1 {endpoint} returned non-object JSON", code="malformed_payload")
    return data


def _parse_classification(
    data: dict[str, Any],
    *,
    multi_label: bool,
    allowed_labels: Sequence[str] | None = None,
) -> System1Classification:
    allowed_set = set(allowed_labels) if allowed_labels is not None else None
    scores: dict[str, float] = {}
    if isinstance(data.get("scores"), dict):
        for k, v in data["scores"].items():
            if not isinstance(k, str) or not k.strip() or len(k) > MAX_LABEL_LEN:
                raise System1Error("system1 classify returned malformed label", code="malformed_payload")
            scores[k.strip()] = _check_score(v, "score")
    elif isinstance(data.get("scores"), list) or isinstance(data.get("results"), list) or isinstance(data.get("labels"), list):
        items = (
            data.get("scores")
            if isinstance(data.get("scores"), list)
            else data.get("results")
            if isinstance(data.get("results"), list)
            else data.get("labels")
        )
        for item in items:  # type: ignore[union-attr]
            if not isinstance(item, dict):
                raise System1Error("system1 classify returned malformed item", code="malformed_payload")
            lbl = item.get("label")
            if not isinstance(lbl, str) or not lbl.strip() or len(lbl) > MAX_LABEL_LEN:
                raise System1Error("system1 classify returned malformed label", code="malformed_payload")
            scores[lbl.strip()] = _check_score(item.get("score"), "score")
    elif "label" in data and "score" in data:
        lbl = data.get("label")
        if not isinstance(lbl, str) or not lbl.strip() or len(lbl) > MAX_LABEL_LEN:
            raise System1Error("system1 classify returned malformed label", code="malformed_payload")
        scores[lbl.strip()] = _check_score(data.get("score"), "score")

    if not scores:
        raise System1Error("system1 classify returned no scores", code="malformed_payload")

    if allowed_set is not None:
        for lbl in scores:
            if lbl not in allowed_set:
                raise System1Error("system1 classify returned unexpected label", code="malformed_payload")

    if "label" in data or "score" in data:
        if "label" not in data or "score" not in data:
            raise System1Error("system1 classify returned partial top label/score", code="malformed_payload")
        top_label = data["label"]
        if not isinstance(top_label, str) or not top_label.strip():
            raise System1Error("system1 classify returned malformed top label", code="malformed_payload")
        top_label = top_label.strip()
        if allowed_set is not None and top_label not in allowed_set:
            raise System1Error("system1 classify returned unexpected top label", code="malformed_payload")
        top_score = _check_score(data["score"], "top score")
        if top_label in scores and abs(scores[top_label] - top_score) > 1e-6:
            raise System1Error("system1 classify top score disagrees with scores map", code="malformed_payload")
        scores.setdefault(top_label, top_score)
        max_score = max(scores.values())
        if max_score > top_score + 1e-6:
            raise System1Error("system1 classify top label disagrees with highest score", code="malformed_payload")
    elif "top_label" in data:
        top_label = data["top_label"]
        if not isinstance(top_label, str) or not top_label.strip():
            raise System1Error("system1 classify returned malformed top_label", code="malformed_payload")
        top_label = top_label.strip()
        if allowed_set is not None and top_label not in allowed_set:
            raise System1Error("system1 classify returned unexpected top_label", code="malformed_payload")
        if top_label not in scores:
            raise System1Error("system1 classify top_label missing from scores", code="malformed_payload")
        top_score = scores[top_label]
        max_score = max(scores.values())
        if max_score > top_score + 1e-6:
            raise System1Error("system1 classify top_label disagrees with highest score", code="malformed_payload")
    else:
        top_label, top_score = max(scores.items(), key=lambda kv: (kv[1], kv[0]))

    model_raw = data.get("model")
    if model_raw is not None and not isinstance(model_raw, str):
        raise System1Error("system1 classify returned malformed model field", code="malformed_payload")
    model = model_raw.strip()[:128] if isinstance(model_raw, str) and model_raw.strip() else None
    return System1Classification(
        label=top_label,
        score=top_score,
        scores=scores,
        multi_label=multi_label,
        model=model,
    )


def _parse_entities(data: dict[str, Any], *, threshold: float) -> list[System1Entity]:
    raw_entities = data.get("entities")
    if not isinstance(raw_entities, list) or len(raw_entities) > MAX_ENTITIES:
        raise System1Error("system1 extract returned malformed entities list", code="malformed_payload")
    out: list[System1Entity] = []
    for item in raw_entities:
        if not isinstance(item, dict):
            raise System1Error("system1 extract returned malformed entity", code="malformed_payload")
        ent_text = item.get("text")
        ent_label = item.get("label")
        if not isinstance(ent_text, str) or not ent_text or len(ent_text) > MAX_TEXT_LEN:
            raise System1Error("system1 extract returned malformed entity text", code="malformed_payload")
        if not isinstance(ent_label, str) or not ent_label.strip() or len(ent_label) > MAX_LABEL_LEN:
            raise System1Error("system1 extract returned malformed entity label", code="malformed_payload")
        score = _check_score(item.get("score"), "entity score")
        start = item.get("start")
        end = item.get("end")
        if start is not None and (isinstance(start, bool) or not isinstance(start, int) or start < 0):
            raise System1Error("system1 extract returned malformed entity start", code="malformed_payload")
        if end is not None and (isinstance(end, bool) or not isinstance(end, int) or end < 0):
            raise System1Error("system1 extract returned malformed entity end", code="malformed_payload")
        if start is not None and end is not None and start > end:
            raise System1Error("system1 extract returned invalid entity span", code="malformed_payload")
        if score >= threshold:
            out.append(System1Entity(text=ent_text, label=ent_label.strip(), score=score, start=start, end=end))
    return out


class System1Client:
    """Stdlib HTTP client for optional System-1 pre-triage (`classify`, `extract`, `health`)."""

    def __init__(self, config: System1Config, *, transport: System1Transport | None = None) -> None:
        if not isinstance(config, System1Config):
            raise TypeError("config must be a System1Config")
        self._config = config
        self._transport: System1Transport = transport or _direct_system1_transport

    @property
    def config(self) -> System1Config:
        return self._config

    @property
    def policy_mode(self) -> str:
        return self._config.policy_mode

    def __repr__(self) -> str:  # never leaks key or URL
        return f"System1Client(policy_mode={self._config.policy_mode!r}, timeout={self._config.timeout!r})"

    def _headers(self, *, json_body: bool) -> dict[str, str]:
        headers: dict[str, str] = {}
        if json_body:
            headers["Content-Type"] = "application/json"
        if self._config.api_key is not None:
            headers["Authorization"] = f"Bearer {self._config.api_key}"
        return headers

    def _send(self, method: str, path: str, payload: dict[str, Any] | None = None) -> System1Response:
        body = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = System1Request(
            method=method,
            url=f"{self._config.base_url}{path}",
            body=body,
            headers=self._headers(json_body=body is not None),
            timeout=self._config.timeout,
            max_response_bytes=self._config.max_response_bytes,
        )
        return self._send_request(req)

    def _send_request(self, req: System1Request) -> System1Response:
        try:
            resp = self._transport(req)
        except System1Error:
            raise
        except TimeoutError:
            raise System1Error("system1 request timed out", code="timeout") from None
        except Exception as exc:  # noqa: BLE001 - never leak transport exception text (may hold URL/key)
            raise System1Error(
                f"system1 endpoint could not be reached ({exc.__class__.__name__})",
                code="transport_error",
            ) from None
        status = getattr(resp, "status", None)
        raw_body = getattr(resp, "body", None)
        if isinstance(status, bool) or not isinstance(status, int) or not isinstance(raw_body, (bytes, bytearray)):
            raise System1Error("system1 transport returned invalid response", code="malformed_payload")
        if 300 <= status < 400:
            raise System1Error("system1 endpoint returned a redirect", code="redirect_refused", status=status)
        if len(raw_body) > self._config.max_response_bytes:
            raise System1Error("system1 response exceeded size limit", code="response_too_large")
        return System1Response(status, bytes(raw_body))

    def classify(
        self,
        text: str,
        labels: Sequence[str],
        *,
        multi_label: bool = False,
    ) -> System1Classification:
        """Run zero-shot classification over `labels`."""
        checked_text = _check_text(text)
        checked_labels = _check_labels(labels)
        if not isinstance(multi_label, bool):
            raise ValueError("multi_label must be a bool")
        classify_path = "/classify" if self._config.base_url.endswith("/v1") else "/v1/classify"
        resp = self._send(
            "POST",
            classify_path,
            {"text": checked_text, "labels": checked_labels, "multi_label": multi_label},
        )
        if resp.status != 200:
            raise System1Error(
                f"system1 classify returned HTTP {resp.status}",
                code="http_error",
                status=resp.status,
            )
        data = _parse_json_object(resp.body, "classify")
        return _parse_classification(data, multi_label=multi_label, allowed_labels=checked_labels)

    def extract(
        self,
        text: str,
        labels: Sequence[str],
        *,
        threshold: float = 0.4,
    ) -> list[System1Entity]:
        """Extract typed entity spans for `labels` above `threshold`."""
        checked_text = _check_text(text)
        checked_labels = _check_labels(labels)
        if (
            isinstance(threshold, bool)
            or not isinstance(threshold, (int, float))
            or not math.isfinite(threshold)
            or not 0.0 <= float(threshold) <= 1.0
        ):
            raise ValueError("threshold must be a finite number between 0.0 and 1.0")
        extract_path = "/extract" if self._config.base_url.endswith("/v1") else "/v1/extract"
        resp = self._send(
            "POST",
            extract_path,
            {"text": checked_text, "labels": checked_labels, "threshold": float(threshold)},
        )
        if resp.status != 200:
            raise System1Error(
                f"system1 extract returned HTTP {resp.status}",
                code="http_error",
                status=resp.status,
            )
        data = _parse_json_object(resp.body, "extract")
        return _parse_entities(data, threshold=float(threshold))

    def health(self) -> dict[str, Any]:
        """Probe System-1 service health (`GET /health`)."""
        base = self._config.base_url
        if base.endswith("/v1"):
            health_url = f"{base[:-3]}/health"
            req = System1Request(
                method="GET",
                url=health_url,
                body=None,
                headers=self._headers(json_body=False),
                timeout=self._config.timeout,
                max_response_bytes=self._config.max_response_bytes,
            )
            resp = self._send_request(req)
        else:
            resp = self._send("GET", "/health")
        if resp.status != 200:
            raise System1Error(
                f"system1 health returned HTTP {resp.status}",
                code="http_error",
                status=resp.status,
            )
        data = _parse_json_object(resp.body, "health")
        status_val = data.get("status")
        if status_val is not None and not isinstance(status_val, str):
            raise System1Error("system1 health returned malformed status", code="malformed_payload")
        ok_val = data.get("ok")
        if ok_val is not None and not isinstance(ok_val, bool):
            raise System1Error("system1 health returned malformed ok field", code="malformed_payload")
        status_str = status_val.strip()[:64] if isinstance(status_val, str) and status_val.strip() else "ok"
        ok = ok_val if isinstance(ok_val, bool) else status_str.lower() in ("ok", "healthy", "ready")
        out: dict[str, Any] = {"ok": ok, "status": status_str}
        models = data.get("models")
        if isinstance(models, list) and all(isinstance(m, str) for m in models):
            out["models"] = [m[:128] for m in models[:32]]
        return out


def system1_policy_mode_from_env(env: Mapping[str, str] | None = None) -> str:
    """Resolve `HUB_SYSTEM1_POLICY_MODE`. Explicit modes are honored even if `HUB_SYSTEM1_URL` is unset
    so `fail_closed` cannot silently degrade to `'off'`. Defaults to `'advisory'` when URL is set, else `'off'`."""
    env = os.environ if env is None else env
    url = env.get(SYSTEM1_URL_ENV, "").strip()
    raw_mode = env.get(SYSTEM1_POLICY_MODE_ENV, "").strip().lower()
    if raw_mode:
        if raw_mode not in SYSTEM1_POLICY_MODES:
            raise ValueError(f"{SYSTEM1_POLICY_MODE_ENV} must be one of {SYSTEM1_POLICY_MODES}")
        return raw_mode
    return "advisory" if url else "off"


def system1_from_env(
    env: Mapping[str, str] | None = None,
    *,
    transport: System1Transport | None = None,
) -> System1Client | None:
    """Build a `System1Client` from environment variables, or return `None` when `HUB_SYSTEM1_URL` is unset
    (performing zero HTTP calls and zero file reads)."""
    env = os.environ if env is None else env
    url = env.get(SYSTEM1_URL_ENV, "").strip()
    if not url:
        return None
    key_file = env.get(SYSTEM1_API_KEY_FILE_ENV, "").strip()
    fallback_key_file = env.get(EMBEDDINGS_KEY_FILE_ENV, "").strip()
    api_key: str | None
    if key_file:
        api_key = read_api_key_file(key_file, env_name=SYSTEM1_API_KEY_FILE_ENV)
    elif fallback_key_file:
        api_key = read_api_key_file(fallback_key_file, env_name=EMBEDDINGS_KEY_FILE_ENV)
    else:
        raw_key = env.get(SYSTEM1_API_KEY_ENV, "")
        if raw_key:
            if _has_control_char(raw_key, allow_newlines=True):
                raise ValueError(f"{SYSTEM1_API_KEY_ENV} contains disallowed control characters")
            stripped_key = raw_key.strip(" \r\n")
            if stripped_key and len(stripped_key) <= MAX_KEY_FILE_BYTES:
                api_key = _validate_api_key(stripped_key, env_name=SYSTEM1_API_KEY_ENV)
            elif stripped_key:
                raise ValueError(f"{SYSTEM1_API_KEY_ENV} exceeds {MAX_KEY_FILE_BYTES} characters")
            else:
                api_key = None
        else:
            api_key = None
    timeout = _parse_system1_timeout(env.get(SYSTEM1_TIMEOUT_ENV))
    policy_mode = system1_policy_mode_from_env(env)
    config = System1Config(base_url=url, api_key=api_key, timeout=timeout, policy_mode=policy_mode)
    return System1Client(config, transport=transport)


__all__ = [
    "DEFAULT_SYSTEM1_TIMEOUT",
    "MAX_SYSTEM1_RESPONSE_BYTES",
    "MAX_SYSTEM1_TIMEOUT",
    "MIN_SYSTEM1_TIMEOUT",
    "SYSTEM1_API_KEY_ENV",
    "SYSTEM1_API_KEY_FILE_ENV",
    "SYSTEM1_POLICY_MODES",
    "SYSTEM1_POLICY_MODE_ENV",
    "SYSTEM1_TIMEOUT_ENV",
    "SYSTEM1_URL_ENV",
    "System1Classification",
    "System1Client",
    "System1Config",
    "System1Entity",
    "System1Error",
    "System1Request",
    "System1Response",
    "System1Transport",
    "_direct_system1_transport",
    "system1_from_env",
    "system1_policy_mode_from_env",
]
