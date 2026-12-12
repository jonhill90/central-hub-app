"""Seam 3b (spec 0082): the canonical glossary guard every stateless client can call before it writes.

`GLOSSARY_PAIRS` mirrors the "Instead of" column of `docs/glossary.md` (ISO 10241-1 preferred and deprecated terms;
`tests/test_synergy.py` fails when the two drift). `PLAIN_ENGINEERING_BLOCKLIST` adds the role-playing-game words the
platform's plain-engineering naming rule bans from UI, specs and docs. `lint` is deterministic: case-insensitive whole
words (an optional plural `s`/`es`), longest term first at one place, findings in text order, each with its exact
`use_instead`.

Contextual entries in the glossary (an "Instead of" form qualified with a comma, such as "agent box, for a Job") are
left to people: a word that is right in one sentence and wrong in another is not linted.

Standard library only; no store.
"""

from __future__ import annotations

import re
from functools import lru_cache
from typing import Any

GLOSSARY_SOURCE = "docs/glossary.md"
BLOCKLIST_SOURCE = "plain-engineering naming rule"
TEXT_MAX = 20_000
FINDINGS_MAX = 200
MODES = ("advisory", "strict")

# (deprecated, use_instead): docs/glossary.md's "Instead of" column, in table order.
GLOSSARY_PAIRS: tuple[tuple[str, str], ...] = (
    ("live fact", "runtime fact"),
    ("schema of facts", "ontology"),
    ("fact database", "bi-temporal fact graph"),
    ("knowledge base", "bi-temporal fact graph"),
    ("confidence", "trust grade"),
    ("confidence score", "trust grade"),
    ("workflow", "loop graph"),
    ("pipeline", "loop graph"),
    ("loop instance", "run"),
    ("the paper's loops", "operational loop"),
    ("operational graph", "operational loop"),
    ("logo", "brand mark"),
    ("monogram", "brand mark"),
    ("proof file", "receipt"),
    ("persona", "character spec"),
)

PLAIN_ENGINEERING_BLOCKLIST: tuple[tuple[str, str], ...] = (
    ("quest", "task"),
    ("side quest", "follow-up task"),
    ("dungeon master", "coordinator"),
    ("dungeon", "environment"),
    ("guild", "team"),
    ("party member", "agent"),
    ("adventurer", "agent"),
    ("spellbook", "skill catalog"),
    ("spell", "command"),
    ("loot", "output"),
    ("mana", "quota"),
    ("hit points", "health"),
    ("experience points", "usage count"),
    ("level up", "upgrade"),
    ("tavern", "chat room"),
    ("character class", "agent role"),
    ("summon", "dispatch"),
)

_ROW = re.compile(r"^\|(?P<cells>.+)\|\s*$")


def parse_glossary_markdown(text: str) -> tuple[tuple[str, str], ...]:
    """`(deprecated, use_instead)` pairs from a glossary table with Term and Instead-of columns, in table order."""
    pairs: list[tuple[str, str]] = []
    term_col = instead_col = None
    for line in text.splitlines():
        m = _ROW.match(line.strip())
        if not m:
            continue
        cells = [c.strip() for c in m.group("cells").split("|")]
        lowered = [c.lower() for c in cells]
        if "term" in lowered and "instead of" in lowered:
            term_col, instead_col = lowered.index("term"), lowered.index("instead of")
            continue
        if term_col is None or instead_col is None or set(line.strip()) <= set("|-: "):
            continue
        if len(cells) <= max(term_col, instead_col):
            continue
        term = cells[term_col]
        for form in cells[instead_col].split(";"):
            form = form.strip()
            if form and "," not in form:
                pairs.append((form, term))
    return tuple(pairs)


def catalog() -> dict[str, Any]:
    terms = [{"deprecated": d, "use_instead": u, "source": GLOSSARY_SOURCE} for d, u in GLOSSARY_PAIRS]
    terms += [{"deprecated": d, "use_instead": u, "source": BLOCKLIST_SOURCE} for d, u in PLAIN_ENGINEERING_BLOCKLIST]
    return {"terms": terms, "count": len(terms), "sources": [GLOSSARY_SOURCE, BLOCKLIST_SOURCE]}


@lru_cache(maxsize=1)
def _compiled() -> tuple[tuple[re.Pattern[str], str, str, str], ...]:
    entries = [(d, u, GLOSSARY_SOURCE) for d, u in GLOSSARY_PAIRS]
    entries += [(d, u, BLOCKLIST_SOURCE) for d, u in PLAIN_ENGINEERING_BLOCKLIST]
    entries.sort(key=lambda e: (-len(e[0]), e[0]))  # longest first, so "confidence score" wins over "confidence"
    out = []
    for deprecated, use, source in entries:
        words = [re.escape(w).replace("'", "['\u2019]") for w in deprecated.split()]
        body = r"[\s\-]+".join(words)
        out.append((re.compile(rf"(?<![A-Za-z0-9]){body}(?:s|es)?(?![A-Za-z0-9])", re.IGNORECASE), deprecated, use,
                    source))
    return tuple(out)


def lint(text: Any, mode: Any = "advisory") -> dict[str, Any]:
    if not isinstance(text, str) or len(text) > TEXT_MAX:
        raise ValueError(f"text is a string of at most {TEXT_MAX} characters")
    if mode not in MODES:
        raise ValueError(f"mode is one of {', '.join(MODES)}")
    hits: list[tuple[int, int, str, str, str]] = []
    taken: list[tuple[int, int]] = []
    for pattern, deprecated, use, source in _compiled():
        for m in pattern.finditer(text):
            s, e = m.span()
            if any(s < te and ts < e for ts, te in taken):
                continue
            taken.append((s, e))
            hits.append((s, e, deprecated, use, source))
    hits.sort()
    findings = []
    for s, e, deprecated, use, source in hits[:FINDINGS_MAX]:
        line = text.count("\n", 0, s) + 1
        column = s - (text.rfind("\n", 0, s) + 1) + 1
        findings.append({"deprecated": deprecated, "match": text[s:e], "use_instead": use, "source": source,
                         "index": s, "line": line, "column": column})
    return {"ok": not hits, "mode": mode, "blocking": mode == "strict" and bool(hits), "count": len(hits),
            "findings": findings, "truncated": len(hits) > FINDINGS_MAX}


__all__ = [
    "GLOSSARY_PAIRS",
    "MODES",
    "PLAIN_ENGINEERING_BLOCKLIST",
    "TEXT_MAX",
    "catalog",
    "lint",
    "parse_glossary_markdown",
]
