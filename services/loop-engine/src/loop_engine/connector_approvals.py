"""The approval queue for connector writes (spec 0059, CONN-APPROVAL-QUEUE). Standard library only.

A connector's write (`comment_issue`, `create_pr`, `append_note`, `paperclip_create_task`, `paperclip_update_status`)
is never run on the call that asks for it. On an `approval_gated` connector connector_exec.py queues it here as one row
of `loop.connector_approvals` (or the workbench file's `connector_approvals`) and answers 202 `queued`; on a
`read_only` one it is refused (403) and nothing is queued. A person then approves or rejects it:

    pending --approve--> approved --run once--> executed | failed
    pending --reject---> rejected

- **Once.** Approving is a compare-and-set of `pending` to `approved`; only the caller whose update changed the row runs
  the action, and its outcome is a second compare-and-set of `approved` to `executed` or `failed`. A second approve,
  a reject after an approve, or an approve after a reject is 409 `approval_not_pending` and runs nothing. A trigger in
  both stores refuses any other move and any change to the request (connector, action, parameters, run, requester),
  and no row is ever deleted.
- **Not your own (spec 0078).** The person who approves a write is never the one who asked for it: an approver equal to
  the row's `requested_by` is 403 `self_approval_forbidden` and the row stays pending, so an agent or a session cannot
  approve the write it queued. Both sides are the `X-Central-Hub-Actor` serve was given (the web app's `web:<user>`,
  hub-mcp's `mcp:<user>`), or `api` when none was: an unattributed caller cannot approve an unattributed request
  either. They are compared without case and without a surface prefix (`web:`, `mcp:`, `cli:`, `rex:`, `agent:`), so
  a person who queued a write through hub-mcp cannot approve it on the web app; the row keeps each actor as given. Rejecting is never refused this way: the requester may withdraw.
- **Idempotent requests.** A write a run asks for (a deliver node's `ready_pull_request`, a worker's tool call) has an
  id made from the run, the connector, the action and the parameters, so a step tried again queues nothing new; a
  request from a page gets a random id.
- **No key.** Parameters are checked by the action's own builder before anything is queued, and refused when anything
  in them looks like a key (a comment body included), so a row never holds one; the action runs with the connector's
  key at approval time, resolved then and never kept.
- **A receipt.** The outcome is kept on the row (`receipt`: the call's status, http status, latency, reason, the cut
  answer, when it ran and the effect it was recorded as) and, for a run's request, as one `connector_call` effect of
  that run's effect ledger (status `irreversible`: a comment or a pull request is not undone by a rollback).
"""

from __future__ import annotations

import datetime
import hashlib
import hmac
import json
import re
import secrets
from typing import Any, Callable

from .checkpoint import canonical_json, iso_utc
from .connector_actions import ConnectorRefused
from .workbench import WorkbenchInvalid, WorkbenchNotFound, WorkbenchStore, check_change_actor, looks_like_a_key

APPROVAL_ID = re.compile(r"^apr-[0-9a-f]{24}$")
PAYLOAD_SHA256 = re.compile(r"^[0-9a-f]{64}$")
STATUSES = ("pending", "approved", "rejected", "executed", "failed")
LIST_DEFAULT = 50
LIST_MAX = 200
NOTE_MAX = 500
PARAMS_MAX = 8192
RECEIPT_DATA_MAX = 4096
SURFACES = ("web", "mcp", "cli", "rex", "agent")  # the prefixes an actor names its surface by, stripped to compare
COLUMNS = ("approval_id, connector_id, kind, action, params_json, run_id, requested_by, status, decided_by, decided_at,"
           " decision_note, receipt_json, created_at, updated_at")


def sha256_hex(value: Any) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def payload_digest(
    connector_id: str,
    kind: str,
    action: str,
    params: dict,
    *,
    endpoint_url: str | None = None,
    secret_ref: str | None = None,
) -> str:
    return sha256_hex({
        "connector_id": connector_id,
        "kind": kind,
        "action": action,
        "params": params,
        "endpoint_url": endpoint_url,
        "secret_ref": secret_ref,
    })


def check_approval_id(value: Any) -> str:
    if not isinstance(value, str) or not APPROVAL_ID.match(value):
        raise WorkbenchInvalid("an approval id is apr- and 24 lower-case hex digits")
    return value


def _no_key(value: Any) -> None:
    if isinstance(value, str):
        if looks_like_a_key(value) or any(looks_like_a_key(w) for w in value.split()):
            raise ConnectorRefused(400, "invalid_params", "a parameter looks like a key; a queued write never holds one")
    elif isinstance(value, dict):
        for v in value.values():
            _no_key(v)
    elif isinstance(value, list):
        for v in value:
            _no_key(v)


def _note(value: Any) -> str:
    if value is None:
        return ""
    if not isinstance(value, str) or len(value) > NOTE_MAX or any(ord(c) < 0x20 and c not in "\n\t" for c in value):
        raise WorkbenchInvalid(f"note is text of at most {NOTE_MAX} characters")
    if looks_like_a_key(value):
        raise WorkbenchInvalid("note holds no key")
    return value


def _loads(text: Any) -> Any:
    if text is None:
        return None
    return json.loads(text) if isinstance(text, str) else text


def _approval(row: dict, *, connector: dict | None = None) -> dict:
    params = _loads(row["params_json"]) or {}
    endpoint_url = connector.get("endpoint_url") if connector is not None else None
    secret_ref = connector.get("secret_ref") if connector is not None else None
    return {
        "approval_id": row["approval_id"], "connector_id": row["connector_id"], "kind": row["kind"],
        "action": row["action"], "params": params,
        "payload_sha256": payload_digest(
            row["connector_id"], row["kind"], row["action"], params,
            endpoint_url=endpoint_url, secret_ref=secret_ref,
        ),
        "run_id": row["run_id"],
        "requested_by": row["requested_by"], "status": row["status"], "decided_by": row["decided_by"],
        "decided_at": iso_utc(row["decided_at"]) if row["decided_at"] is not None else None,
        "decision_note": row["decision_note"] or "", "receipt": _loads(row["receipt_json"]),
        "created_at": iso_utc(row["created_at"]), "updated_at": iso_utc(row["updated_at"]),
    }


def not_pending() -> ConnectorRefused:
    return ConnectorRefused(409, "approval_not_pending", "the approval is no longer pending: it was decided already")


def self_approval() -> ConnectorRefused:
    return ConnectorRefused(403, "self_approval_forbidden", "the write's requester cannot approve it: another person must")


def stale_approval() -> ConnectorRefused:
    return ConnectorRefused(
        409,
        "stale_approval",
        "the approval's payload digest no longer matches what you reviewed: reload and verify before approving",
    )


def _canonical_actor(name: str) -> str:
    """The person behind an actor (spec 0078): without case and without a surface prefix, so `mcp:alice` and
    `web:Alice` are one. Only the comparison uses it; the row keeps the actor as given."""
    text = name.strip().casefold()
    while True:  # every leading prefix: `web:mcp:alice` is alice too
        surface, sep, rest = text.partition(":")
        if not (sep and surface in SURFACES and rest):
            return text
        text = rest


def same_actor(a: str | None, b: str | None) -> bool:
    """Whether two actors are one (spec 0078): both non-empty and the same person on any surface (_canonical_actor)."""
    return bool(a) and bool(b) and _canonical_actor(a) == _canonical_actor(b)  # type: ignore[arg-type]


class Approvals:
    """The queue's rules over a workbench store; `clock` for tests."""

    def __init__(self, clock: Callable[[], datetime.datetime] | None = None) -> None:
        self._clock = clock

    def _now(self, store: WorkbenchStore) -> datetime.datetime:
        return self._clock() if self._clock is not None else store._now()

    def get(self, store: WorkbenchStore, approval_id: str) -> dict:
        rows = store._rows(f"SELECT {COLUMNS} FROM connector_approvals WHERE approval_id = ?",
                           (check_approval_id(approval_id),))
        if not rows:
            raise WorkbenchNotFound("no such approval")
        connector = store.get_connector(rows[0]["connector_id"])
        return _approval(rows[0], connector=connector)

    def listing(self, store: WorkbenchStore, *, status: str | None = None, limit: int = LIST_DEFAULT) -> dict:
        if status is not None and status not in STATUSES:
            raise WorkbenchInvalid(f"status is one of {', '.join(STATUSES)} or all")
        if type(limit) is not int or not 1 <= limit <= LIST_MAX:
            raise WorkbenchInvalid(f"limit is a whole number from 1 to {LIST_MAX}")
        rows = store._rows(
            f"SELECT {COLUMNS} FROM connector_approvals WHERE (CAST(? AS TEXT) IS NULL OR status = CAST(? AS TEXT))"
            " ORDER BY created_at DESC, approval_id LIMIT ?", (status, status, limit))
        pending = store._rows("SELECT count(*) AS n FROM connector_approvals WHERE status = 'pending'", ())
        connectors: dict[str, dict | None] = {}
        approvals = []
        for r in rows:
            cid = r["connector_id"]
            if cid not in connectors:
                connectors[cid] = store.get_connector(cid)
            approvals.append(_approval(r, connector=connectors[cid]))
        return {"approvals": approvals, "count": len(approvals), "pending": int(pending[0]["n"])}

    def enqueue(self, store: WorkbenchStore, connector: dict, action: str, params: dict, *, actor: str | None,
                run_id: str | None = None, ids: tuple[str, ...] = ()) -> dict:
        """The write queued, pending; the row as stored. The same run asking the same write again gets the same row.
        `ids` names the parameters the action's builder checked as an upstream's opaque ids (spec 0078), which the
        look-alike-key test passes; every other parameter is tested."""
        requested_by = check_change_actor(actor)
        _no_key({k: v for k, v in params.items() if k not in ids})
        text = canonical_json(params)
        if len(text) > PARAMS_MAX:
            raise ConnectorRefused(400, "invalid_params", f"params are at most {PARAMS_MAX} characters as JSON")
        if run_id is not None:
            approval_id = "apr-" + sha256_hex([run_id, connector["id"], action, text])[:24]
        else:
            approval_id = "apr-" + secrets.token_hex(12)
        now = store._param(self._now(store))
        with store._tx():
            store._write(
                f"INSERT INTO connector_approvals ({COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, '',"
                " NULL, ?, ?) ON CONFLICT (approval_id) DO NOTHING",
                (approval_id, connector["id"], connector["kind"], action, text, run_id, requested_by, now, now))
        return self.get(store, approval_id)

    def reject(self, store: WorkbenchStore, approval_id: str, *, actor: str | None, note: Any = None) -> dict:
        decided_by, text = check_change_actor(actor), _note(note)
        self.get(store, approval_id)
        now = store._param(self._now(store))
        if store._write("UPDATE connector_approvals SET status = 'rejected', decided_by = ?, decided_at = ?,"
                        " decision_note = ?, updated_at = ? WHERE approval_id = ? AND status = 'pending'",
                        (decided_by, now, text, now, approval_id)) != 1:
            raise not_pending()
        return self.get(store, approval_id)

    def approve(self, store: WorkbenchStore, approval_id: str, run: Callable[[dict], dict], *, actor: str | None,
                note: Any = None, expected_payload_sha256: Any = None,
                record_effect: Callable[[dict, dict], str | None] | None = None) -> tuple[dict, dict | None]:
        """Approve and run the write once: (the row as stored, the call's answer or None when it was refused before a
        call). `run(approval)` is connector_exec's run of an approved request; `record_effect(approval, receipt)` writes
        the run's effect and answers its id (None when there is no run or no ledger)."""
        decided_by, text = check_change_actor(actor), _note(note)
        if expected_payload_sha256 is not None and (
            not isinstance(expected_payload_sha256, str) or not PAYLOAD_SHA256.match(expected_payload_sha256)
        ):
            raise WorkbenchInvalid("expected_payload_sha256 is 64 lower-case hex digits")
        current = self.get(store, approval_id)
        if current["status"] != "pending":
            raise not_pending()
        if same_actor(decided_by, current["requested_by"]):  # spec 0078: requested_by never changes (a trigger holds it)
            raise self_approval()
        if expected_payload_sha256 is not None and not hmac.compare_digest(
            expected_payload_sha256, current["payload_sha256"]
        ):
            raise stale_approval()
        now = store._param(self._now(store))
        if store._write("UPDATE connector_approvals SET status = 'approved', decided_by = ?, decided_at = ?,"
                        " decision_note = ?, updated_at = ? WHERE approval_id = ? AND status = 'pending'",
                        (decided_by, now, text, now, approval_id)) != 1:
            raise not_pending()  # someone else decided it first: this caller runs nothing
        approval = self.get(store, approval_id)
        answer: dict | None
        try:
            answer = run(approval)
            receipt = {"status": answer["status"], "http_status": answer["http_status"],
                       "latency_ms": answer["latency_ms"], "reason": answer["reason"], "data": _bounded(answer["data"])}
        except ConnectorRefused as exc:
            answer = None
            receipt = {"status": "refused", "http_status": None, "latency_ms": None, "reason": exc.code, "data": None}
        receipt["payload_sha256"] = current["payload_sha256"]
        receipt["executed_at"] = iso_utc(self._now(store))
        receipt["effect_id"] = None
        if record_effect is not None and approval["run_id"] is not None:
            receipt["effect_id"] = record_effect(approval, receipt)
        final = "executed" if receipt["status"] == "ok" else "failed"
        store._write("UPDATE connector_approvals SET status = ?, receipt_json = ?, updated_at = ?"
                     " WHERE approval_id = ? AND status = 'approved'",
                     (final, canonical_json(receipt), store._param(self._now(store)), approval_id))
        return self.get(store, approval_id), answer


def _bounded(data: Any) -> Any:
    """The answer's data as the receipt keeps it: itself when small, else its sha256 and size only."""
    if data is None:
        return None
    text = canonical_json(data)
    return data if len(text) <= RECEIPT_DATA_MAX else {"sha256": sha256_hex(data), "bytes": len(text), "truncated": True}


__all__ = ["APPROVAL_ID", "Approvals", "LIST_DEFAULT", "LIST_MAX", "PAYLOAD_SHA256", "STATUSES", "check_approval_id",
           "not_pending", "payload_digest", "same_actor", "self_approval", "stale_approval"]
