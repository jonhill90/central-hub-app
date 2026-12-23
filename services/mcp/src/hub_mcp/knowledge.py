"""The knowledge graph's tools (spec 0041): ontology_read, facts_neighbors, facts_path, facts_blast_radius,
facts_contradictions and rag_search read; facts_assert, admin only, writes through loop-engine.

The facts are one graph from two sources, each read with fixed statements and bound values on a read-only connection:

- `notebook`: the fact graph's `facts` (HUB_MCP_GRAPH_DB, or `public.facts` in HUB_MCP_GRAPH_DSN), through graph.py's
  reader: the facts not superseded and still valid, which facts-db refreshes from the notebook;
- `runtime`: loop-engine's append-only `runtime_facts` (schema `loop` in HUB_MCP_GRAPH_DSN, or HUB_MCP_LOOP_DB), through
  loops.py's reader, each row's supersession derived from the row that names it.

Each answer says, per source, whether it was read (`sources`), and a source that is off or unreadable is left out with
its reason code, never its text; with neither, the answer is `available: false`. At most FACTS_MAX facts are read from
each, and an answer says when that cut anything.

The traversal (neighbors, a shortest path, the blast radius along the dependency predicates) and the contradictions are
loop-engine's graph_analyze.py restated here, and the ontology is `ontology.json`, a byte-for-byte copy of loop-engine's
`schemas/ontology.json` that CI compares: this service never imports or reads loop-engine (AGENTS.md rule 9).

rag_search goes to loop-engine's `POST /workbench/rag/search` when loop control is on (HUB_MCP_LOOP_API_URL), so the
search is written to its retrieval log (`mode: audited`); otherwise it ranks `rag_chunks` by full text itself, read-only
through the same reader as the facts, and says that no retrieval was recorded (`mode: read_only`). facts_assert is one
call to loop-engine's `POST /workbench/facts` through loop_control.py (admin only, off until HUB_MCP_LOOP_API_URL is set);
loop-engine checks the fact against the ontology and appends it. hub-mcp writes no database.
"""

from __future__ import annotations

import datetime
import json
import math
import re
from collections import deque
from pathlib import Path

from hub_mcp import auth, graph, loop_control, loops

ONTOLOGY_FILE = Path(__file__).with_name("ontology.json")
ONTOLOGY = json.loads(ONTOLOGY_FILE.read_text(encoding="utf-8"))
KINDS = frozenset(k["kind"] for k in ONTOLOGY["entity_kinds"])
SINGLE_VALUED = frozenset(p["predicate"] for p in ONTOLOGY["predicates"] if p["single_valued"])
DEPENDENCY = tuple(ONTOLOGY["dependency_predicates"])
GRADES = tuple(g["grade"] for g in ONTOLOGY["trust_grades"])
EVIDENCE = tuple(e["kind"] for e in ONTOLOGY["evidence_kinds"])
PREDICATES = tuple(p["predicate"] for p in ONTOLOGY["predicates"])
ENTITY_KEY = re.compile(r"([a-z][a-z-]{0,15}):([A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127})")
FACT_ID = re.compile(r"rf-[0-9a-f]{8,64}")
RUN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
ACTOR = re.compile(r"[A-Za-z0-9._:@-]{1,128}")
SHA256 = re.compile(r"[0-9a-f]{64}")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_TERM = re.compile(r"\w+(?:-\w+)*")
_PG_OPERAND = re.compile(r"[a-z0-9]+")
_ID_TERM = re.compile(r"[a-z]{1,6}-\d{2,}")
_BM25_K1, _BM25_B = 1.2, 0.75
MIN_IDF_COVERAGE = 0.5
PG_CANDIDATES_MIN = 50
PG_CANDIDATES_MAX = 200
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

FACTS_MAX = 5000
EDGES_SHOWN = 200
ENTITY_MAX = 256
MAX_DEPTH = 2
MAX_HOPS = 8
CONTRADICTIONS_MAX = 200
QUERY_MAX = 1000
TOP_K_MAX = 20
CHUNKS_MAX = 5000
CONTENT_SHOWN = 2000
TERMS_MAX = 32
EVIDENCE_TEXT_MAX = 16_000
NO_SOURCE = "no_fact_source"
DEFAULT_ACTOR = "hub-mcp"
EDGE_FIELDS = ("fact_id", "subject", "predicate", "object", "trust_grade", "source")

# The notebook graph's facts in force now: graph.py's tables, its two stores' placeholders.
_NOTEBOOK = ("SELECT fact_id, subject_id, predicate, object_value, trust_grade, recorded_at FROM facts"
             " WHERE superseded_at IS NULL AND (valid_to IS NULL OR valid_to{c} > {t}) ORDER BY fact_id{c} LIMIT {i}")
NOTEBOOK_SQL = {"sqlite": _NOTEBOOK.format(c="", t="?", i="?"),
                "postgres": _NOTEBOOK.format(c=' COLLATE "C"', t="%s::text", i="%s::integer")}
# loop-engine's runtime facts, each with the row that superseded it, if any (loops.py's {p}, {t}, {i}, {c} forms).
_RUNTIME = {
    "facts": "SELECT f.fact_id, f.subject, f.predicate, f.object, f.trust_grade, f.recorded_at, f.valid_to, s.fact_id"
             " FROM {p}runtime_facts f LEFT JOIN {p}runtime_facts s ON s.supersedes_fact_id = f.fact_id"
             " ORDER BY f.recorded_at DESC, f.fact_id{c} LIMIT {i}",
}
RUNTIME_SQL = ({k: v.format(p="", t="?", i="?", c="") for k, v in _RUNTIME.items()},
               {k: v.format(p="loop.", t="%s::text", i="%s::integer", c=' COLLATE "C"') for k, v in _RUNTIME.items()})
_CHUNKS = {
    "all": "SELECT c.chunk_id, c.doc_id, c.chunk_index, d.source_ref, d.content_sha256, c.content FROM {p}rag_chunks c"
           " JOIN {p}rag_documents d ON d.doc_id = c.doc_id ORDER BY c.chunk_id LIMIT {i}",
    "fts": "SELECT c.chunk_id, c.doc_id, c.chunk_index, d.source_ref, d.content_sha256, c.content,"
           " ts_rank(to_tsvector('english', c.content), q.tsq)::float8,"
           " (SELECT count(*) FROM loop.rag_chunks)::integer FROM loop.rag_chunks c"
           " JOIN loop.rag_documents d ON d.doc_id = c.doc_id, (SELECT to_tsquery('english', %s::text) AS tsq) AS q"
           " WHERE to_tsvector('english', c.content) @@ q.tsq ORDER BY 7 DESC, c.chunk_id LIMIT %s::integer",
}
CHUNK_SQL = ({"all": _CHUNKS["all"].format(p="", i="?")},
             {"fts": _CHUNKS["fts"], "all": _CHUNKS["all"].format(p="loop.", i="%s::integer")})


# --- the ontology --------------------------------------------------------------------------------------------------------


def ontology_read() -> dict:
    """The versioned ontology, as loop-engine publishes it."""
    return {"available": True, "version": ONTOLOGY["version"], "ontology": ONTOLOGY}


def entity_kind(key: object) -> str | None:
    m = ENTITY_KEY.fullmatch(key) if isinstance(key, str) else None
    return m.group(1) if m and m.group(1) in KINDS else None


# --- reading the two sources ---------------------------------------------------------------------------------------------


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _notebook() -> tuple[list[dict], dict]:
    now = _now()

    def run(con, statements: dict) -> dict:
        store = "postgres" if "stats" in statements else "sqlite"
        rows = con.execute(NOTEBOOK_SQL[store], (now, FACTS_MAX + 1)).fetchall()
        return {"available": True, "rows": rows}

    try:
        answer = graph._read(run)
    except ValueError as exc:
        reason = getattr(exc, "sqlstate", None)
        return [], {"available": False, "reason": "notebook_graph_unreadable" if reason else "notebook_graph_error"}
    if not answer.get("available"):
        return [], {"available": False, "reason": "not_configured"}
    rows = answer["rows"]
    facts = [{"fact_id": r[0], "subject": r[1], "predicate": r[2], "object": r[3], "trust_grade": r[4],
              "recorded_at": r[5], "source": "notebook", "active": True} for r in rows[:FACTS_MAX]]
    return facts, {"available": True, "facts": len(facts), "truncated": len(rows) > FACTS_MAX}


def _runtime() -> tuple[list[dict], dict]:
    now = datetime.datetime.now(datetime.timezone.utc)

    def run(con, sql: dict) -> dict:
        return {"rows": con.execute(sql["facts"], (FACTS_MAX + 1,)).fetchall()}

    answer = loops._read(run, ("runtime_facts",), RUNTIME_SQL)
    if not answer.get("available"):
        return [], {"available": False, "reason": answer["reason"]}
    facts = []
    for r in answer["rows"][:FACTS_MAX]:
        ends = loops._time(r[6])
        active = r[7] is None and (ends is None or datetime.datetime.fromisoformat(ends) > now)
        facts.append({"fact_id": r[0], "subject": r[1], "predicate": r[2], "object": r[3], "trust_grade": r[4],
                      "recorded_at": loops._time(r[5]), "source": "runtime", "active": active})
    return facts, {"available": True, "store": answer["store"], "facts": len(facts),
                   "truncated": len(answer["rows"]) > FACTS_MAX}


def unified_facts() -> tuple[list[dict], dict]:
    """The notebook's facts in force and every runtime fact (with `active`), and what each source answered."""
    notebook, n = _notebook()
    runtime, r = _runtime()
    return notebook + runtime, {"notebook": n, "runtime": r}


def _answer(work) -> dict:
    facts, sources = unified_facts()
    if not any(s["available"] for s in sources.values()):
        return {"available": False, "reason": NO_SOURCE, "sources": sources}
    return {"available": True, "sources": sources, **work(facts)}


# --- the traversal, restated from loop-engine's graph_analyze.py -------------------------------------------------------


def _edges(facts: list[dict]) -> list[dict]:
    live = [f for f in facts if f["active"]]
    subjects = {f["subject"] for f in live}
    return sorted((f for f in live if f["object"] in subjects or entity_kind(f["object"])), key=lambda f: f["fact_id"])


def _adjacency(edges: list[dict]) -> dict:
    adj: dict[str, list] = {}
    for f in edges:
        adj.setdefault(f["subject"], []).append((f["object"], f, "out"))
        adj.setdefault(f["object"], []).append((f["subject"], f, "in"))
    for items in adj.values():
        items.sort(key=lambda t: (t[0], t[1]["predicate"], t[1]["fact_id"]))
    return adj


def _pick(f: dict, *extra: str) -> dict:
    return {k: f.get(k) for k in (*EDGE_FIELDS, *extra)}


def neighbors(facts: list[dict], entity: str, depth: int = 1) -> dict:
    edges = _edges(facts)
    adj = _adjacency(edges)
    hops, queue = {entity: 0}, deque([entity])
    while queue:
        at = queue.popleft()
        if hops[at] == depth:
            continue
        for other, _, _ in adj.get(at, []):
            if other not in hops:
                hops[other] = hops[at] + 1
                queue.append(other)
    shown = [f for f in edges if f["subject"] in hops and f["object"] in hops
             and min(hops[f["subject"]], hops[f["object"]]) < depth]
    linked = {f["fact_id"] for f in edges}
    values = sorted((f for f in facts if f["active"] and f["subject"] == entity and f["fact_id"] not in linked),
                    key=lambda f: (f["predicate"], f["object"], f["fact_id"]))
    return {
        "entity": entity, "kind": entity_kind(entity), "depth": depth, "found": entity in adj or bool(values),
        "nodes": [{"entity": k, "kind": entity_kind(k), "hops": h} for k, h in sorted(hops.items(), key=lambda t: (t[1], t[0]))],
        "edges_total": len(shown), "edges_truncated": len(shown) > EDGES_SHOWN,
        "edges": [{**_pick(f), "direction": "out" if f["subject"] == entity else "in" if f["object"] == entity
                   else "between"} for f in shown[:EDGES_SHOWN]],
        "values": [_pick(f) for f in values[:EDGES_SHOWN]],
    }


def shortest_path(facts: list[dict], source: str, target: str, max_hops: int = 6) -> dict:
    adj = _adjacency(_edges(facts))
    out = {"source": source, "target": target, "max_hops": max_hops, "found": False, "hops": None, "path": []}
    if source == target:
        return {**out, "found": source in adj, "hops": 0 if source in adj else None}
    came, depth, queue = {}, {source: 0}, deque([source])
    while queue:
        at = queue.popleft()
        if at == target or depth[at] == max_hops:
            continue
        for other, f, way in adj.get(at, []):
            if other not in depth:
                depth[other] = depth[at] + 1
                came[other] = (at, f, way)
                queue.append(other)
    if target not in came:
        return out
    steps, at = [], target
    while at != source:
        prev, f, way = came[at]
        steps.append({"from": prev, "to": at, **_pick(f), "direction": "forward" if way == "out" else "backward"})
        at = prev
    steps.reverse()
    return {**out, "found": True, "hops": len(steps), "path": steps}


def blast_radius(facts: list[dict], entity: str, max_hops: int = 4) -> dict:
    hit_by: dict[str, list[dict]] = {}
    for f in _edges(facts):
        if f["predicate"] in DEPENDENCY:
            hit_by.setdefault(f["object"], []).append(f)
    for items in hit_by.values():
        items.sort(key=lambda f: (f["subject"], f["predicate"], f["fact_id"]))
    seen, impacted, queue = {entity: 0}, [], deque([entity])
    while queue:
        at = queue.popleft()
        if seen[at] == max_hops:
            continue
        for f in hit_by.get(at, []):
            if f["subject"] not in seen:
                seen[f["subject"]] = seen[at] + 1
                impacted.append({"entity": f["subject"], "kind": entity_kind(f["subject"]), "hops": seen[at] + 1,
                                 "via": {"predicate": f["predicate"], "object": at, "fact_id": f["fact_id"],
                                         "trust_grade": f["trust_grade"], "source": f["source"]}})
                queue.append(f["subject"])
    impacted.sort(key=lambda i: (i["hops"], i["entity"]))
    return {"entity": entity, "kind": entity_kind(entity), "max_hops": max_hops, "count": len(impacted),
            "impacted": impacted, "predicates": list(DEPENDENCY)}


def contradictions(facts: list[dict]) -> list[dict]:
    groups: dict[tuple[str, str], list[dict]] = {}
    for f in facts:
        if f["active"] and f["predicate"] in SINGLE_VALUED:
            groups.setdefault((f["subject"], f["predicate"]), []).append(f)
    out = []
    for (subject, pred), items in sorted(groups.items()):
        if len({f["object"] for f in items}) >= 2:
            out.append({"subject": subject, "predicate": pred, "objects": sorted({f["object"] for f in items}),
                        "facts": [_pick(f, "recorded_at") for f in sorted(items, key=lambda f: (f["object"], f["fact_id"]))]})
    return out


# --- the read tools ------------------------------------------------------------------------------------------------------


def _entity(value: object, what: str = "entity") -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= ENTITY_MAX or _CONTROL.search(value):
        raise ValueError(f"{what} is 1 to {ENTITY_MAX} characters with no control character, such as svc:loop-engine")
    return value


def _whole(value: object, what: str, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{what} is an integer from {low} to {high}")
    return value


def facts_neighbors(entity: str, depth: int = 1) -> dict:
    _entity(entity)
    _whole(depth, "depth", 1, MAX_DEPTH)
    return _answer(lambda facts: neighbors(facts, entity, depth))


def facts_path(source: str, target: str, max_hops: int = 6) -> dict:
    _entity(source, "source")
    _entity(target, "target")
    _whole(max_hops, "max_hops", 1, MAX_HOPS)
    return _answer(lambda facts: shortest_path(facts, source, target, max_hops))


def facts_blast_radius(entity: str, max_hops: int = 4) -> dict:
    _entity(entity)
    _whole(max_hops, "max_hops", 1, MAX_HOPS)
    return _answer(lambda facts: blast_radius(facts, entity, max_hops))


def facts_contradictions(limit: int = 50) -> dict:
    _whole(limit, "limit", 1, CONTRADICTIONS_MAX)

    def work(facts: list[dict]) -> dict:
        found = contradictions(facts)
        return {"count": len(found[:limit]), "total": len(found), "truncated": len(found) > limit,
                "single_valued": sorted(SINGLE_VALUED), "contradictions": found[:limit]}

    return _answer(work)


def _terms(query: str) -> list[str]:
    """Distinct lower-cased tokens preserving hyphenated IDs (e.g. d-0046, std-0006), capped at TERMS_MAX."""
    seen: dict[str, None] = {}
    for word in _TERM.findall(query.lower()):
        seen.setdefault(word, None)
        if len(seen) == TERMS_MAX:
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


def _content_stems(terms: list[str]) -> list[str]:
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


def _pg_terms(terms: list[str]) -> list[str]:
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


def _source_prior(source_ref: str) -> float:
    """Canonical authority multiplier by source_ref path (decisions/runbooks/standards/handbook/projects/areas > research > repos)."""
    ref = (source_ref or "").lower().replace("\\", "/")
    if any(ref.startswith(p) or f"/{p}" in ref or f":{p}" in ref for p in _CANONICAL_PREFIXES):
        return 1.25
    if any(ref.startswith(p) or f"/{p}" in ref or f":{p}" in ref for p in _RESEARCH_PREFIXES):
        return 0.75
    if any(ref.startswith(p) or f"/{p}" in ref or f":{p}" in ref for p in _LINK_PREFIXES):
        return 0.5
    return 1.0


def _passes_oov_gate(content_stems: list[str], df: dict[str, int], n_docs: int) -> bool:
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


def _hit(row, score: float) -> dict:
    return {"chunk_id": row[0], "doc_id": row[1], "chunk_index": row[2], "source_ref": row[3],
            "content_sha256": row[4], "content": row[5][:CONTENT_SHOWN], "score": round(score, 6)}


def _rank_sqlite(rows, terms: list[str], top_k: int) -> list[dict]:
    """BM25 + IDF-weighted OOV abstention gate + canonical source_ref prior, for a SQLite file."""
    q_stems = _content_stems(terms)
    if not q_stems or not rows:
        return []
    docs = [_doc_tokens(row[5]) for row in rows]
    n_docs = len(docs)
    df = {t: sum(1 for _, counts in docs if counts.get(t, 0) > 0) for t in q_stems}
    if not _passes_oov_gate(q_stems, df, n_docs):
        return []
    avg_len = sum(length for length, _ in docs) / n_docs or 1.0
    idf = {t: math.log(1.0 + (n_docs - df[t] + 0.5) / (df[t] + 0.5)) for t in q_stems}
    scored = []
    for row, (length, counts) in zip(rows, docs):
        bm25 = math.fsum(
            idf[t] * counts[t] * (_BM25_K1 + 1) / (counts[t] + _BM25_K1 * (1 - _BM25_B + _BM25_B * length / avg_len))
            for t in q_stems
            if counts.get(t, 0) > 0
        )
        if bm25 > 0:
            scored.append((bm25 * _source_prior(row[3]), row))
    scored.sort(key=lambda t: (-t[0], t[1][0]))
    return [_hit(row, s) for s, row in scored[:top_k]]


def _rank_pg(rows, terms: list[str], top_k: int) -> list[dict]:
    """Post-filter PG ts_rank candidates with the IDF-weighted OOV abstention gate and canonical source_ref prior."""
    q_stems = _content_stems(terms)
    if not q_stems or not rows:
        return []
    docs = [_doc_tokens(row[5]) for row in rows]
    n_docs = max(int(rows[0][7]) if len(rows[0]) > 7 and rows[0][7] is not None else 0, len(rows))
    df = {t: sum(1 for _, counts in docs if counts.get(t, 0) > 0) for t in q_stems}
    if not _passes_oov_gate(q_stems, df, n_docs):
        return []
    scored = []
    for row, (_, counts) in zip(rows, docs):
        if any(counts.get(t, 0) > 0 for t in q_stems):
            scored.append((float(row[6]) * _source_prior(row[3]), row))
    scored.sort(key=lambda t: (-t[0], t[1][0]))
    return [_hit(row, s) for s, row in scored[:top_k]]


def rag_search(query: str, top_k: int = 5) -> dict:
    if not isinstance(query, str) or not 1 <= len(query) <= QUERY_MAX or not query.strip() or "\x00" in query:
        raise ValueError(f"query is 1 to {QUERY_MAX} characters, not only spaces, with no NUL")
    _whole(top_k, "top_k", 1, TOP_K_MAX)
    if loop_control.configured():
        answer = loop_control._control(lambda: None, lambda: ("/workbench/rag/search", {"query": query, "top_k": top_k}),
                                       admin=False)
        return {**answer, "mode": "audited"}
    terms = _terms(query)

    def run(con, sql: dict) -> dict:
        if not terms:
            return {"hits": []}
        if "fts" in sql:
            pg_terms = _pg_terms(terms)
            if not pg_terms:
                return {"hits": []}
            pool_limit = min(max(top_k * 8, PG_CANDIDATES_MIN), PG_CANDIDATES_MAX)
            rows = con.execute(sql["fts"], (" | ".join(pg_terms), pool_limit)).fetchall()
            return {"hits": _rank_pg(rows, terms, top_k)}
        return {"hits": _rank_sqlite(con.execute(sql["all"], (CHUNKS_MAX,)).fetchall(), terms, top_k)}

    answer = loops._read(run, ("rag_documents", "rag_chunks"), CHUNK_SQL)
    if answer.get("available"):
        answer.update(mode="read_only", retrieval_recorded=False, query=query, top_k=top_k, count=len(answer["hits"]))
    return answer


# --- the write, through loop-engine -------------------------------------------------------------------------------------


def _text(value: object, what: str, high: int) -> None:
    if not isinstance(value, str) or not 1 <= len(value) <= high or not value.strip() or _CONTROL.search(value):
        raise ValueError(f"{what} is 1 to {high} characters, not only spaces, with no control character")


def facts_assert(subject: str, predicate: str, object: str, trust_grade: str, evidence_kind: str,  # noqa: A002
                 evidence_ref: str, evidence_sha256: str | None = None, evidence_text: str | None = None,
                 supersedes_fact_id: str | None = None, source_run_id: str | None = None,
                 actor: str | None = None) -> dict:
    """POST /workbench/facts: one fact, which loop-engine checks against the ontology and appends."""

    def check() -> None:
        _text(subject, "subject", 144)
        if predicate not in PREDICATES:
            raise ValueError(f"predicate is one of {', '.join(PREDICATES)}")
        _text(object, "object", 500)
        if trust_grade not in GRADES:
            raise ValueError(f"trust_grade is one of {', '.join(GRADES)}")
        if evidence_kind not in EVIDENCE:
            raise ValueError(f"evidence_kind is one of {', '.join(EVIDENCE)}")
        _text(evidence_ref, "evidence_ref", 500)
        if (evidence_sha256 is None) == (evidence_text is None):
            raise ValueError("give evidence_sha256 or evidence_text, one of them")
        if evidence_sha256 is not None and (not isinstance(evidence_sha256, str) or not SHA256.fullmatch(evidence_sha256)):
            raise ValueError("evidence_sha256 is 64 lower-case hex digits")
        if evidence_text is not None and (not isinstance(evidence_text, str)
                                          or not 1 <= len(evidence_text) <= EVIDENCE_TEXT_MAX or "\x00" in evidence_text):
            raise ValueError(f"evidence_text is 1 to {EVIDENCE_TEXT_MAX} characters with no NUL")
        for value, pattern, what in ((supersedes_fact_id, FACT_ID, "supersedes_fact_id is rf- and 8 to 64 hex digits"),
                                     (source_run_id, RUN_ID, "source_run_id is 1 to 128 letters, digits, '.', '_' or '-'"),
                                     (actor, ACTOR, "actor is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'")):
            if value is not None and (not isinstance(value, str) or not pattern.fullmatch(value)):
                raise ValueError(what)

    def path_and_body() -> tuple[str, dict]:
        # Server-side verified OIDC actor always overwrites any caller-supplied actor (D-0073 rule 5).
        effective_actor = auth.current_actor() or actor or DEFAULT_ACTOR
        body = {k: v for k, v in {
            "subject": subject, "predicate": predicate, "object": object, "trust_grade": trust_grade,
            "evidence_kind": evidence_kind, "evidence_ref": evidence_ref, "evidence_sha256": evidence_sha256,
            "evidence_text": evidence_text, "supersedes_fact_id": supersedes_fact_id, "source_run_id": source_run_id,
            "actor": effective_actor}.items() if v is not None}
        return "/workbench/facts", body

    return loop_control._control(check, path_and_body)
