"""Embedding producers for retrieval (spec 0057). Standard library only.

The RAG store (spec 0033) ranks by full text and, when chunks and the query carry embeddings, by cosine similarity
too. Until spec 0057 nothing computed one. A producer turns texts into vectors:

- `HttpEmbeddingProducer`: an OpenAI-compatible `POST <base>/embeddings` (`{"model", "input": [...]}`, answered
  `{"data": [{"index", "embedding"}]}`), sent through workbench_chat's transport (a public host through safe_fetch:
  pinned, public addresses only, no redirect; loopback or a cluster Service straight), or through an explicit
  operator-env direct stdlib HTTP transport when configured via `HUB_EMBEDDINGS_URL`, the key in the Authorization
  header only, never logged or stored. The transport is a parameter, so the tests use a stub and reach no network.
- `HashingEmbeddingProducer`: deterministic and offline: each lower-cased word and word pair hashed (sha256) into
  one of `dimensions` signed buckets, the vector scaled to unit length. Not a semantic model, but texts that share
  words are near each other, so retrieval ranks by similarity with no service and no key.

`producer_from_env` picks one:
- `HUB_EMBEDDINGS_URL` (with optional `HUB_EMBEDDINGS_API_KEY_FILE` or `HUB_EMBEDDINGS_API_KEY`,
  `HUB_EMBEDDINGS_MODEL` defaulting to `"qwen3-embedding-0.6b"`, and `HUB_EMBEDDINGS_TIMEOUT` defaulting to `5.0`s
  clamped to `0.2..60.0`);
- `LOOP_ENGINE_EMBEDDINGS_URL` and `LOOP_ENGINE_EMBEDDINGS_KEY` (and `LOOP_ENGINE_EMBEDDINGS_MODEL`) for backward
  compatibility;
- `LOOP_ENGINE_EMBEDDINGS=hashing` for the offline hashing producer;
- otherwise None, and the store ingests and searches by text alone, as before.

A producer that fails never fails an ingest or a search: the store keeps the chunks without vectors, or searches by
text, and says why (`embedding_error`).
"""

from __future__ import annotations

import hashlib
import http.client
import json
import math
import os
import re
import ssl
import unicodedata
from typing import Any, Callable, Mapping, Protocol, Sequence
from urllib.parse import urlsplit

URL_ENV = "LOOP_ENGINE_EMBEDDINGS_URL"
KEY_ENV = "LOOP_ENGINE_EMBEDDINGS_KEY"
MODEL_ENV = "LOOP_ENGINE_EMBEDDINGS_MODEL"
MODE_ENV = "LOOP_ENGINE_EMBEDDINGS"
HUB_URL_ENV = "HUB_EMBEDDINGS_URL"
HUB_KEY_FILE_ENV = "HUB_EMBEDDINGS_API_KEY_FILE"
HUB_KEY_ENV = "HUB_EMBEDDINGS_API_KEY"
HUB_MODEL_ENV = "HUB_EMBEDDINGS_MODEL"
HUB_TIMEOUT_ENV = "HUB_EMBEDDINGS_TIMEOUT"
DEFAULT_MODEL = "text-embedding-3-small"
HUB_DEFAULT_MODEL = "qwen3-embedding-0.6b"
BATCH_MAX = 64
TEXT_MAX = 8000
TIMEOUT = 30.0
HUB_DEFAULT_TIMEOUT = 5.0
MIN_TIMEOUT = 0.2
MAX_TIMEOUT = 60.0
MAX_KEY_FILE_BYTES = 4096
MAX_EMBEDDINGS_RESPONSE = 16 * 1024 * 1024
_WORD = re.compile(r"\w+")
_MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$")


class EmbeddingError(Exception):
    """The producer gave no usable vectors: a fixed reason that names no key and no text."""


class EmbeddingProducer(Protocol):
    name: str

    def embed(self, texts: Sequence[str]) -> list[tuple[float, ...] | None]: ...


def _has_control_char(text: str, *, allow_newlines: bool = False) -> bool:
    for c in text:
        if allow_newlines and c in "\r\n":
            continue
        if ord(c) < 32 or ord(c) == 127 or unicodedata.category(c).startswith("C"):
            return True
    return False


def _validate_api_key(value: Any, *, env_name: str = KEY_ENV) -> str:
    if not isinstance(value, str) or not 8 <= len(value) <= MAX_KEY_FILE_BYTES:
        raise ValueError(f"{env_name} is a key of 8 to 4,096 characters on one line")
    if _has_control_char(value) or any(c.isspace() for c in value):
        raise ValueError(f"{env_name} is a key of 8 to 4,096 characters on one line")
    return value


def read_api_key_file(path: str, *, env_name: str = HUB_KEY_FILE_ENV) -> str:
    """Read a UTF-8 single-line API key (<= 4 KiB) from `path`, strip outer spaces/newlines, and reject control chars.
    Never leaks the file's contents or key value in any error message."""
    if not isinstance(path, str) or not path.strip() or "\x00" in path or _has_control_char(path):
        raise ValueError(f"{env_name} is not a valid file path")
    try:
        with open(path.strip(), "rb") as fh:
            raw = fh.read(MAX_KEY_FILE_BYTES + 1)
    except OSError:
        raise ValueError(f"{env_name} could not be read") from None
    if len(raw) > MAX_KEY_FILE_BYTES:
        raise ValueError(f"{env_name} exceeds {MAX_KEY_FILE_BYTES} bytes")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError(f"{env_name} is not valid UTF-8") from None
    if _has_control_char(text, allow_newlines=True):
        raise ValueError(f"{env_name} contains disallowed control characters")
    stripped = text.strip(" \r\n")
    if not stripped or "\n" in stripped or "\r" in stripped or any(c.isspace() for c in stripped):
        raise ValueError(f"{env_name} must be a single non-empty line with no spaces or control characters")
    return _validate_api_key(stripped, env_name=env_name)


def normalize_embeddings_url(base_url: str, *, env_name: str = URL_ENV) -> str:
    """Normalize an OpenAI-compatible embeddings base URL: accept `.../v1` (append `/embeddings`) or
    `.../v1/embeddings` (do not double-append `/embeddings`)."""
    if not isinstance(base_url, str) or _has_control_char(base_url):
        raise ValueError(f"{env_name} is an http(s) base URL such as https://host/v1, with no query")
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
        raise ValueError(f"{env_name} is an http(s) base URL such as https://host/v1, with no query")
    trimmed = cleaned.rstrip("/")
    if split.path.rstrip("/").endswith("/embeddings"):
        return trimmed
    return trimmed + "/embeddings"


def _parse_timeout(raw: str | None, *, default: float = HUB_DEFAULT_TIMEOUT, env_name: str = HUB_TIMEOUT_ENV) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError:
        raise ValueError(f"{env_name} must be a finite number of seconds") from None
    if not math.isfinite(value):
        raise ValueError(f"{env_name} must be a finite number of seconds")
    return max(MIN_TIMEOUT, min(MAX_TIMEOUT, value))


def _direct_env_transport(call: Any) -> Any:
    """Direct stdlib HTTP(S) transport for operator-configured `HUB_EMBEDDINGS_URL` endpoints only.

    Enforces strict `http`/`https` scheme, no redirects, bounded response size, and redacted errors so credentials
    and target details are never leaked. User-supplied URLs continue to use `safe_fetch.safe_request`.
    """
    from .safe_fetch import USER_AGENT, FetchError, RedirectRefusedError, ResponseTooLargeError
    from .workbench_chat import ProviderAnswer

    split = urlsplit(getattr(call, "url", "") or "")
    if (
        split.scheme not in ("http", "https")
        or not split.hostname
        or split.query
        or split.fragment
        or split.username is not None
        or split.password is not None
    ):
        raise FetchError("invalid operator embeddings URL", "url_refused")
    timeout = getattr(call, "timeout", HUB_DEFAULT_TIMEOUT)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or timeout <= 0:
        timeout = HUB_DEFAULT_TIMEOUT
    if split.scheme == "https":
        conn: http.client.HTTPConnection = http.client.HTTPSConnection(
            split.hostname,
            split.port or 443,
            timeout=float(timeout),
            context=ssl.create_default_context(),
        )
    else:
        conn = http.client.HTTPConnection(split.hostname, split.port or 80, timeout=float(timeout))
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
        **(getattr(call, "headers", None) or {}),
        "Connection": "close",
    }
    try:
        conn.request("POST", split.path or "/", body=getattr(call, "body", b""), headers=headers)
        resp = conn.getresponse()
        if 300 <= resp.status < 400:
            raise RedirectRefusedError(resp.status, None)
        data = resp.read(MAX_EMBEDDINGS_RESPONSE + 1)
        if len(data) > MAX_EMBEDDINGS_RESPONSE:
            raise ResponseTooLargeError("the embeddings response exceeded the size limit")
        return ProviderAnswer(resp.status, data)
    except FetchError:
        raise
    except TimeoutError:
        raise FetchError("the call ran past its timeout", "timeout") from None
    except ssl.SSLError:
        raise FetchError("TLS failed", "tls_failed") from None
    except OSError:
        raise FetchError("cannot connect", "connect_failed") from None
    except http.client.HTTPException:
        raise FetchError("the exchange failed", "protocol_error") from None
    finally:
        conn.close()


class HashingEmbeddingProducer:
    """Deterministic, offline feature hashing (the module says how). A text with no word has no vector (None)."""

    def __init__(self, dimensions: int = 256) -> None:
        if type(dimensions) is not int or not 8 <= dimensions <= 4096:
            raise ValueError("dimensions is a whole number from 8 to 4096")
        self.dimensions = dimensions
        self.name = f"hashing-{dimensions}"

    def embed(self, texts: Sequence[str]) -> list[tuple[float, ...] | None]:
        return [self._one(t) for t in texts]

    def _one(self, text: str) -> tuple[float, ...] | None:
        words = _WORD.findall(str(text).lower())
        features = words + [f"{a} {b}" for a, b in zip(words, words[1:])]
        vector = [0.0] * self.dimensions
        for feature in features:
            digest = hashlib.sha256(feature.encode("utf-8")).digest()
            bucket = int.from_bytes(digest[:4], "big") % self.dimensions
            vector[bucket] += 1.0 if digest[4] & 1 else -1.0
        norm = math.sqrt(math.fsum(x * x for x in vector))
        return None if norm == 0 else tuple(x / norm for x in vector)


class HttpEmbeddingProducer:
    """An OpenAI-compatible /embeddings endpoint (the module says how)."""

    def __init__(
        self,
        base_url: str,
        api_key: str | None,
        model: str = DEFAULT_MODEL,
        *,
        transport: Callable[[Any], Any] | None = None,
        timeout: float = TIMEOUT,
        allow_http: bool = False,
    ) -> None:
        normalized = normalize_embeddings_url(base_url, env_name=URL_ENV)
        split = urlsplit(normalized)
        if api_key is not None:
            _validate_api_key(api_key, env_name=KEY_ENV)
        if not isinstance(model, str) or not _MODEL.match(model):
            raise ValueError(f"{MODEL_ENV} is a model name")
        if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout must be a positive finite number")
        from .workbench_chat import default_transport, is_local_host

        self._url = normalized
        self._local = split.scheme in ("http", "https") and is_local_host(split.hostname)
        if split.scheme == "http" and not self._local and not allow_http:
            raise ValueError(f"{URL_ENV} is https unless it is loopback or a cluster Service")
        self._key = api_key
        self._model = model
        self._transport = transport or default_transport
        self._timeout = float(timeout)
        self.name = f"openai-compatible:{model}"

    def __repr__(self) -> str:  # never the key or URL
        return f"HttpEmbeddingProducer(model={self._model!r})"

    def embed(self, texts: Sequence[str]) -> list[tuple[float, ...] | None]:
        from .rag_store import RagError, check_embedding
        from .workbench_chat import ProviderCall

        out: list[tuple[float, ...] | None] = []
        headers = {"Content-Type": "application/json"}
        if self._key is not None:
            headers["Authorization"] = f"Bearer {self._key}"
        for start in range(0, len(texts), BATCH_MAX):
            batch = [str(t)[:TEXT_MAX] for t in texts[start:start + BATCH_MAX]]
            call = ProviderCall(
                self._url,
                json.dumps({"model": self._model, "input": batch}).encode("utf-8"),
                dict(headers),
                local=self._local,
                timeout=self._timeout,
            )
            try:
                answer = self._transport(call)
            except Exception as exc:  # noqa: BLE001 - the transport's own reason, never its text
                raise EmbeddingError(f"the embeddings endpoint could not be reached ({exc.__class__.__name__})") from None
            if answer.status != 200:
                raise EmbeddingError(f"the embeddings endpoint answered HTTP {answer.status}")
            try:
                data = json.loads(answer.body)["data"]
                vectors = {int(item["index"]): item["embedding"] for item in data}
                got = [check_embedding(vectors[i], "an embedding") for i in range(len(batch))]
            except (ValueError, KeyError, TypeError, RagError):
                raise EmbeddingError("the embeddings endpoint answered no vector for each text") from None
            if len({len(v) for v in got}) > 1:
                raise EmbeddingError("the embeddings endpoint answered vectors of different dimensions")
            out.extend(got)
        return out


def producer_from_env(
    env: Mapping[str, str] | None = None,
    *,
    transport: Callable[[Any], Any] | None = None,
) -> EmbeddingProducer | None:
    """The producer the environment names (the module says which), or None: retrieval by text alone."""
    env = os.environ if env is None else env
    hub_url = env.get(HUB_URL_ENV, "").strip()
    if hub_url:
        key_file = env.get(HUB_KEY_FILE_ENV, "").strip()
        if key_file:
            api_key: str | None = read_api_key_file(key_file, env_name=HUB_KEY_FILE_ENV)
        else:
            raw_key = env.get(HUB_KEY_ENV, "")
            if raw_key:
                if _has_control_char(raw_key, allow_newlines=True):
                    raise ValueError(f"{HUB_KEY_ENV} contains disallowed control characters")
                stripped_key = raw_key.strip(" \r\n")
                api_key = _validate_api_key(stripped_key, env_name=HUB_KEY_ENV) if stripped_key else None
            else:
                api_key = None
        model = env.get(HUB_MODEL_ENV, "").strip() or HUB_DEFAULT_MODEL
        timeout = _parse_timeout(env.get(HUB_TIMEOUT_ENV), default=HUB_DEFAULT_TIMEOUT, env_name=HUB_TIMEOUT_ENV)
        return HttpEmbeddingProducer(
            hub_url,
            api_key,
            model,
            transport=transport or _direct_env_transport,
            timeout=timeout,
            allow_http=True,
        )
    url, key = env.get(URL_ENV, "").strip(), env.get(KEY_ENV, "")
    if url and key:
        return HttpEmbeddingProducer(url, key, env.get(MODEL_ENV, "").strip() or DEFAULT_MODEL, transport=transport)
    if env.get(MODE_ENV, "").strip() == "hashing":
        return HashingEmbeddingProducer()
    return None


__all__ = [
    "EmbeddingError",
    "EmbeddingProducer",
    "HUB_DEFAULT_MODEL",
    "HUB_DEFAULT_TIMEOUT",
    "HUB_KEY_ENV",
    "HUB_KEY_FILE_ENV",
    "HUB_MODEL_ENV",
    "HUB_TIMEOUT_ENV",
    "HUB_URL_ENV",
    "HashingEmbeddingProducer",
    "HttpEmbeddingProducer",
    "_direct_env_transport",
    "normalize_embeddings_url",
    "producer_from_env",
    "read_api_key_file",
]
