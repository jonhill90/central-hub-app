"""The runtime facts: what agents assert and delivered runs prove, append-only, beside the notebook's fact graph (spec
0041). Standard library only; `PgRuntimeFactsStore` is in `pg_checkpoint.py`, so that module stays the only one
importing psycopg.

facts-db's `public.facts` is the notebook's graph, refreshed from the notebook by emptying and refilling it; a fact an
agent learns while it works would be wiped by the next refresh. So runtime facts live in `loop.runtime_facts` (or the
`--db` file's `runtime_facts`), which nothing refreshes, and readers merge the two, each fact labelled by its source.

- `assert_fact(body)` checks every field, then the fact against the ontology (`ontology.validate_fact`), and appends
  one row. The evidence is named by `evidence_ref` and hashed: the caller gives `evidence_sha256`, or `evidence_text`,
  whose sha256 is kept and whose text is not. A fact that `supersedes_fact_id` names another fact of the same subject and
  predicate replaces it; a fact is superseded at most once (409, and the schema's unique index holds it too).
- `list_facts(...)` answers the rows, newest first, each with `superseded_at` and `superseded_by` derived from the row
  that superseded it (nothing is ever updated) and `active`: not superseded, and `valid_to` not passed.
- `emit_run_receipt(run_id, receipt_sha256)` appends a DELIVERED run's three receipt facts (`verdict DELIVERED`,
  `status delivered`, `delivered_receipt` the receipt's first 16 hex digits), `measured_live` from its `run_receipt`.
  Their ids come from the run, so emitting again adds nothing.

- `ingest_facts(facts, run_id=...)` (spec 0056, scheduled-eval-loop's and any graph's `ingest_facts` delivery) checks
  every fact against the ontology first, then appends them all in one transaction or none; each id comes from the
  fact's subject, predicate and object, so a fact already ingested (by this run or another) is skipped as a duplicate,
  never written twice.

Every refusal is `FactInvalid` (400) with the list of `{"field", "code", "message"}` it found, naming fields, never
values; `WorkbenchConflict` (409); or `WorkbenchError` (503) when the store cannot be read or written.
"""

from __future__ import annotations

import contextlib
import datetime
import hashlib
import re
import secrets
import sqlite3
import threading
from typing import Any, Callable, Iterator

from .checkpoint import iso_utc
from .ontology import EVIDENCE_TEXT_MAX, evidence_sha256_for, validate_fact
from .policy_gate import utc_now
from .workbench import WorkbenchConflict, WorkbenchError, WorkbenchInvalid, check_change_actor

FACT_ID = re.compile(r"^rf-[0-9a-f]{8,64}$")
RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
LIST_DEFAULT = 200
LIST_MAX = 1000
ANALYZE_MAX = 5000
ENGINE_ACTOR = "loop-engine"
FIELDS = ("subject", "predicate", "object", "trust_grade", "evidence_kind", "evidence_ref", "evidence_sha256",
          "evidence_text", "valid_from", "valid_to", "supersedes_fact_id", "source_run_id", "actor")
COLUMNS = ("fact_id", "subject", "predicate", "object", "trust_grade", "evidence_kind", "evidence_ref",
           "evidence_sha256", "valid_from", "valid_to", "supersedes_fact_id", "source_run_id", "actor", "recorded_at")
_SELECT = ("SELECT " + ", ".join(f"f.{c}" for c in COLUMNS)
           + ", s.recorded_at AS superseded_at, s.fact_id AS superseded_by FROM runtime_facts f"
           " LEFT JOIN runtime_facts s ON s.supersedes_fact_id = f.fact_id")
RECEIPT_FACTS = (("verdict", "DELIVERED"), ("status", "delivered"), ("delivered_receipt", None))


class FactInvalid(WorkbenchInvalid):
    """A fact refused before anything was written: the message, and each field's problem."""

    def __init__(self, errors: list[dict]) -> None:
        super().__init__("the fact does not fit the ontology: " + "; ".join(e["message"] for e in errors))
        self.errors = errors


def _one(field: str, code: str, message: str) -> FactInvalid:
    return FactInvalid([{"field": field, "code": code, "message": f"{field} {message}"}])


def _time(value: Any, field: str) -> datetime.datetime:
    if isinstance(value, str):
        try:
            parsed = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            parsed = None
        if parsed is not None and parsed.tzinfo is not None:
            return parsed.astimezone(datetime.timezone.utc)
    raise _one(field, "invalid_time", "is an ISO 8601 time with an offset (Z or +HH:MM)")


def check_assertion(data: Any) -> dict:
    """The body of POST /workbench/facts, checked: every field's shape, the evidence hashed, then the ontology."""
    if not isinstance(data, dict):
        raise _one("body", "invalid_body", "is a JSON object")
    if set(data) - set(FIELDS):
        raise _one("body", "unknown_field", f"takes only {', '.join(FIELDS)}")
    out: dict[str, Any] = {k: data.get(k) for k in FIELDS}
    text = out.pop("evidence_text")
    if (text is None) == (out["evidence_sha256"] is None):
        raise _one("evidence_sha256", "evidence_required", "or evidence_text is given, one of them")
    if text is not None:
        if not isinstance(text, str) or not 1 <= len(text) <= EVIDENCE_TEXT_MAX or "\x00" in text:
            raise _one("evidence_text", "invalid_text", f"is 1 to {EVIDENCE_TEXT_MAX} characters with no NUL")
        try:
            out["evidence_sha256"] = evidence_sha256_for(text)
        except UnicodeEncodeError:
            raise _one("evidence_text", "invalid_text", "is valid Unicode") from None
    errors = validate_fact(out["subject"], out["predicate"], out["object"], out["trust_grade"], out["evidence_kind"],
                           out["evidence_ref"], out["evidence_sha256"])
    if errors:
        raise FactInvalid(errors)
    out["valid_from"] = None if out["valid_from"] is None else _time(out["valid_from"], "valid_from")
    out["valid_to"] = None if out["valid_to"] is None else _time(out["valid_to"], "valid_to")
    if out["valid_to"] is not None and out["valid_from"] is not None and out["valid_to"] <= out["valid_from"]:
        raise _one("valid_to", "invalid_window", "is after valid_from")
    for field, pattern, rule in (("supersedes_fact_id", FACT_ID, "rf- and 8 to 64 lower-case hex digits"),
                                 ("source_run_id", RUN_ID, "1 to 128 letters, digits, '.', '_' or '-'")):
        if out[field] is not None and (not isinstance(out[field], str) or not pattern.match(out[field])):
            raise _one(field, "invalid_id", f"is null or {rule}")
    if out["actor"] is not None:
        try:
            out["actor"] = check_change_actor(out["actor"])
        except WorkbenchInvalid:
            raise _one("actor", "invalid_actor", "is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
    return out


def receipt_fact_id(run_id: str, predicate: str) -> str:
    """A delivered run's receipt fact's id: the same run and predicate give the same id, so a second emit adds nothing."""
    return "rf-" + hashlib.sha256(f"run-receipt:{run_id}:{predicate}".encode("utf-8")).hexdigest()[:32]


INGEST_MAX = 200


def ingest_fact_id(subject: str, predicate: str, obj: str) -> str:
    """An ingested fact's id (spec 0056): the same subject, predicate and object give the same id, so it is kept once."""
    return "rf-" + hashlib.sha256(f"ingest:{subject}\x00{predicate}\x00{obj}".encode("utf-8")).hexdigest()[:32]


def _row(r: dict, now: datetime.datetime) -> dict:
    out = {c: r[c] for c in COLUMNS}
    for c in ("valid_from", "valid_to", "recorded_at"):
        out[c] = iso_utc(out[c])
    out["superseded_at"] = iso_utc(r["superseded_at"])
    out["superseded_by"] = r["superseded_by"]
    ends = None if out["valid_to"] is None else datetime.datetime.fromisoformat(out["valid_to"])
    out["active"] = out["superseded_by"] is None and (ends is None or ends > now)
    out["source"] = "runtime"
    return out


class RuntimeFactsStore:
    """What both stores share: the checks, the rules and the answers. A store supplies `_tx`, `_rows` (a SELECT's rows
    as dicts), `_insert` (one INSERT; whether it wrote a row) and `_param`. Statements use '?' placeholders and the
    bare table name `runtime_facts`."""

    def __init__(self, clock: Callable[[], datetime.datetime] = utc_now) -> None:
        self._clock = clock

    def __enter__(self) -> RuntimeFactsStore:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:  # pragma: no cover - each store closes its own connection
        raise NotImplementedError

    # --- reads -----------------------------------------------------------------------------------------------------------

    def get_fact(self, fact_id: str) -> dict | None:
        rows = self._rows(_SELECT + " WHERE f.fact_id = ?", (fact_id,))
        return _row(rows[0], self._clock()) if rows else None

    def list_facts(self, *, subject: str | None = None, predicate: str | None = None, trust_grade: str | None = None,
                   include_superseded: bool = False, limit: int = LIST_DEFAULT) -> dict:
        if type(limit) is not int or not 1 <= limit <= LIST_MAX:
            raise WorkbenchInvalid(f"limit is a whole number from 1 to {LIST_MAX}")
        where = (" WHERE (CAST(? AS TEXT) IS NULL OR f.subject = ?) AND (CAST(? AS TEXT) IS NULL OR f.predicate = ?)"
                 " AND (CAST(? AS TEXT) IS NULL OR f.trust_grade = ?)")
        if not include_superseded:
            where += " AND s.fact_id IS NULL"
        params = (subject, subject, predicate, predicate, trust_grade, trust_grade)
        rows = self._rows(_SELECT + where + " ORDER BY f.recorded_at DESC, f.fact_id LIMIT ?", (*params, limit + 1))
        total = self._rows("SELECT COUNT(*) AS n FROM runtime_facts f LEFT JOIN runtime_facts s"
                           " ON s.supersedes_fact_id = f.fact_id" + where, params)[0]["n"]
        now = self._clock()
        facts = [_row(r, now) for r in rows[:limit]]
        return {"facts": facts, "count": len(facts), "total": int(total), "limit": limit,
                "truncated": len(rows) > limit,
                "filters": {"subject": subject, "predicate": predicate, "trust_grade": trust_grade,
                            "include_superseded": include_superseded}}

    def all_facts(self) -> list[dict]:
        """Every row with its derived fields, newest first, at most ANALYZE_MAX: the input of graph_analyze."""
        now = self._clock()
        return [_row(r, now) for r in self._rows(_SELECT + " ORDER BY f.recorded_at DESC, f.fact_id LIMIT ?",
                                                 (ANALYZE_MAX,))]

    # --- writes ----------------------------------------------------------------------------------------------------------

    def assert_fact(self, data: Any, *, actor: str | None = None, trusted_actor: str | None = None) -> dict:
        """One checked fact appended; its row as stored. When `trusted_actor` (from a verified X-Central-Hub-Actor
        header) is provided, it unconditionally overrides any actor field in the request body; otherwise `actor` is
        the fallback when the body names none."""
        fact = check_assertion(data)
        if trusted_actor is not None:
            fact["actor"] = check_change_actor(trusted_actor)
        else:
            fact["actor"] = fact["actor"] or check_change_actor(actor)
        now = self._clock()
        valid_from = fact["valid_from"] or now
        if fact["valid_to"] is not None and fact["valid_to"] <= valid_from:
            raise _one("valid_to", "invalid_window", "is after valid_from")
        fact_id = "rf-" + secrets.token_hex(12)
        with self._tx():
            old_id = fact["supersedes_fact_id"]
            if old_id is not None:
                old = self.get_fact(old_id)
                if old is None:
                    raise _one("supersedes_fact_id", "unknown_fact", "names no runtime fact")
                if (old["subject"], old["predicate"]) != (fact["subject"], fact["predicate"]):
                    raise _one("supersedes_fact_id", "supersede_mismatch",
                               "names a fact of another subject or predicate")
                if old["superseded_by"] is not None:
                    raise WorkbenchConflict("the fact is already superseded; supersede the fact that replaced it")
            self._insert((fact_id, fact["subject"], fact["predicate"], fact["object"], fact["trust_grade"],
                          fact["evidence_kind"], fact["evidence_ref"], fact["evidence_sha256"], self._param(valid_from),
                          self._param(fact["valid_to"]), old_id, fact["source_run_id"], fact["actor"],
                          self._param(now)), ignore=False)
        return self.get_fact(fact_id)  # type: ignore[return-value]

    def emit_run_receipt(self, run_id: str, receipt_sha256: str) -> dict:
        """A DELIVERED run's three receipt facts, once: {"run_id", "emitted" (rows new now), "fact_ids"}."""
        if not RUN_ID.match(run_id) or not re.fullmatch(r"[0-9a-f]{64}", receipt_sha256 or ""):
            raise WorkbenchInvalid("a receipt fact needs a run id and its receipt's sha256")
        now = self._clock()
        subject = f"loop-run:{run_id}"
        ids, emitted = [], 0
        with self._tx():
            for predicate, value in RECEIPT_FACTS:
                obj = value if value is not None else receipt_sha256[:16]
                errors = validate_fact(subject, predicate, obj, "measured_live", "run_receipt", f"run:{run_id}",
                                       receipt_sha256)
                if errors:
                    raise FactInvalid(errors)
                fact_id = receipt_fact_id(run_id, predicate)
                ids.append(fact_id)
                emitted += self._insert((fact_id, subject, predicate, obj, "measured_live", "run_receipt",
                                         f"run:{run_id}", receipt_sha256, self._param(now), None, None, run_id,
                                         ENGINE_ACTOR, self._param(now)), ignore=True)
        return {"run_id": run_id, "emitted": emitted, "fact_ids": ids}

    def ingest_facts(self, facts: list[dict], *, run_id: str) -> dict:
        """Spec 0056: a delivered run's verified facts, all or none. Each {"subject", "predicate", "object",
        "trust_grade", "evidence_kind", "evidence_sha256"} is checked against the ontology before any is written;
        {"run_id", "asserted": [fact ids written now], "duplicates": [fact ids already there]}."""
        if not RUN_ID.match(run_id or "") or not isinstance(facts, list) or not 1 <= len(facts) <= INGEST_MAX:
            raise WorkbenchInvalid(f"an ingestion is 1 to {INGEST_MAX} facts of a run")
        rows = []
        for fact in facts:
            values = [fact.get(k) if isinstance(fact, dict) else None for k in
                      ("subject", "predicate", "object", "trust_grade", "evidence_kind")]
            errors = validate_fact(*values, f"run:{run_id}", fact.get("evidence_sha256") if isinstance(fact, dict)
                                   else None)
            if errors:
                raise FactInvalid(errors)
            rows.append((ingest_fact_id(*values[:3]), *values, fact["evidence_sha256"]))
        now = self._clock()
        asserted, duplicates = [], []
        with self._tx():
            for fact_id, subject, predicate, obj, grade, kind, sha in rows:
                wrote = self._insert((fact_id, subject, predicate, obj, grade, kind, f"run:{run_id}", sha,
                                      self._param(now), None, None, run_id, ENGINE_ACTOR, self._param(now)), ignore=True)
                (asserted if wrote else duplicates).append(fact_id)
        return {"run_id": run_id, "asserted": asserted, "duplicates": duplicates}

    # --- what a store supplies ---------------------------------------------------------------------------------------

    def _tx(self) -> Any:
        raise NotImplementedError

    def _rows(self, sql: str, params: tuple) -> list[dict]:
        raise NotImplementedError

    def _insert(self, values: tuple, *, ignore: bool) -> int:
        raise NotImplementedError

    def _param(self, value: Any) -> Any:
        return value


INSERT_COLUMNS = ", ".join(COLUMNS)

SQLITE_RUNTIME_FACTS_SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS runtime_facts (
  fact_id            TEXT PRIMARY KEY,
  subject            TEXT NOT NULL,
  predicate          TEXT NOT NULL,
  object             TEXT NOT NULL CHECK (length(object) BETWEEN 1 AND 500),
  trust_grade        TEXT NOT NULL CHECK (trust_grade IN ('measured_live', 'sourced', 'inferred', 'not_tested')),
  evidence_kind      TEXT NOT NULL CHECK (evidence_kind IN ('probe', 'doc', 'run_receipt', 'test_output',
                                                            'operator_assertion', 'inferred')),
  evidence_ref       TEXT NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 500),
  evidence_sha256    TEXT NOT NULL CHECK (length(evidence_sha256) = 64),
  valid_from         TEXT NOT NULL,
  valid_to           TEXT,
  supersedes_fact_id TEXT REFERENCES runtime_facts (fact_id) ON DELETE RESTRICT,
  source_run_id      TEXT,
  actor              TEXT NOT NULL DEFAULT 'loop-engine',
  recorded_at        TEXT NOT NULL,
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK (supersedes_fact_id IS NULL OR supersedes_fact_id <> fact_id)
);
CREATE INDEX IF NOT EXISTS runtime_facts_subject ON runtime_facts (subject, predicate, recorded_at DESC);
CREATE INDEX IF NOT EXISTS runtime_facts_object ON runtime_facts (object);
CREATE UNIQUE INDEX IF NOT EXISTS runtime_facts_supersedes_once ON runtime_facts (supersedes_fact_id)
  WHERE supersedes_fact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS runtime_facts_run ON runtime_facts (source_run_id);
CREATE TRIGGER IF NOT EXISTS runtime_facts_no_update BEFORE UPDATE ON runtime_facts
  BEGIN SELECT RAISE(ABORT, 'runtime_facts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS runtime_facts_no_delete BEFORE DELETE ON runtime_facts
  BEGIN SELECT RAISE(ABORT, 'runtime_facts is append-only'); END;
"""


def _iso(value: datetime.datetime) -> str:
    # One fixed-width UTC form, so SQLite's text comparison is time order.
    return value.astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")


class SqliteRuntimeFactsStore(RuntimeFactsStore):
    """The runtime facts in a SQLite file (or memory), with the columns of PostgreSQL's `loop.runtime_facts`; it can
    share serve's --db file with the checkpoints, the workbench and the task board."""

    def __init__(self, path: str = ":memory:", clock: Callable[[], datetime.datetime] = utc_now) -> None:
        super().__init__(clock)
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = sqlite3.connect(str(path), isolation_level=None, check_same_thread=False, timeout=10)
            self._db.row_factory = sqlite3.Row
            self._db.executescript(SQLITE_RUNTIME_FACTS_SCHEMA)
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the runtime facts cannot be opened ({exc.__class__.__name__})") from None

    def close(self) -> None:
        self._db.close()

    def _param(self, value: Any) -> Any:
        return _iso(value) if isinstance(value, datetime.datetime) else value

    @contextlib.contextmanager
    def _tx(self) -> Iterator[None]:
        with self._lock:
            if self._depth:
                self._depth += 1
                try:
                    yield
                finally:
                    self._depth -= 1
                return
            try:
                self._db.execute("BEGIN IMMEDIATE")
            except sqlite3.Error as exc:
                raise WorkbenchError(f"the runtime facts cannot be written ({exc.__class__.__name__})") from None
            self._depth = 1
            try:
                yield
            except BaseException:
                self._depth = 0
                with contextlib.suppress(sqlite3.Error):
                    self._db.execute("ROLLBACK")
                raise
            self._depth = 0
            try:
                self._db.execute("COMMIT")
            except sqlite3.Error as exc:
                raise WorkbenchError(f"the runtime facts refused the change ({exc.__class__.__name__})") from None

    def _rows(self, sql: str, params: tuple) -> list[dict]:
        try:
            with self._lock:
                return [dict(r) for r in self._db.execute(sql, tuple(self._param(p) for p in params)).fetchall()]
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the runtime facts cannot be read ({exc.__class__.__name__})") from None

    def _insert(self, values: tuple, *, ignore: bool) -> int:
        verb = "INSERT OR IGNORE" if ignore else "INSERT"
        try:
            with self._lock:
                return self._db.execute(
                    f"{verb} INTO runtime_facts ({INSERT_COLUMNS}) VALUES ({', '.join('?' * len(COLUMNS))})", values
                ).rowcount
        except sqlite3.IntegrityError as exc:
            if "UNIQUE" in str(exc):
                raise WorkbenchConflict("the fact is already superseded; supersede the fact that replaced it") from None
            raise WorkbenchInvalid("the store refused a value") from None
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the runtime facts refused the change ({exc.__class__.__name__})") from None

