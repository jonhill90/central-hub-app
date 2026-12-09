"""Hybrid retrieval over chunked documents, with a citation trail (spec 0033). Standard library only, except
`PgRagStore`, which is in `pg_checkpoint.py` so that module stays the only one importing psycopg.

`ingest(chunked_doc)` stores a document from `rag_chunker.chunk_document` once per `content_sha256`, so ingesting the
same text again changes nothing and answers the rows already there. A chunk may carry an embedding, a JSON array of
finite numbers, given by the caller: nothing here calls a model.

`search(query, query_embedding=...)` ranks chunks by full-text score, normalised so the best candidate is 1, and,
when it can, by cosine similarity too: `0.6 * vector + 0.4 * text`, with `vector_search_ok=True`. When it cannot, it
ranks by text alone and says why, with `vector_search_ok=False` and one `fallback_reason`:

- `no_query_embedding`: the caller gave no query embedding;
- `no_chunk_embeddings`: no candidate chunk has an embedding;
- `dimension_mismatch`: no candidate's embedding has the query's dimension;
- `vector_probe_error`: a stored embedding is not a vector, or the scorer raised or answered a number that is not
  finite.

So a search whose vector half never ran is never passed off as one that ran and found nothing. With
`record_citation=True` (the default) every search appends one row to the retrieval log, `loop.rag_retrievals` or its
SQLite twin: the query, the chunk ids it returned in rank order, `vector_search_ok` and `fallback_reason`. The log is
append-only, and a search whose row cannot be written raises rather than answering without its citation.

The vector half scores every stored embedding in Python: a seam that a `pgvector` index can replace when the corpus
outgrows it, without changing what `search` answers.

Spec 0057: a store may be given an embedding producer (`embeddings.py`; serve takes it from the environment). Then an
ingest given no embeddings computes one per chunk and stores it (`embedded`, `embedding_model`), and a search given no
query embedding computes the query's, so the hybrid ranking runs. A producer that fails, or none at all, never fails
either: the chunks are stored without vectors and the search ranks by text, `embedding_error` saying why.
"""

from __future__ import annotations

import datetime
import json
import math
import re
import sqlite3
import threading
from dataclasses import dataclass, replace
from typing import Any, Callable, Sequence

from .checkpoint import RUN_ID, SHA256, canonical_json
from .rag_chunker import ChunkedDocument, ChunkError, check_source_ref

VECTOR_WEIGHT = 0.6
FTS_WEIGHT = 0.4
FALLBACK_REASONS = ("no_query_embedding", "no_chunk_embeddings", "dimension_mismatch", "vector_probe_error")
MAX_QUERY = 4000
MAX_LIMIT = 100
MAX_TITLE = 512
MAX_DIMENSIONS = 8192
MAX_TERMS = 64
# The most chunks the text half hands to ranking; the vector half adds every chunk that has an embedding.
FTS_CANDIDATES = 200
FTS_CANDIDATES_MAX = 400
_TERM = re.compile(r"\w+(?:-\w+)*")
_PG_OPERAND = re.compile(r"[a-z0-9]+")
_ID_TERM = re.compile(r"[a-z]{1,6}-\d{2,}")
_BM25_K1, _BM25_B = 1.2, 0.75
MIN_IDF_COVERAGE = 0.5
_STOPWORDS = frozenset({
    "a", "about", "an", "and", "are", "as", "at", "be", "been", "being", "by", "can", "could",
    "did", "do", "does", "for", "from", "had", "has", "have", "how", "i", "if", "in", "into",
    "is", "it", "its", "may", "might", "must", "no", "not", "of", "on", "or", "our", "should",
    "so", "than", "that", "the", "their", "them", "then", "there", "these", "they", "this",
    "to", "us", "was", "we", "were", "what", "when", "where", "which", "who", "whom", "why",
    "will", "with", "would", "you", "your",
})
_CANONICAL_PREFIXES = (
    "docs/decisions/", "docs/runbooks/", "docs/standards/",
    "01h-handbook/", "02-projects/", "03-areas/", "01a-atomic/",
)
_RESEARCH_PREFIXES = ("01r-research/",)
_LINK_PREFIXES = ("04r-repos/",)


class RagError(Exception):
    """A document, query or store error; nothing was stored or answered."""


@dataclass(frozen=True)
class IngestResult:
    doc_id: int
    content_sha256: str
    created: bool
    chunk_ids: tuple[int, ...]
    embedded: int = 0  # spec 0057: chunks given a vector by the store's producer
    embedding_model: str | None = None
    embedding_error: str | None = None


@dataclass(frozen=True)
class SearchHit:
    chunk_id: int
    doc_id: int
    chunk_index: int
    source_ref: str
    content_sha256: str
    content: str
    score: float
    fts_score: float
    vector_score: float | None


@dataclass(frozen=True)
class SearchResult:
    query: str
    hits: tuple[SearchHit, ...]
    vector_search_ok: bool
    fallback_reason: str | None
    vectors_scored: int
    retrieval_id: int | None
    query_embedded: bool = False  # spec 0057: the store's producer gave the query its vector
    embedding_error: str | None = None

    @property
    def chunk_ids(self) -> tuple[int, ...]:
        return tuple(h.chunk_id for h in self.hits)


@dataclass(frozen=True)
class Candidate:
    """A chunk the store hands to ranking, with its raw full-text score (0 when the text does not match)."""

    chunk_id: int
    doc_id: int
    chunk_index: int
    source_ref: str
    content_sha256: str
    content: str
    embedding_json: str | None
    fts: float
    corpus_size: int | None = None


VectorScorer = Callable[[Sequence[float], Sequence[float]], float]


def cosine(a: Sequence[float], b: Sequence[float]) -> float:
    """The cosine of the angle between two vectors of one dimension, each with a norm above 0. Each is first divided by
    its largest magnitude, which leaves the angle as it is, so no finite vector overflows or underflows to 0."""
    if len(a) != len(b):
        raise ValueError("the vectors differ in dimension")
    a, b = _unit_max(a), _unit_max(b)
    dot = math.fsum(x * y for x, y in zip(a, b))
    return dot / (math.sqrt(math.fsum(x * x for x in a)) * math.sqrt(math.fsum(y * y for y in b)))


def _unit_max(vector: Sequence[float]) -> list[float]:
    top = max(abs(x) for x in vector)
    return [x / top for x in vector]


def query_terms(text: str) -> list[str]:
    """The query's distinct tokens, lower-cased and preserving hyphenated IDs, in order, at most 64."""
    seen: dict[str, None] = {}
    for word in _TERM.findall(text.lower()):
        seen.setdefault(word, None)
        if len(seen) == MAX_TERMS:
            break
    return list(seen)


def _stem(token: str) -> str:
    """Light English inflection normalizer for lexical coverage checks; leaves hyphenated/ID/underscore tokens intact."""
    if "-" in token or "_" in token or len(token) <= 3 or not token.isalpha():
        return token
    if token.endswith(("ies", "ied")) and len(token) > 4:
        return token[:-3] + "y"
    for suffix in ("ing", "ed"):
        if token.endswith(suffix) and len(token) - len(suffix) >= 3:
            root = token[: -len(suffix)]
            if len(root) >= 3 and root[-1] == root[-2] and root[-1] not in "lsz":
                root = root[:-1]
            return root[:-1] if len(root) > 3 and root.endswith("e") else root
    if token.endswith("es") and len(token) > 4 and token[:-2].endswith(("s", "x", "z", "ch", "sh")):
        return token[:-2]
    if token.endswith("s") and not token.endswith("ss") and len(token) > 3:
        root = token[:-1]
        return root[:-1] if len(root) > 3 and root.endswith("e") else root
    if token.endswith("e") and len(token) > 3:
        return token[:-1]
    return token


def _content_stems(terms: Sequence[str]) -> list[str]:
    seen: dict[str, None] = {}
    for t in terms:
        low = t.lower()
        if low in _STOPWORDS:
            continue
        seen.setdefault(_stem(low), None)
    if not seen:
        for t in terms:
            seen.setdefault(_stem(t.lower()), None)
    return list(seen)


def pg_tsquery_terms(terms: Sequence[str]) -> list[str]:
    """Safe ASCII-alphanumeric operands for PostgreSQL `to_tsquery('english', ...)`."""
    seen: dict[str, None] = {}
    for t in terms:
        low = t.lower()
        if low in _STOPWORDS:
            continue
        for part in _PG_OPERAND.findall(low):
            if part not in _STOPWORDS:
                seen.setdefault(part, None)
    if not seen:
        for t in terms:
            for part in _PG_OPERAND.findall(t.lower()):
                seen.setdefault(part, None)
    return list(seen)


def _doc_tokens(text: str) -> tuple[int, dict[str, int]]:
    """Return (raw_token_count, term_counts) preserving hyphenated IDs plus their hyphen-split sub-tokens."""
    raw = _TERM.findall(text.lower())
    counts: dict[str, int] = {}
    for tok in raw:
        key = _stem(tok)
        counts[key] = counts.get(key, 0) + 1
        if "-" in tok:
            for sub in tok.split("-"):
                if sub:
                    skey = _stem(sub)
                    counts[skey] = counts.get(skey, 0) + 1
    return len(raw), counts


def source_prior(source_ref: str) -> float:
    """Canonical authority multiplier by source_ref path (decisions/runbooks/standards/handbook/projects/areas > research > repos)."""
    ref = (source_ref or "").lower().replace("\\", "/")
    if any(ref.startswith(p) or f"/{p}" in ref or f":{p}" in ref for p in _CANONICAL_PREFIXES):
        return 1.25
    if any(ref.startswith(p) or f"/{p}" in ref or f":{p}" in ref for p in _RESEARCH_PREFIXES):
        return 0.75
    if any(ref.startswith(p) or f"/{p}" in ref or f":{p}" in ref for p in _LINK_PREFIXES):
        return 0.5
    return 1.0


def _passes_oov_gate(content_stems: Sequence[str], df: dict[str, int], n_docs: int) -> bool:
    """IDF-weighted out-of-vocabulary abstention gate: abstain when explicit IDs or too much query IDF is OOV."""
    if not content_stems or n_docs <= 0:
        return False
    if any(_ID_TERM.fullmatch(t) and df.get(t, 0) == 0 for t in content_stems):
        return False
    total_idf = 0.0
    covered_idf = 0.0
    for t in content_stems:
        d = df.get(t, 0)
        w = math.log(1.0 + (n_docs - d + 0.5) / (d + 0.5))
        total_idf += w
        if d > 0:
            covered_idf += w
    return total_idf > 0.0 and (covered_idf / total_idf) >= MIN_IDF_COVERAGE


def check_embedding(vector: object, what: str = "an embedding") -> tuple[float, ...]:
    """A list or tuple of 1 to 8192 finite numbers with a norm above 0; RagError otherwise."""
    if not isinstance(vector, (list, tuple)) or not 1 <= len(vector) <= MAX_DIMENSIONS:
        raise RagError(f"{what} is a list of 1 to {MAX_DIMENSIONS} numbers")
    out = []
    for x in vector:
        if isinstance(x, bool) or not isinstance(x, (int, float)):
            raise RagError(f"{what} holds only finite numbers")
        try:
            value = float(x)
        except OverflowError:  # an integer too large for a float
            raise RagError(f"{what} holds only finite numbers") from None
        if not math.isfinite(value):
            raise RagError(f"{what} holds only finite numbers")
        out.append(value)
    if not any(out):
        raise RagError(f"{what} has a norm of 0, so it has no direction")
    return tuple(out)


def blend(vector_score: float, fts_score: float) -> float:
    return VECTOR_WEIGHT * vector_score + FTS_WEIGHT * fts_score


def rank(
    candidates: Sequence[Candidate],
    query_embedding: tuple[float, ...] | None,
    limit: int,
    scorer: VectorScorer = cosine,
    *,
    terms: Sequence[str] | None = None,
) -> tuple[list[SearchHit], str | None, int]:
    """The hits, best first (ties by chunk id), the fallback reason (None when the vector half ran) and how many
    candidates the vector half scored. A negative cosine counts as 0, so a vector never lowers a text match.

    When `terms` is provided, applies the IDF-weighted OOV abstention gate and canonical `source_ref` authority prior
    before normalising raw FTS scores to 1.0 so unanswerable/adversarial text queries return no hits.
    """
    raw_fts: dict[int, float]
    if terms is not None:
        q_stems = _content_stems(terms)
        tok_counts = {c.chunk_id: _doc_tokens(c.content)[1] for c in candidates}
        n_docs = max((c.corpus_size or 0 for c in candidates), default=0)
        n_docs = max(n_docs, len(candidates))
        df = {t: sum(1 for counts in tok_counts.values() if counts.get(t, 0) > 0) for t in q_stems}
        if not _passes_oov_gate(q_stems, df, n_docs):
            raw_fts = {c.chunk_id: 0.0 for c in candidates}
        else:
            raw_fts = {
                c.chunk_id: (
                    c.fts * source_prior(c.source_ref)
                    if c.fts > 0 and any(tok_counts[c.chunk_id].get(t, 0) > 0 for t in q_stems)
                    else 0.0
                )
                for c in candidates
            }
    else:
        raw_fts = {c.chunk_id: c.fts * source_prior(c.source_ref) for c in candidates}
    top = max(raw_fts.values(), default=0.0)
    fts = {c.chunk_id: (raw_fts[c.chunk_id] / top if top > 0 else 0.0) for c in candidates}
    vectors: dict[int, float] = {}
    reason = None
    if query_embedding is None:
        reason = "no_query_embedding"
    else:
        try:
            stored = [(c, _stored_vector(c.embedding_json)) for c in candidates if c.embedding_json is not None]
            same = [(c, v) for c, v in stored if len(v) == len(query_embedding)]
            if not stored:
                reason = "no_chunk_embeddings"
            elif not same:
                reason = "dimension_mismatch"
            for c, v in same:
                score = float(scorer(query_embedding, v))
                if not math.isfinite(score):
                    raise ValueError("the scorer answered a number that is not finite")
                vectors[c.chunk_id] = max(0.0, min(1.0, score))
        except Exception:  # noqa: BLE001 - any failure of the vector half degrades to text, and says so
            reason, vectors = "vector_probe_error", {}
    hits = []
    for c in candidates:
        if reason is None:
            score = blend(vectors.get(c.chunk_id, 0.0), fts[c.chunk_id])
            vector_score = vectors.get(c.chunk_id)
        else:
            score, vector_score = fts[c.chunk_id], None
        if score > 0:
            hits.append(
                SearchHit(
                    c.chunk_id, c.doc_id, c.chunk_index, c.source_ref, c.content_sha256, c.content, score,
                    fts[c.chunk_id], vector_score,
                )
            )
    hits.sort(key=lambda h: (-h.score, h.chunk_id))
    return hits[:limit], reason, len(vectors)


class RagStore:
    """What every store shares: the checks, the ranking and the citation. A store supplies `_write`, `_candidates`,
    `_record` and `retrievals`."""

    def __init__(self, *, vector_scorer: VectorScorer = cosine, embedder: Any = None) -> None:
        self._scorer = vector_scorer
        self._embedder = embedder  # spec 0057: an embeddings.EmbeddingProducer, or None

    def __enter__(self) -> RagStore:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:  # pragma: no cover - each store closes its own connection
        raise NotImplementedError

    def ingest(
        self, doc: ChunkedDocument, *, title: str | None = None, embeddings: Sequence[object | None] | None = None
    ) -> IngestResult:
        """Store a chunked document once; a document already stored under its `content_sha256` is answered with
        `created=False` and its rows untouched. `embeddings`, when given, has one entry per chunk, each a vector or
        None, every vector of one dimension."""
        if not isinstance(doc, ChunkedDocument):
            raise RagError("ingest takes a ChunkedDocument from rag_chunker.chunk_document")
        try:
            check_source_ref(doc.source_ref)
        except ChunkError as exc:
            raise RagError(str(exc)) from None
        if not isinstance(doc.content_sha256, str) or not SHA256.match(doc.content_sha256):
            raise RagError("content_sha256 is 64 lower-case hex digits")
        if title is not None and (not isinstance(title, str) or not 1 <= len(title) <= MAX_TITLE or "\x00" in title):
            raise RagError(f"a title is 1 to {MAX_TITLE} characters with no NUL")
        produced, model, error = 0, None, None
        if embeddings is None and self._embedder is not None and doc.chunks:
            embeddings, error = self._embed([c.content for c in doc.chunks])
            if embeddings is not None:
                produced, model = sum(1 for e in embeddings if e is not None), self._embedder.name
        if embeddings is None:
            embeddings = [None] * len(doc.chunks)
        if isinstance(embeddings, (str, bytes)) or len(embeddings) != len(doc.chunks):
            raise RagError("embeddings has one entry, a vector or None, per chunk")
        vectors = [
            None if e is None else check_embedding(e, f"chunk {i}'s embedding") for i, e in enumerate(embeddings)
        ]
        if len({len(v) for v in vectors if v is not None}) > 1:
            raise RagError("a document's embeddings share one dimension")
        rows = []
        for position, (chunk, vector) in enumerate(zip(doc.chunks, vectors)):
            if chunk.chunk_index != position or not SHA256.match(chunk.chunk_sha256) or "\x00" in chunk.content:
                raise RagError("the document's chunks are not chunk_document's")
            rows.append(
                (chunk.chunk_index, chunk.content, chunk.token_count, chunk.chunk_sha256,
                 None if vector is None else json.dumps(list(vector), separators=(",", ":")))
            )
        done = self._write(doc.source_ref, doc.content_sha256, title, rows)
        if not done.created:
            produced = 0  # the document was there already: its rows are as they were
        return replace(done, embedded=produced, embedding_model=model if produced else None, embedding_error=error)

    def _embed(self, texts: list[str]) -> tuple[list | None, str | None]:
        """The producer's vectors for `texts`, or (None, why): a failing producer never fails the caller."""
        try:
            vectors = self._embedder.embed(texts)
            if len(vectors) != len(texts):
                raise ValueError("one vector per text")
            return [None if v is None else check_embedding(v) for v in vectors], None
        except Exception as exc:  # noqa: BLE001 - degrade to text, and say why (never a key or a text)
            if exc.__class__.__name__ == "EmbeddingError":
                return None, str(exc)[:200]
            return None, f"the embedding producer failed ({exc.__class__.__name__})"

    def search(
        self,
        query: str,
        *,
        query_embedding: Sequence[float] | None = None,
        limit: int = 10,
        run_id: str | None = None,
        record_citation: bool = True,
    ) -> SearchResult:
        if not isinstance(query, str) or not query.strip() or len(query) > MAX_QUERY or "\x00" in query:
            raise RagError(f"a query is 1 to {MAX_QUERY} characters, not only whitespace, with no NUL")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= MAX_LIMIT:
            raise RagError(f"limit is an integer from 1 to {MAX_LIMIT}")
        if run_id is not None and (not isinstance(run_id, str) or not RUN_ID.match(run_id)):
            raise RagError("run_id is None or a run id")
        vector = None if query_embedding is None else check_embedding(query_embedding, "the query embedding")
        embedded, error = False, None
        if vector is None and self._embedder is not None:
            produced, error = self._embed([query])
            vector = produced[0] if produced else None
            embedded = vector is not None
        terms = query_terms(query)
        candidates = self._candidates(terms, vector is not None, limit=limit)
        hits, reason, scored = rank(candidates, vector, limit, self._scorer, terms=terms)
        retrieval_id = None
        if record_citation:
            retrieval_id = self._record(run_id, query, canonical_json([h.chunk_id for h in hits]), reason)
        return SearchResult(query, tuple(hits), reason is None, reason, scored, retrieval_id, embedded, error)

    # --- what a store supplies -----------------------------------------------------------------------------------------

    def _write(self, source_ref: str, content_sha256: str, title: str | None, rows: list[tuple]) -> IngestResult:
        raise NotImplementedError

    def _candidates(self, terms: list[str], want_vectors: bool, limit: int = 10) -> list[Candidate]:
        raise NotImplementedError

    def _record(self, run_id: str | None, query: str, chunk_ids_json: str, reason: str | None) -> int:
        raise NotImplementedError

    def retrievals(self, run_id: str | None = None) -> list[dict]:
        raise NotImplementedError


SQLITE_RAG_SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS rag_documents (
  doc_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  source_ref     TEXT NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 2048),
  content_sha256 TEXT NOT NULL UNIQUE CHECK (length(content_sha256) = 64),
  title          TEXT,
  recorded_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rag_chunks (
  chunk_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id         INTEGER NOT NULL REFERENCES rag_documents (doc_id),
  chunk_index    INTEGER NOT NULL CHECK (chunk_index >= 0),
  content        TEXT NOT NULL,
  token_count    INTEGER NOT NULL CHECK (token_count >= 0),
  chunk_sha256   TEXT NOT NULL CHECK (length(chunk_sha256) = 64),
  embedding_json TEXT,
  UNIQUE (doc_id, chunk_index)
);
CREATE TABLE IF NOT EXISTS rag_retrievals (
  retrieval_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id           TEXT,
  query_text       TEXT NOT NULL CHECK (length(query_text) BETWEEN 1 AND 4000),
  chunk_ids_json   TEXT NOT NULL DEFAULT '[]',
  vector_search_ok INTEGER NOT NULL CHECK (vector_search_ok IN (0, 1)),
  fallback_reason  TEXT,
  recorded_at      TEXT NOT NULL,
  CHECK ((vector_search_ok = 1 AND fallback_reason IS NULL)
         OR (vector_search_ok = 0 AND fallback_reason IS NOT NULL
             AND fallback_reason IN ('no_query_embedding', 'no_chunk_embeddings', 'dimension_mismatch',
                                     'vector_probe_error')))
);
CREATE TRIGGER IF NOT EXISTS rag_retrievals_no_update BEFORE UPDATE ON rag_retrievals
BEGIN SELECT RAISE(ABORT, 'rag_retrievals is append-only'); END;
CREATE TRIGGER IF NOT EXISTS rag_retrievals_no_delete BEFORE DELETE ON rag_retrievals
BEGIN SELECT RAISE(ABORT, 'rag_retrievals is append-only'); END;
"""


class SqliteRagStore(RagStore):
    """The store in a SQLite file (or memory), tables `rag_documents`, `rag_chunks` and `rag_retrievals` with the
    columns of PostgreSQL's. Its text half is BM25 over exact lower-cased words (no stemming), computed in Python;
    PostgreSQL's is `ts_rank` over the `english` configuration, so the two rank alike but score differently."""

    def __init__(self, path: str = ":memory:", *, vector_scorer: VectorScorer = cosine, embedder: Any = None) -> None:
        super().__init__(vector_scorer=vector_scorer, embedder=embedder)
        self._lock = threading.Lock()
        self._db = sqlite3.connect(str(path), isolation_level=None, check_same_thread=False)
        self._db.executescript(SQLITE_RAG_SCHEMA)

    def close(self) -> None:
        self._db.close()

    def _write(self, source_ref: str, content_sha256: str, title: str | None, rows: list[tuple]) -> IngestResult:
        try:
            with self._lock:
                self._db.execute("BEGIN IMMEDIATE")
                try:
                    found = self._db.execute(
                        "SELECT doc_id FROM rag_documents WHERE content_sha256 = ?", (content_sha256,)
                    ).fetchone()
                    if found is None:
                        doc_id = self._db.execute(
                            "INSERT INTO rag_documents (source_ref, content_sha256, title, recorded_at)"
                            " VALUES (?, ?, ?, ?)",
                            (source_ref, content_sha256, title, _now()),
                        ).lastrowid
                        self._db.executemany(
                            "INSERT INTO rag_chunks (doc_id, chunk_index, content, token_count, chunk_sha256,"
                            " embedding_json) VALUES (?, ?, ?, ?, ?, ?)",
                            [(doc_id, *row) for row in rows],
                        )
                    else:
                        doc_id = found[0]
                    ids = self._db.execute(
                        "SELECT chunk_id FROM rag_chunks WHERE doc_id = ? ORDER BY chunk_index", (doc_id,)
                    ).fetchall()
                    self._db.execute("COMMIT")
                except BaseException:
                    self._db.execute("ROLLBACK")
                    raise
        except sqlite3.Error as exc:
            raise RagError(f"the store refused the document ({exc.__class__.__name__})") from None
        return IngestResult(int(doc_id), content_sha256, found is None, tuple(int(r[0]) for r in ids))

    def _candidates(self, terms: list[str], want_vectors: bool, limit: int = 10) -> list[Candidate]:
        try:
            with self._lock:
                rows = self._db.execute(
                    "SELECT c.chunk_id, c.doc_id, c.chunk_index, d.source_ref, d.content_sha256, c.content,"
                    " c.embedding_json FROM rag_chunks c JOIN rag_documents d ON d.doc_id = c.doc_id"
                    " ORDER BY c.chunk_id"
                ).fetchall()
        except sqlite3.Error as exc:
            raise RagError(f"the store cannot be read ({exc.__class__.__name__})") from None
        scores = _bm25(terms, [r[5] for r in rows])
        text = sorted((i for i, s in enumerate(scores) if s > 0), key=lambda i: (-scores[i], rows[i][0]))
        pool_cap = min(max(limit * 8, FTS_CANDIDATES), FTS_CANDIDATES_MAX)
        keep = set(text[:pool_cap])
        if want_vectors:
            keep |= {i for i, r in enumerate(rows) if r[6] is not None}
        corpus_size = len(rows)
        return [Candidate(*rows[i], fts=scores[i], corpus_size=corpus_size) for i in sorted(keep)]

    def _record(self, run_id: str | None, query: str, chunk_ids_json: str, reason: str | None) -> int:
        try:
            with self._lock:
                return int(
                    self._db.execute(
                        "INSERT INTO rag_retrievals (run_id, query_text, chunk_ids_json, vector_search_ok,"
                        " fallback_reason, recorded_at) VALUES (?, ?, ?, ?, ?, ?)",
                        (run_id, query, chunk_ids_json, int(reason is None), reason, _now()),
                    ).lastrowid
                )
        except sqlite3.Error as exc:
            raise RagError(f"the retrieval log refused the citation ({exc.__class__.__name__})") from None

    def retrievals(self, run_id: str | None = None) -> list[dict]:
        try:
            with self._lock:
                rows = self._db.execute(
                    "SELECT retrieval_id, run_id, query_text, chunk_ids_json, vector_search_ok, fallback_reason"
                    " FROM rag_retrievals WHERE ? IS NULL OR run_id = ? ORDER BY retrieval_id",
                    (run_id, run_id),
                ).fetchall()
        except sqlite3.Error as exc:
            raise RagError(f"the retrieval log cannot be read ({exc.__class__.__name__})") from None
        return [_retrieval(*r) for r in rows]


def _retrieval(retrieval_id: Any, run_id: Any, query: Any, ids: Any, ok: Any, reason: Any) -> dict:
    return {
        "retrieval_id": int(retrieval_id),
        "run_id": run_id,
        "query_text": query,
        "chunk_ids": json.loads(ids),
        "vector_search_ok": bool(ok),
        "fallback_reason": reason,
    }


def _stored_vector(text: str) -> tuple[float, ...]:
    """A stored embedding; ValueError (a vector_probe_error) when it is not a vector."""
    try:
        return check_embedding(json.loads(text), "a stored embedding")
    except (RagError, TypeError) as exc:
        raise ValueError(str(exc)) from None


def _bm25(terms: list[str], contents: list[str]) -> list[float]:
    q_stems = _content_stems(terms)
    if not q_stems or not contents:
        return [0.0] * len(contents)
    docs = [_doc_tokens(c) for c in contents]
    n_docs = len(docs)
    average = sum(length for length, _ in docs) / n_docs or 1.0
    df = {t: sum(1 for _, counts in docs if counts.get(t, 0) > 0) for t in q_stems}
    idf = {t: math.log(1 + (n_docs - df[t] + 0.5) / (df[t] + 0.5)) for t in q_stems}
    return [
        math.fsum(
            idf[t] * counts[t] * (_BM25_K1 + 1) / (counts[t] + _BM25_K1 * (1 - _BM25_B + _BM25_B * length / average))
            for t in q_stems
            if counts.get(t, 0) > 0
        )
        for length, counts in docs
    ]


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="microseconds")
