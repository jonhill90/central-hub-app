"""Risk facts: computed by the engine from the changed paths of a diff, never by a model (spec 0019).

A diamond's condition names facts from schema.KNOWN_FACTS; this module turns a list of changed paths into those facts
and evaluates the condition to YES or NO. The rules are a table of data, matched case-insensitively (a checkout on a
case-insensitive file system treats `Hosts/` as `hosts/`), and deliberately wide: a false positive costs one more
judge, a false negative skips one. A path that cannot be read as a plain relative path sets every fact.
"""

from __future__ import annotations

import posixpath
import re
from dataclasses import dataclass

from .schema import KNOWN_FACTS

# fact -> (what it means, regular expressions matched against the normalised, lower-cased path)
RULES: dict[str, tuple[str, tuple[str, ...]]] = {
    "touches.hosts": ("hosts/**", (r"^hosts/",)),
    "touches.ci": (".github/**", (r"^\.github/",)),
    "touches.migrations": ("**/migrations/**, **/*.sql", (r"(^|/)migrations/", r"\.sql$")),
    "touches.secrets": (
        "any path naming secret, openbao, vault, sops, credential or auth, and .env files",
        (r"secret", r"openbao", r"vault", r"sops", r"credential", r"auth", r"(^|/)\.env($|\.)", r"\.env$"),
    ),
    "touches.foss_register": (
        "docs/standards/components.*, docs/standards/NNNN-components.*, foss-exceptions.*",
        (r"^docs/standards/(\d{4}-)?components\.", r"(^|/)foss-exceptions\."),
    ),
}
assert tuple(sorted(RULES)) == tuple(sorted(KNOWN_FACTS)), "every known fact has a rule, and only those"

_COMPILED = {fact: tuple(re.compile(p) for p in patterns) for fact, (_, patterns) in RULES.items()}


@dataclass(frozen=True)
class RiskFacts:
    touches_hosts: bool = False
    touches_ci: bool = False
    touches_migrations: bool = False
    touches_secrets: bool = False
    touches_foss_register: bool = False

    def as_facts(self) -> dict[str, bool]:
        """The facts under the names a diamond's condition uses, `touches.hosts` and so on."""
        return {"touches." + name.removeprefix("touches_"): value for name, value in self.__dict__.items()}

    @property
    def any_high_risk(self) -> bool:
        return any(self.__dict__.values())


def normalise(path: str) -> str | None:
    """A changed path as a plain relative POSIX path, lower-cased; None when it is not one (absolute, `..`, empty)."""
    if not isinstance(path, str) or not path or "\x00" in path:
        return None
    path = path.replace("\\", "/")
    if path.startswith("/") or re.match(r"^[A-Za-z]:", path):
        return None
    norm = posixpath.normpath(path)
    if norm in (".", "..") or norm.startswith("../"):
        return None
    return norm.lower()


def facts_for(paths: list[str] | tuple[str, ...]) -> RiskFacts:
    """Compute every fact from the changed paths. A path that is not plain sets every fact (fail closed)."""
    hits = dict.fromkeys(RULES, False)
    for raw in paths:
        path = normalise(raw)
        if path is None:
            return RiskFacts(*([True] * len(RULES)))
        for fact, patterns in _COMPILED.items():
            if not hits[fact] and any(p.search(path) for p in patterns):
                hits[fact] = True
    return RiskFacts(**{"touches_" + f.removeprefix("touches."): v for f, v in hits.items()})


def evaluate(condition: dict, facts: RiskFacts | dict[str, bool]) -> str:
    """A diamond's condition, `{"any": [...]}` or `{"all": [...]}`, as YES or NO. An unknown fact or a malformed
    condition raises ValueError: the validator refuses both, so reaching one here is an engine bug, not a NO."""
    values = facts.as_facts() if isinstance(facts, RiskFacts) else facts
    if not isinstance(condition, dict) or len(condition) != 1:
        raise ValueError("a condition has exactly one of 'any' or 'all'")
    ((op, names),) = condition.items()
    if op not in ("any", "all") or not isinstance(names, list) or not names:
        raise ValueError("a condition is {'any': [facts]} or {'all': [facts]}")
    unknown = [n for n in names if n not in values]
    if unknown:
        raise ValueError(f"unknown fact(s): {', '.join(map(str, unknown))}")
    result = any(values[n] for n in names) if op == "any" else all(values[n] for n in names)
    return "YES" if result else "NO"
