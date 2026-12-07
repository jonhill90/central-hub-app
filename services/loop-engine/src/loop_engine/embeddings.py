"""Embedding producers for retrieval (spec 0057). Standard library only.

The RAG store (spec 0033) ranks by full text and, when chunks and the query carry embeddings, by cosine similarity
too. Until spec 0057 nothing computed one. A producer turns texts into vectors:

- `HttpEmbeddingProducer`: an OpenAI-compatible `POST <base>/embeddings` (`{"model", "input": [...]}`, answered
  `{"data": [{"index", "embedding"}]}`), sent through workbench_chat's transport (a public host through safe_fetch:
  pinned, public addresses only, no redirect; loopback or a cluster Service straight), the key in the Authorization
  header only, never logged or stored. The transport is a parameter, so the tests use a stub and reach no network.
- `HashingEmbeddingProducer`: deterministic and offline: each lower-cased word and word pair hashed (sha256) into
  one of `dimensions` signed buckets, the vector scaled to unit length. Not a semantic model, but texts that share
  words are near each other, so retrieval ranks by similarity with no service and no key.

`producer_from_env` picks one: `LOOP_ENGINE_EMBEDDINGS_URL` and `LOOP_ENGINE_EMBEDDINGS_KEY` (and
`LOOP_ENGINE_EMBEDDINGS_MODEL`) name the HTTP one; `LOOP_ENGINE_EMBEDDINGS=hashing` the offline one; otherwise None,
and the store ingests and searches by text alone, as before. A producer that fails never fails an ingest or a search:
the store keeps the chunks without vectors, or searches by text, and says why (`embedding_error`).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
from typing import Any, Callable, Mapping, Protocol, Sequence

URL_ENV = "LOOP_ENGINE_EMBEDDINGS_URL"
KEY_ENV = "LOOP_ENGINE_EMBEDDINGS_KEY"
MODEL_ENV = "LOOP_ENGINE_EMBEDDINGS_MODEL"
MODE_ENV = "LOOP_ENGINE_EMBEDDINGS"
DEFAULT_MODEL = "text-embedding-3-small"
BATCH_MAX = 64
TEXT_MAX = 8000
TIMEOUT = 30.0
_WORD = re.compile(r"\w+")
_MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$")


class EmbeddingError(Exception):
    """The producer gave no usable vectors: a fixed reason that names no key and no text."""


class EmbeddingProducer(Protocol):
    name: str

    def embed(self, texts: Sequence[str]) -> list[tuple[float, ...] | None]: ...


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

    def __init__(self, base_url: str, api_key: str, model: str = DEFAULT_MODEL, *,
                 transport: Callable[[Any], Any] | None = None, timeout: float = TIMEOUT) -> None:
        from urllib.parse import urlsplit

        split = urlsplit(base_url or "")
        if split.scheme not in ("http", "https") or not split.hostname or split.query or split.fragment:
            raise ValueError(f"{URL_ENV} is an http(s) base URL such as https://host/v1, with no query")
        if not isinstance(api_key, str) or not 8 <= len(api_key) <= 4096 or any(c in api_key for c in "\r\n\0 "):
            raise ValueError(f"{KEY_ENV} is a key of 8 to 4,096 characters on one line")
        if not isinstance(model, str) or not _MODEL.match(model):
            raise ValueError(f"{MODEL_ENV} is a model name")
        from .workbench_chat import default_transport, is_local_host

        self._url = base_url.rstrip("/") + "/embeddings"
        self._local = split.scheme in ("http", "https") and is_local_host(split.hostname)
        if split.scheme == "http" and not self._local:
            raise ValueError(f"{URL_ENV} is https unless it is loopback or a cluster Service")
        self._key = api_key
        self._model = model
        self._transport = transport or default_transport
        self._timeout = timeout
        self.name = f"openai-compatible:{model}"

    def __repr__(self) -> str:  # never the key
        return f"HttpEmbeddingProducer(model={self._model!r})"

    def embed(self, texts: Sequence[str]) -> list[tuple[float, ...] | None]:
        from .rag_store import RagError, check_embedding
        from .workbench_chat import ProviderCall

        out: list[tuple[float, ...] | None] = []
        for start in range(0, len(texts), BATCH_MAX):
            batch = [str(t)[:TEXT_MAX] for t in texts[start:start + BATCH_MAX]]
            call = ProviderCall(self._url, json.dumps({"model": self._model, "input": batch}).encode("utf-8"),
                                {"Authorization": f"Bearer {self._key}", "Content-Type": "application/json"},
                                local=self._local, timeout=self._timeout)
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


def producer_from_env(env: Mapping[str, str] | None = None, *,
                      transport: Callable[[Any], Any] | None = None) -> EmbeddingProducer | None:
    """The producer the environment names (the module says which), or None: retrieval by text alone."""
    env = os.environ if env is None else env
    url, key = env.get(URL_ENV, "").strip(), env.get(KEY_ENV, "")
    if url and key:
        return HttpEmbeddingProducer(url, key, env.get(MODEL_ENV, "").strip() or DEFAULT_MODEL, transport=transport)
    if env.get(MODE_ENV, "").strip() == "hashing":
        return HashingEmbeddingProducer()
    return None


__all__ = ["EmbeddingError", "EmbeddingProducer", "HashingEmbeddingProducer", "HttpEmbeddingProducer",
           "producer_from_env"]
