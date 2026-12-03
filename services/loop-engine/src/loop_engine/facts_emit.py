"""A finished run's receipt as facts for the fact graph (G8, G9; spec 0021). Standard library only.

    sql = facts_sql(store, "r1")      # plain SQL text for facts-db's public.entities, public.evidence, public.facts

A run that ended DELIVERED or ABORTED becomes one entity (`loop_run:<run id>`), one evidence row whose
`content_sha256` is the receipt's own sha256, and one fact per measured value: `status`, `final_node`,
`steps_count`, `tokens_in`, `tokens_out` and, when the run reviewed a change, `reviewed_diff_sha256`. Every fact is
`measured_live`: the engine recorded it as the run happened, and the receipt it came from is hashed in the evidence.

The statements are `INSERT ... ON CONFLICT DO NOTHING` in one transaction, and the same run always gives the same
text (ids and times come from the run, never from a clock), so loading them twice adds nothing: the graph stays
append-only. This module writes no database. The loader applies the text, for example with
`psql -v ON_ERROR_STOP=1 -f`, as a role allowed to insert into the three tables; loop-engine never holds that role.
"""

from __future__ import annotations

import datetime
from typing import Any

from .checkpoint import FINAL_STATUSES, SHA256, CheckpointError, CheckpointStore
from .runner import RECEIPT_FORMAT, sha256_hex

TRUST_GRADE = "measured_live"
ENTITY_KIND = "loop_run"
SOURCE_KIND = "loop_receipt"
PREDICATES = ("status", "final_node", "steps_count", "tokens_in", "tokens_out", "reviewed_diff_sha256")


class FactsEmitError(CheckpointError):
    """The run cannot be emitted: missing, not finished, or its receipt does not match its sha256."""


def graph_time(value: Any) -> str:
    """A stored time as the fact graph writes times: UTC, whole seconds, `YYYY-MM-DDTHH:MM:SSZ`."""
    if isinstance(value, str):
        try:
            value = datetime.datetime.fromisoformat(value)
        except ValueError:
            value = None
    if not isinstance(value, datetime.datetime) or value.tzinfo is None:
        raise FactsEmitError("the run's last change has no time with an offset")
    return value.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def checked_receipt(store: CheckpointStore, run_id: str) -> tuple[dict, str]:
    """The run's receipt and the time it finished, after checking that the run is final and that the receipt is the
    one its sha256 names, in the receipt and in the run's row."""
    run = store.get_run(run_id)
    summary = store.run_summary(run_id)
    if run is None or summary is None:
        raise FactsEmitError(f"no run {run_id!r}")
    if run.status not in FINAL_STATUSES:
        raise FactsEmitError(f"run {run_id!r} is {run.status}; only a DELIVERED or ABORTED run is emitted")
    receipt = run.receipt
    if not isinstance(receipt, dict) or receipt.get("format") != RECEIPT_FORMAT:
        raise FactsEmitError(f"run {run_id!r} has no {RECEIPT_FORMAT} receipt")
    claimed = receipt.get("receipt_sha256")
    body = {k: v for k, v in receipt.items() if k != "receipt_sha256"}
    if not SHA256.match(str(claimed)) or sha256_hex(body) != claimed or run.receipt_sha256 != claimed:
        raise FactsEmitError(f"run {run_id!r}: the receipt does not match its sha256; nothing emitted")
    if receipt.get("run_id") != run_id or receipt.get("status") != run.status:
        raise FactsEmitError(f"run {run_id!r}: the receipt names another run or status; nothing emitted")
    return receipt, graph_time(summary["updated_at"])


def rows(store: CheckpointStore, run_id: str) -> dict[str, list[tuple]]:
    """The rows for the three tables, in init.sql's column order (spec 0021's mapping)."""
    receipt, ts = checked_receipt(store, run_id)
    graph = str(receipt["graph"])
    entity_id = f"loop_run:{run_id}"
    evidence_id = f"evidence:loop-run:{run_id}"
    notes = f"{RECEIPT_FORMAT} receipt of loop-engine run {run_id}; graph sha256 {receipt['graph_sha256']}"
    values: dict[str, Any] = {
        "status": receipt["status"],
        "final_node": receipt["final_node"],
        "steps_count": len(receipt["steps"]),
        "tokens_in": receipt["total_tokens_in"],
        "tokens_out": receipt["total_tokens_out"],
        "reviewed_diff_sha256": receipt.get("reviewed_diff_sha256"),
    }
    facts = [
        (f"fact:loop-run:{run_id}:{p}", entity_id, p, str(values[p]), TRUST_GRADE, evidence_id, ts, None, ts, None, None)
        for p in PREDICATES
        if values[p] is not None
    ]
    return {
        "entities": [(entity_id, ENTITY_KIND, f"{graph} ({run_id})", ts)],
        "evidence": [(evidence_id, SOURCE_KIND, f"loop-engine/{graph}/{run_id}", receipt["receipt_sha256"], ts, notes)],
        "facts": facts,
    }


COLUMNS = {
    "entities": ("entity_id", "kind", "label", "created_at"),
    "evidence": ("evidence_id", "source_kind", "source_ref", "content_sha256", "observed_at", "notes"),
    "facts": (
        "fact_id", "subject_id", "predicate", "object_value", "trust_grade", "evidence_id",
        "valid_from", "valid_to", "recorded_at", "superseded_at", "superseded_by",
    ),
}
KEYS = {"entities": "entity_id", "evidence": "evidence_id", "facts": "fact_id"}


def literal(value: Any) -> str:
    """A SQL literal: NULL, or a string with its quotes doubled (standard_conforming_strings, on by default since
    PostgreSQL 9.1, so a backslash is only a backslash). A NUL, which no PostgreSQL text can hold, is refused."""
    if value is None:
        return "NULL"
    text = str(value)
    if "\x00" in text:
        raise FactsEmitError("a value holds a NUL character; nothing emitted")
    return "'" + text.replace("'", "''") + "'"


def facts_sql(store: CheckpointStore, run_id: str) -> str:
    """The run's facts as one transaction of append-only inserts into public.entities, public.evidence and
    public.facts; the same run gives the same text every time."""
    tables = rows(store, run_id)
    lines = [
        f"-- loop-engine emit-facts (spec 0021): run {run_id}, receipt sha256 {tables['evidence'][0][3]}",
        "BEGIN;",
        "SET LOCAL standard_conforming_strings = on;",
    ]
    for table in ("entities", "evidence", "facts"):
        for row in tables[table]:
            lines.append(
                f"INSERT INTO public.{table} ({', '.join(COLUMNS[table])}) VALUES ({', '.join(map(literal, row))})"
                f" ON CONFLICT ({KEYS[table]}) DO NOTHING;"
            )
    lines.append("COMMIT;")
    return "\n".join(lines) + "\n"
