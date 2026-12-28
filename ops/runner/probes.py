"""Evaluate raw observer responses locally. Missing or mistyped fields invalidate evidence."""
import json
import re

from .lint import require


def count(n):
    require(type(n) is int and n >= 0, "count")
    return n


def array(items):
    require(isinstance(items, list), "list")
    return items


def predicate(req, d, nonce):
    if req.startswith("$PG "):
        return count(d) == 1
    require(isinstance(d, dict) and d and not d.get("error"), "payload")
    if req.endswith("/status"):
        require(d["measured"] is True, "measurement")
        return sum(count(d["by_id"][k]["workers_online"]) > 0
                   for k in ("antigravity", "codex", "claude-code")) >= 2
    if req.endswith(("/packs", "/box-score")):
        items = array(d["packs" if req.endswith("/packs") else "buckets"])
        require(count(d["count"]) == len(items), "inconsistent count")
        return bool(items)
    if req.startswith("ssh $JUMP"):
        require(array(d["items"]), "jobs")
        latest = {}
        for job in d["items"]:
            meta = job["metadata"]
            match = re.match(r"(facts-db-refresh|name-check|login-probe)-", meta["name"])
            if match and meta["creationTimestamp"] > latest.get(match[1], ("",))[0]:
                latest[match[1]] = (meta["creationTimestamp"], job["status"])
        return len(latest) == 3 and all(
            any(c["type"] == "Complete" and c["status"] == "True"
                for c in status.get("conditions", [])) for _, status in latest.values())
    if "/timings/" in req:
        return all([count(d["measured_spans"]) >= 4, count(d["open_spans"]) == 0])
    if req.endswith("/preferences"):
        return all([count(d["total"]) >= 5, count(d["compiled_slice_bytes"]) <= 2048,
                    count(d["stale_count"]) == 0])
    if "decision_cards_list" in req:
        require(d["available"] is True and type(d["ok"]) is bool, "availability")
        return d["ok"]
    if req.startswith("cd "):
        def control(node):
            if isinstance(node, dict):
                return (node.get("title") == "control: signed in" and node.get("ok") is True
                        or any(map(control, node.values())))
            return isinstance(node, list) and any(map(control, node))
        s = d["stats"]
        require(count(s["expected"]) + count(s["unexpected"]) >= 3 and control(d), "control")
        return count(s["skipped"]) == s["unexpected"] == 0
    if req.startswith("ssh $VPS"):
        require(d["control"] == "1" and isinstance(d["restored"], str), "drill")
        return d["restored"] == nonce
    require(d["ok"] is True, "MCP")
    if "memory_search" in req:
        return "stored:" + nonce in json.dumps(d["result"])
    require("rag_search" in req and type(d["result"]["vector_search_ok"]) is bool, "vector")
    return d["result"]["vector_search_ok"]


def evaluate(probe, response, nonce):
    try:
        require(response["status"] == 200 and nonce, "transport")
        data = json.loads(response["body"])
        return "GREEN" if predicate(probe["req"], data, nonce) else "RED"
    except (LookupError, TypeError, ValueError, OSError, RecursionError):
        return "INVALID"
