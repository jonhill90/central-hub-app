"""Versioned ontology evolution: propose, validate, apply and roll back (spec 0057). Standard library only.

`ontology.json` in git stays the base (`ontology.py`, version 2.0). G-Onto (`ontology-evolve.json`) drafts an additive
patch against the ontology *in force*: the version a person last applied, or the file's when none is. This module
turns such a patch into a whole new document and checks it before anything is stored:

    version = proposed_version(patch, prior_document, prior_sha256)   # OntologyInvalid with the reasons, or a version
    store.propose_ontology_version(version, actor=..., run_id=...)    # recorded `proposed`, once by its id
    apply_version(store, version["version_id"], actor=..., run_id=...)  # in force; the one before kept as the snapshot
    rollback_version(store, actor=...)                                # the one before in force again

`validate_document` is the schema's rules: the format, a version above the prior one, names the ontology's own patterns
accept, each name once, every kind a predicate names known, and backward compatibility with the prior document: every
kind and predicate it had is still there, no predicate turns single-valued or loses a domain or range kind, the trust
grades, evidence kinds and rules are as they were, and every new predicate is many-valued (a new single-valued one
could turn facts already kept into contradictions).

The stores (`CheckpointStore`, `PgCheckpointStore`) keep the versions in `ontology_versions` and every propose, apply
and rollback in the append-only `ontology_history`, each naming the sha256 of the document in force before it (the
rollback snapshot), and an apply within a run is an `ontology_change` effect of that run, marked compensated when the
version is rolled back. Apply and rollback are each one transaction and idempotent. A version's document is exported
with `publish_text` for the pull request that lands it in `ontology.json`; `validate_fact` keeps the file's ontology
until then.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from .checkpoint import canonical_json
from .ontology import ENTITY_KEY, FORMAT, PREDICATE_NAME, ontology_json, source_sha256

KIND = re.compile(r"^[a-z][a-z-]{0,15}$")
VERSION = re.compile(r"^([0-9]{1,3})\.([0-9]{1,4})$")
FIXED_SECTIONS = ("trust_grades", "evidence_kinds", "rules", "entity_key", "dependency_predicates")
DESCRIPTION_MAX = 500


class OntologyInvalid(Exception):
    """A proposed document that is not a valid, backward-compatible successor: `problems` says why."""

    def __init__(self, problems: list[str]) -> None:
        super().__init__("; ".join(problems[:5]))
        self.problems = problems


def publish_text(document: dict) -> str:
    """A document as ontology.json publishes it: sorted keys, indented by 2, one final newline."""
    return json.dumps(document, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def document_sha256(document: dict) -> str:
    """The sha256 of the published text: for the file's own document, ontology.source_sha256()."""
    return hashlib.sha256(publish_text(document).encode("utf-8")).hexdigest()


def base_document() -> dict:
    """The file's ontology (ontology.json), as a document."""
    return json.loads(ontology_json())


def in_force(store: Any) -> tuple[dict, str, str | None]:
    """(the document in force, its sha256, the version id or None for the file's): what G-Onto drafts against."""
    active = None
    if store is not None:
        try:
            active = store.active_ontology_version()
        except Exception:  # noqa: BLE001 - a store with no versions table: the file is in force
            active = None
    if active is None:
        return base_document(), source_sha256(), None
    return active["document"], active["document_sha256"], active["version_id"]


def next_version(version: str) -> str:
    match = VERSION.match(version or "")
    if match is None:
        raise OntologyInvalid([f"the version {version!r} is not <major>.<minor>"])
    return f"{match.group(1)}.{int(match.group(2)) + 1}"


def apply_patch(prior: dict, patch: dict) -> dict:
    """The document a G-Onto patch makes of `prior`: its kinds and predicates added after the prior ones, domains
    widened, the version bumped by one minor step. Nothing is removed or renamed; the result is not yet checked."""
    doc = json.loads(json.dumps(prior))
    doc["version"] = patch.get("target_version") or next_version(prior.get("version", ""))
    for item in patch.get("add_entity_kinds") or []:
        doc["entity_kinds"].append({"kind": item.get("kind"), "description": item.get("description", ""),
                                    "examples": list(item.get("examples") or [])[:3]})
    for item in patch.get("add_predicates") or []:
        doc["predicates"].append({"predicate": item.get("predicate"), "description": item.get("description", ""),
                                  "domain": item.get("domain", "*"),
                                  "range": {"entity_kinds": (item.get("range") or {}).get("entity_kinds", []),
                                            "scalar": bool((item.get("range") or {}).get("scalar", False))},
                                  "single_valued": item.get("single_valued", False)})
    by_name = {p["predicate"]: p for p in doc["predicates"]}
    for item in patch.get("widen_domains") or []:
        current = by_name.get(item.get("predicate"))
        if current is not None and current["domain"] != "*":
            current["domain"] = current["domain"] + [k for k in item.get("add_kinds", []) if k not in current["domain"]]
    return doc


def validate_document(doc: Any, prior: dict) -> list[str]:
    """Why `doc` is not a valid, backward-compatible successor of `prior`; [] when it is."""
    if not isinstance(doc, dict):
        return ["the document is not a JSON object"]
    problems: list[str] = []
    if doc.get("format") != FORMAT:
        problems.append(f"the format is not {FORMAT}")
    new_v, old_v = VERSION.match(str(doc.get("version", ""))), VERSION.match(str(prior.get("version", "")))
    if new_v is None:
        problems.append("the version is not <major>.<minor>")
    elif old_v is not None and (int(new_v.group(1)), int(new_v.group(2))) <= (int(old_v.group(1)), int(old_v.group(2))):
        problems.append(f"the version {doc['version']} is not above the one in force, {prior['version']}")
    for section in FIXED_SECTIONS:
        if doc.get(section) != prior.get(section):
            problems.append(f"{section} changed: an evolution only adds kinds and predicates")
    kinds = doc.get("entity_kinds")
    preds = doc.get("predicates")
    if not isinstance(kinds, list) or not isinstance(preds, list):
        return problems + ["entity_kinds and predicates are lists"]
    names = []
    for item in kinds:
        kind = item.get("kind") if isinstance(item, dict) else None
        if not isinstance(kind, str) or not KIND.match(kind):
            problems.append("an entity kind is not 1 to 16 lower-case letters or '-'")
            continue
        names.append(kind)
        if not isinstance(item.get("description"), str) or len(item["description"]) > DESCRIPTION_MAX:
            problems.append(f"the kind {kind}'s description is text of at most {DESCRIPTION_MAX} characters")
        bad = [e for e in item.get("examples") or [] if not (isinstance(e, str) and ENTITY_KEY.match(e)
                                                            and e.startswith(kind + ":"))]
        if bad:
            problems.append(f"the kind {kind}'s examples are not keys of that kind")
    if len(set(names)) != len(names):
        problems.append("an entity kind is named twice")
    known = set(names)
    pnames = []
    for item in preds:
        name = item.get("predicate") if isinstance(item, dict) else None
        if not isinstance(name, str) or not PREDICATE_NAME.match(name):
            problems.append("a predicate is not 1 to 32 lower-case letters or '_'")
            continue
        pnames.append(name)
        domain, rng = item.get("domain"), item.get("range")
        if domain != "*" and (not isinstance(domain, list) or any(k not in known for k in domain)):
            problems.append(f"the predicate {name}'s domain names a kind that is not in the document")
        if not isinstance(rng, dict) or not isinstance(rng.get("scalar"), bool) or (
                rng.get("entity_kinds") != "*" and (not isinstance(rng.get("entity_kinds"), list)
                                                    or any(k not in known for k in rng["entity_kinds"]))):
            problems.append(f"the predicate {name}'s range is not entity kinds of the document and a scalar flag")
        if not isinstance(item.get("single_valued"), bool):
            problems.append(f"the predicate {name}'s single_valued is true or false")
    if len(set(pnames)) != len(pnames):
        problems.append("a predicate is named twice")
    problems += _backward_compatible(doc, prior)
    return problems


def _backward_compatible(doc: dict, prior: dict) -> list[str]:
    problems = []
    new_kinds = {k.get("kind") for k in doc["entity_kinds"] if isinstance(k, dict)}
    for item in prior.get("entity_kinds", []):
        if item["kind"] not in new_kinds:
            problems.append(f"the kind {item['kind']} was removed or renamed")
    new_preds = {p.get("predicate"): p for p in doc["predicates"] if isinstance(p, dict)}
    old_names = {p["predicate"] for p in prior.get("predicates", [])}
    for old in prior.get("predicates", []):
        new = new_preds.get(old["predicate"])
        if new is None:
            problems.append(f"the predicate {old['predicate']} was removed or renamed")
            continue
        if new.get("single_valued") != old["single_valued"]:
            problems.append(f"the predicate {old['predicate']} changed single_valued")
        if old["domain"] != "*" and new.get("domain") != "*" and not set(old["domain"]) <= set(new.get("domain") or []):
            problems.append(f"the predicate {old['predicate']} lost a domain kind")
        if old["domain"] == "*" and new.get("domain") != "*":
            problems.append(f"the predicate {old['predicate']} lost its any-kind domain")
        old_r, new_r = old["range"], new.get("range") or {}
        if old_r["scalar"] and not new_r.get("scalar"):
            problems.append(f"the predicate {old['predicate']} no longer takes a scalar")
        if old_r["entity_kinds"] == "*" and new_r.get("entity_kinds") != "*" or (
                old_r["entity_kinds"] != "*" and new_r.get("entity_kinds") != "*"
                and not set(old_r["entity_kinds"]) <= set(new_r.get("entity_kinds") or [])):
            problems.append(f"the predicate {old['predicate']} lost a range kind")
    for name, item in new_preds.items():
        if name not in old_names and item.get("single_valued") is not False:
            problems.append(f"the new predicate {name} is single-valued: kept facts could contradict")
    return problems


def proposed_version(patch: dict, prior: dict, prior_sha256: str) -> dict:
    """The version a patch makes of the document in force, checked; OntologyInvalid otherwise. Its id comes from the
    prior document's sha256 and its own, so the same patch over the same ontology is the same version."""
    if not isinstance(patch, dict):
        raise OntologyInvalid(["the patch is not a JSON object"])
    if patch.get("remove") or patch.get("rename"):
        raise OntologyInvalid(["the patch removes or renames: only additions are backward compatible"])
    if patch.get("base_sha256") not in (None, prior_sha256):
        raise OntologyInvalid(["the patch was drafted against another ontology than the one in force"])
    doc = apply_patch(prior, patch)
    problems = validate_document(doc, prior)
    if problems:
        raise OntologyInvalid(problems)
    digest = document_sha256(doc)
    return {"version_id": "ov-" + hashlib.sha256(canonical_json([prior_sha256, digest]).encode()).hexdigest()[:24],
            "version": doc["version"], "base_version": prior["version"], "base_sha256": prior_sha256,
            "document": doc, "document_sha256": digest, "patch": patch}


def propose(store: Any, patch: dict, *, actor: str, run_id: str | None = None) -> dict:
    """Validate a patch against the ontology in force and record it `proposed` (once): the version's row."""
    prior, sha, _ = in_force(store)
    version = proposed_version(patch, prior, sha)
    row, created = store.propose_ontology_version(version, actor=actor, run_id=run_id)
    return {**row, "created": created}


def apply_version(store: Any, version_id: str, *, actor: str, run_id: str | None = None) -> dict:
    """Put a proposed version in force (the store's apply_ontology_version, which says what changed)."""
    version = store.get_ontology_version(version_id)
    if version is not None:  # checked again as it would be stored: a row is never trusted to be valid
        prior = _prior_of(store, version)
        problems = validate_document(version["document"], prior) if prior is not None else []
        if prior is not None and problems:
            raise OntologyInvalid(problems)
        if document_sha256(version["document"]) != version["document_sha256"]:
            raise OntologyInvalid(["the version's document is not the one its sha256 names"])
    return store.apply_ontology_version(version_id, source_sha256(), actor=actor, run_id=run_id)


def rollback_version(store: Any, version_id: str | None = None, *, actor: str, run_id: str | None = None) -> dict:
    """Take the version in force (or `version_id`) back; the one it superseded, or the file's, is in force again."""
    if version_id is None:
        active = store.active_ontology_version()
        if active is None:
            return {"version_id": None, "changed": False, "status": "file", "restored": None}
        version_id = active["version_id"]
    return store.rollback_ontology_version(version_id, actor=actor, run_id=run_id)


def _prior_of(store: Any, version: dict) -> dict | None:
    if version["base_sha256"] == source_sha256():
        return base_document()
    for row in store.ontology_versions(500):
        if row["document_sha256"] == version["base_sha256"]:
            return row["document"]
    return None


__all__ = ["OntologyInvalid", "apply_patch", "apply_version", "base_document", "document_sha256", "in_force",
           "next_version", "propose", "proposed_version", "publish_text", "rollback_version", "validate_document"]
