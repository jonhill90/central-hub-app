"""Closed delivery manifest. Changes to executable plans require independent review."""
import hashlib
import json
import re
from pathlib import Path

PLAN = "50e0f006adb9658bec6a9ef82067b217eb3232da6038eb64025a1916bc894ef3"
ZONE = "b9b62659afd7952f9e97e44e1794666bdc6fabd48c0de6459ea8e0fe933527ab"
SCHEMA = json.loads(Path(__file__).with_name("delivery_queue.schema.json").read_text())


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, allow_nan=False).encode()).hexdigest()


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def hostname(name):
    label, _, zone = name.partition(".")
    require(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
            and hashlib.sha256(zone.encode()).hexdigest() == ZONE, "private DNS")


def validate(value, rule=SCHEMA):
    """Implement only the keywords used by this checked-in schema."""
    if "$ref" in rule:
        rule = SCHEMA["$defs"][rule["$ref"].split("/")[-1]]
    if "const" in rule:
        require(digest(value) == digest(rule["const"]), "constant")
    if "enum" in rule:
        require(value in rule["enum"], "enum")
    kind = rule.get("type")
    if kind:
        require(type(value) is {"array": list, "object": dict, "string": str}[kind], "type")
    if kind == "object":
        props = rule["properties"]
        require(set(rule["required"]) <= value.keys() <= props.keys(), "fields")
        for k, v in value.items():
            validate(v, props[k])
    if kind == "array":
        require(rule.get("minItems", 0) <= len(value) <= rule.get("maxItems", len(value)), "length")
        for item in value:
            validate(item, rule["items"])
    if "pattern" in rule:
        require(re.search(rule["pattern"], value), "pattern")


def lint(queue):
    validate(queue)
    seen, systems = set(), []
    for w, count in zip(queue["waves"], (5, 8, 5, 4, 5, 2)):
        require(w["builder"] != w["reviewer"], "family")
        require(set(w["depends_on"]) <= seen and w["wave_id"] not in seen, "DAG")
        seen.add(w["wave_id"])
        require(len(w["systems"]) == count, "coverage")
        systems.extend(w["systems"])
    require(len(set(systems)) == 29, "duplicate system")
    # Exact allowlist also excludes substituted endpoints, IP literals and inline credentials.
    require(digest(queue) == PLAN, "unapproved queue")
