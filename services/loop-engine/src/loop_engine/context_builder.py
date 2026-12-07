"""The context a model is given with an agent's prompt (spec 0044). Standard library only, deterministic.

`build_context(agent, topic, facts)` assembles, for one /chat turn or one live run's step, a bounded bundle of:

 1. the agent's **verified skills**: each skill the agent names that is in the pinned skills catalog
    (`skills_catalog.json`, marketplace.py), with its category, its summary and where its SKILL.md is pinned (path,
    commit, sha256), so the model is told what the skill is for rather than only its name. A skill the catalog does
    not have is listed as unverified, with nothing said for it;
 2. the most relevant **runtime facts** (runtime_facts.py, the same rows graph_analyze reads): only active facts, each
    scored by the topic's words it shares (subject, predicate and object) and by its trust grade, the agent's own facts
    (`agent:<id>`) always in; the highest first, ties by fact id, each with its grade and evidence (redacted);
 3. a compact summary of the **ontology** (ontology.py, version 2.0): its entity kinds and predicates;
 4. (spec 0046) the **connectors bound to the agent** (its `connector_ids`, saved on /connect): each one's name, kind,
    access mode, last probe status and the actions loop-engine can run on it (connector_exec.py), read-only ones
    only; a write is said to wait for a person. Never its endpoint, its key's reference or the key.

Each section has its own cap and the whole bundle CONTEXT_MAX characters; a cut is said in the text and in `truncated`.
The same agent, topic and facts give the same text. `meta` is what the caller keeps beside the reply (a chat message's
metadata, a harness job's context_json) as proof of what was injected: the skill slugs, how many skills and facts, the
fact ids and the ontology's version. No fact or skill is invented: a missing store, or one that cannot be read, injects
no fact and says so.
"""

from __future__ import annotations

import contextlib
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Mapping

from .marketplace import catalog
from .ontology import ENTITY_KINDS, FORMAT as ONTOLOGY_FORMAT, PREDICATES, VERSION as ONTOLOGY_VERSION
from .providers import redact

CONTEXT_MAX = 8000
SKILLS_MAX = 8
SKILL_LINE_MAX = 400
FACTS_MAX = 8
FACT_LINE_MAX = 300
ONTOLOGY_MAX = 1400
CONNECTORS_MAX = 8
CONNECTOR_LINE_MAX = 300
TOPIC_WORDS_MAX = 64
GRADE_WEIGHT = {"measured_live": 4, "sourced": 3, "inferred": 2, "not_tested": 1}
_WORD = re.compile(r"[a-z0-9][a-z0-9._-]{2,}")
_STOP = frozenset({
    "the", "and", "for", "with", "that", "this", "what", "which", "from", "into", "have", "has", "are", "was", "were",
    "you", "your", "our", "can", "will", "not", "but", "all", "any", "how", "why", "who", "when", "where", "there",
    "their", "them", "then", "than", "about", "please", "should", "would", "could", "does", "did", "its", "it's",
})


@dataclass(frozen=True)
class ContextBundle:
    text: str
    meta: dict = field(default_factory=dict)


def _words(text: str) -> set[str]:
    return {w.strip("._-") for w in _WORD.findall(text.lower())} - _STOP


def _cut(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def skill_slug(name: Any) -> str | None:
    """A skill as an agent names it (`git-worktree` or `skill:git-worktree`) as the catalog's slug."""
    if not isinstance(name, str):
        return None
    slug = name.split(":", 1)[1] if name.startswith("skill:") else name
    return slug.strip() or None


def _skills(agent: Mapping[str, Any]) -> tuple[list[str], list[str], list[str]]:
    """(lines, verified slugs injected, unverified names)."""
    data = catalog()
    by_slug = {s["slug"]: s for s in data["skills"]}
    lines, verified, unverified = [], [], []
    for name in agent.get("skills") or []:
        slug = skill_slug(name)
        skill = by_slug.get(slug) if slug else None
        if skill is None:
            unverified.append(str(name)[:64])
            continue
        if slug in verified or len(verified) >= SKILLS_MAX:
            continue
        verified.append(slug)
        pin = f"{data['source_repo']}@{data['pinned_ref']}"
        lines.append(_cut(f"- {skill['name']} ({skill['category']}): {skill['description']} "
                          f"[SKILL.md {skill['path']} at {pin}, sha256 {skill['sha256'][:12]}]", SKILL_LINE_MAX))
    return lines, verified, unverified


def _score(fact: Mapping[str, Any], words: set[str], own: str) -> int:
    shared = len(words & _words(f"{fact['subject']} {fact['predicate']} {fact['object']}"))
    if not shared and fact["subject"] != own and fact["object"] != own:
        return 0
    return shared * 10 + GRADE_WEIGHT.get(fact.get("trust_grade"), 0) + (5 if own in (fact["subject"], fact["object"]) else 0)


def pick_facts(facts: Iterable[Mapping[str, Any]], topic: str, agent_id: str, limit: int = FACTS_MAX) -> list[dict]:
    """The `limit` active facts most relevant to the topic and the agent, highest score first, ties by fact id."""
    words, own = set(sorted(_words(topic))[:TOPIC_WORDS_MAX]), f"agent:{agent_id}"
    scored = [(s, f) for f in facts if f.get("active", True) and (s := _score(f, words, own)) > 0]
    scored.sort(key=lambda t: (-t[0], t[1]["fact_id"]))
    return [dict(f) for _, f in scored[:limit]]


def _fact_line(fact: Mapping[str, Any]) -> str:
    evidence = redact(f"{fact.get('evidence_kind', '?')}: {fact.get('evidence_ref', '?')}")
    return _cut(redact(f"- {fact['subject']} {fact['predicate']} {fact['object']}") + f" [{fact.get('trust_grade')};"
                f" {evidence}]", FACT_LINE_MAX)


def ontology_summary() -> str:
    kinds = ", ".join(k["kind"] for k in ENTITY_KINDS)
    preds = ", ".join(p["predicate"] + ("*" if p.get("single_valued") else "") for p in PREDICATES)
    return _cut(f"Ontology v{ONTOLOGY_VERSION} ({ONTOLOGY_FORMAT}). An entity is <kind>:<slug>; kinds: {kinds}. "
                f"Predicates (* holds one value at a time): {preds}.", ONTOLOGY_MAX)


def bound_connectors(store: Any, agent: Mapping[str, Any]) -> list[dict]:
    """Spec 0046: the saved connectors the agent names, in its order; an id no longer saved is left out (the store
    refuses to delete a bound one, so only a row changed around it can be missing)."""
    ids = [i for i in agent.get("connector_ids") or [] if isinstance(i, str)]
    if not ids:
        return []
    saved = {c["id"]: c for c in store.list_connectors()}
    return [saved[i] for i in ids if i in saved]


def _connector_line(c: Mapping[str, Any]) -> str:
    from .connector_exec import read_actions, write_actions  # the catalog lives with the executor

    reads, writes = read_actions(c.get("kind", "")), write_actions(c.get("kind", ""))
    state = "switched off: not to be used" if not c.get("enabled", True) else str(c.get("status", "not_tested")).replace("_", " ")
    can = f"actions {', '.join(reads)}" if reads else "no actions yet (a probe only)"
    if writes:
        can += f"; writes ({', '.join(writes)}) are queued for a person's approval and run only once approved"
    return _cut(redact(f"- {c.get('name', c.get('id'))} ({c.get('id')}): {c.get('kind')}, {c.get('access_mode')},"
                       f" {state}; {can}"), CONNECTOR_LINE_MAX)


def read_facts(facts_factory: Callable[[], Any] | None) -> tuple[list[dict], str | None]:
    """Every runtime fact the store answers (graph_analyze's input), or ([], why not)."""
    if facts_factory is None:
        return [], "no runtime facts store"
    try:
        with contextlib.closing(facts_factory()) as store:
            return store.all_facts(), None
    except Exception as exc:  # noqa: BLE001 - a context without facts is still a context; the reason is kept
        return [], f"the runtime facts could not be read ({exc.__class__.__name__})"


def build_context(agent: Mapping[str, Any], topic: str, facts_factory: Callable[[], Any] | None = None,
                  *, facts: list[dict] | None = None, connectors: list[dict] | None = None) -> ContextBundle:
    """The bundle for `agent` and `topic` (the prompt, or a step's brief); `facts` instead of a store in tests.
    `connectors` is `bound_connectors(store, agent)` (spec 0046), None when the caller read none."""
    skill_lines, verified, unverified = _skills(agent)
    why_no_facts = None
    if facts is None:
        facts, why_no_facts = read_facts(facts_factory)
    picked = pick_facts(facts, topic, str(agent.get("agent_id", "")))
    parts = ["## Injected context (Central Hub, spec 0044)"]
    parts.append("### Skills (verified against the pinned skills catalog)")
    parts += skill_lines or ["- none of the agent's skills is in the pinned catalog"]
    if unverified:
        parts.append("Unverified (not in the catalog, nothing injected): " + ", ".join(unverified[:SKILLS_MAX]))
    parts.append("### Facts (runtime knowledge graph, most relevant first)")
    if picked:
        parts += [_fact_line(f) for f in picked]
    else:
        parts.append(f"- none relevant{'' if why_no_facts is None else f' ({why_no_facts})'}")
    parts.append("### Connectors bound to this agent (spec 0046; run through loop-engine, never called directly)")
    shown = (connectors or [])[:CONNECTORS_MAX]
    parts += [_connector_line(c) for c in shown] or ["- none bound"]
    parts.append("### Ontology")
    parts.append(ontology_summary())
    text = "\n".join(parts)
    truncated = len(text) > CONTEXT_MAX
    if truncated:
        text = text[: CONTEXT_MAX - 40].rstrip() + "\n[context cut at its character cap]"
    meta = {
        "skills": verified, "skills_injected": len(verified), "skills_unverified": len(unverified),
        "facts_injected": len(picked), "fact_ids": [f["fact_id"] for f in picked],
        "ontology_version": ONTOLOGY_VERSION, "chars": len(text), "truncated": truncated,
        "connectors": [c.get("id") for c in shown], "connectors_injected": len(shown),
    }
    return ContextBundle(text, meta)


def context_summary(meta: Mapping[str, Any] | None) -> dict | None:
    """What a chat answer and its message keep of `meta`: the four keys the page shows."""
    if not isinstance(meta, Mapping):
        return None
    return {"skills_injected": int(meta.get("skills_injected", 0)), "facts_injected": int(meta.get("facts_injected", 0)),
            "ontology_version": str(meta.get("ontology_version", ONTOLOGY_VERSION)),
            "skills": [s for s in meta.get("skills", []) if isinstance(s, str)][:SKILLS_MAX]}
