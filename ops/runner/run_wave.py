"""Deterministic controller. A trusted operator adapter owns remote effects."""
import argparse
import hashlib
import json
import os
import re
import secrets
import subprocess
from pathlib import Path

from .journal import journal
from .lint import PLAN, digest, hostname, lint, require
from .probes import evaluate

STATES = "LINT BASELINE LEASE BUILD L1 L2 MERGE DEPLOY L3 RECEIPT HANDOFF EXIT".split()
SUCCESS = {"DELIVERED", "ALREADY_LIVE"}


class Adapter:
    def __init__(self, plan=None):
        self.plan = plan
        self.command = os.environ["DELIVERY_ADAPTER"]
        require(Path(self.command).is_absolute(), "adapter path")
        self.hosts = {k: os.environ[k] for k in ("HUB_HOST", "MCP_HOST", "JUMP_HOST", "VPS_HOST")}
        require(len(set(self.hosts.values())) == 4, "distinct hosts")
        for host in self.hosts.values():
            hostname(host)

    def __call__(self, action, wave, row, **args):
        request = dict(action=action, wave=wave, context=row, hosts=self.hosts,
                       defaults=self.plan["defaults"], locks=self.plan["locks"], **args)
        result = subprocess.run([self.command], input=json.dumps(request), text=True,
                                capture_output=True, timeout=300, check=True)
        try:
            reply = json.loads(result.stdout)
            if isinstance(reply, dict):
                return reply
        except ValueError:
            pass
        raise OSError("unreadable adapter reply")


def usage(tokens):
    if type(tokens) is not int or tokens < 0 or tokens >= 120000:
        return "kill"
    return "drain" if tokens >= 100000 else "continue"


def tests(report, expected=0):
    require(type(report["collected"]) is int and report["collected"] > 0, "collected")
    require(report["skipped"] == 0, "skipped")
    require(report["exit"] == expected and report["errors"] == 0
            and report["failed"] == expected, "test outcome")


def build(row, result, diff):
    head = result["head"]
    require(re.fullmatch("[0-9a-f]{40}", head) and head not in (row["base"], row["head"]), "head")
    require(diff["deleted_tests"] == [], "deleted tests")
    for path in diff["paths"]:
        require(not path.startswith("ops/runner/"), "runner changed")
        require(path not in diff["probe_files"] and not path.startswith("services/web/e2e/live/"),
                "probe changed")
    require(set(result) == {"head"}, "builder receipt")
    row["head"] = head


def observe(call, w, row, host, wrong=False):
    raw = call("observe", w, row, host=host, wrong=wrong)
    require(raw["observer"] == "hermes" and raw["host"] == host, "observer")
    colors = [evaluate(p, r, row["nonce"]) for p, r in
              zip(w["l3"], raw["responses"], strict=True)]
    require("INVALID" not in colors, "invalid baseline")
    return colors, digest(raw)


def effect(call, w, row, state, **args):
    key = digest([row["wave"], state, row["head"]])
    found = call("lookup", w, row, key=key, state=state)
    if found["present"] is False:
        return call(state, w, row, key=key, **args)
    require(found["present"] is True, "ambiguous effect")
    return found["result"]


def advance(call, w, r):
    state = r["state"]
    if state == "LINT":
        info = call("preflight", w, r)
        require(info["resolved"] is True and all(info[k] is True for k in
                ("commands", "paths", "playbooks", "columns")), "unresolved live bindings")
        require(info["branch"].startswith(("feat/", "fix/", "test/", "chore/")), "branch")
        require(re.fullmatch("[0-9a-f]{40}", info["base"]), "base")
        r.update(base=info["base"], head=info["base"], pin=info["pin"])
    elif state == "BASELINE":
        colors, r["baseline"] = observe(call, w, r, "JUMP_HOST")
        r["red"] = [i for i, color in enumerate(colors) if color == "RED"]
        if not r["red"]:
            r.update(state="EXIT", outcome="ALREADY_LIVE")
            return
    elif state == "LEASE":
        require(effect(call, w, r, state)["acquired"] is True, "lease")
    elif state == "BUILD":
        result = effect(call, w, r, state, red=r["red"])
        diff = call("inspect", w, r, base=r["base"], head=result["head"])
        build(r, result, diff)
    elif state == "L1":
        reports = call(state, w, r)["reports"]
        require(len(reports) == len(w["l1"]), "missing commands")
        for report in reports:
            tests(report)
        r["unit"] = digest(reports)
    elif state == "L2":
        review = call(state, w, r)
        require(review["family"] == w["reviewer"] and review["approved"] is True, "review")
        for ref, expected in (("base", 1), ("head", 0)):
            report = call("edge", w, r, revision=r[ref], test=review["test"])
            require(review["test"].strip() and report["test"] ==
                    hashlib.sha256(review["test"].encode()).hexdigest(), "edge identity")
            tests(report, expected)
            review[ref] = report
        r["edge"] = digest(review)
    elif state == "MERGE":
        merged = effect(call, w, r, state)
        require(merged["head"] == r["head"] and re.fullmatch("[0-9a-f]{40}", merged["sha"]), "merge")
        r["merged"] = merged["sha"]
    elif state == "DEPLOY":
        deployed = effect(call, w, r, state)
        require(deployed["image"] == r["merged"], "image")
    elif state == "L3":
        evidence = []
        for host, wrong in (("JUMP_HOST", False), ("VPS_HOST", False), ("VPS_HOST", True)):
            colors, proof = observe(call, w, r, host, wrong)
            require(all(c == ("RED" if wrong else "GREEN") for c in colors), "live proof")
            evidence.append(proof)
        r["live"] = evidence
    elif state == "RECEIPT":
        r["receipt"] = digest([r[k] for k in ("nonce", "baseline", "unit", "edge", "merged", "live")])
        require(effect(call, w, r, state)["hash"] == r["receipt"], "forged receipt")
        r["outcome"] = "DELIVERED"
    elif state == "ROLLBACK":
        require(effect(call, w, r, state)["pin"] == r["pin"], "rollback")
        r.update(state="HANDOFF", outcome="ROLLED_BACK/PARKED")
        return
    elif state == "HANDOFF":
        try:
            saved = effect(call, w, r, state)["saved"]
        finally:
            require(effect(call, w, r, "RELEASE")["released"] is True, "release")
        require(saved is True, "handoff")
    r["state"] = STATES[STATES.index(state) + 1]


ERRORS = (ValueError, LookupError, TypeError, AttributeError, OSError, subprocess.SubprocessError)


def drive(call, wave, row, save):
    while row["state"] != "EXIT":
        state = row["state"]
        try:
            if state in ("BUILD", "L1", "L2", "MERGE", "DEPLOY", "L3") and not row.get("intent"):
                if "rotation" not in row:
                    try:
                        mode = usage(call("usage", wave, row)["tokens"])
                    except ERRORS:
                        mode = "kill"
                    if mode != "continue":
                        row["rotation"] = mode
                        row["rotations"] += 1
                        save(row)
                if "rotation" in row:
                    n = row["rotations"]
                    reply = effect(call, wave, row, f"ROTATE_{n}", mode=row["rotation"])
                    require(reply["resumed"] == row["head"], "resume")
                    require(n <= 3, "handoff cap")
                    del row["rotation"]
                    save(row)
                    continue
                if state in ("BUILD", "MERGE", "DEPLOY"):
                    # Resume by reconciling a possible effect before any new rotation.
                    row["intent"] = state
                    save(row)
            advance(call, wave, row)
            row.pop("intent", None)
        except ERRORS as exc:
            # A transport failure may hide a completed effect. Keep its key pending.
            if state in ("HANDOFF", "ROLLBACK") or (
                state not in ("BASELINE", "L3") and isinstance(exc, (OSError, subprocess.SubprocessError))
            ):
                return "PENDING_" + state
            row["failed_at"] = state
            if state in ("L1", "L2") and row["retries"] < 2 and "rotation" not in row:
                row["retries"] += 1
                row["state"] = "BUILD"
            else:
                row["outcome"] = "PARKED"
                if state == "L3" or row.get("intent") == "DEPLOY":
                    row["state"] = "ROLLBACK"
                elif state in ("LINT", "BASELINE"):
                    row["state"] = "EXIT"
                else:
                    row["state"] = "HANDOFF"
            row.pop("intent", None)
            row.pop("rotation", None)
        save(row)
    return row["outcome"]


def initial(w):
    return dict(wave=w["wave_id"], plan=PLAN, nonce=secrets.token_hex(16),
                state="LINT", rotations=0, retries=0)


def run(queue, call, path, only=None):
    lint(queue)
    results = {}
    with journal(path) as (latest, save):
        for w in queue["waves"]:
            name = w["wave_id"]
            if only and name != only:
                continue
            if any(latest.get(d, {}).get("state") != "EXIT" or latest[d]["outcome"] not in SUCCESS
                   for d in w["depends_on"]):
                results[name] = "WAITING"
                continue
            if name not in latest:
                save(initial(w))
            require(latest[name]["plan"] == PLAN, "journal plan")
            results[name] = drive(call, w, latest[name].copy(), save)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["lint", "baseline", "run"])
    parser.add_argument("--queue", type=Path, required=True)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--wave", choices=[f"W{i}" for i in range(65, 71)])
    args = parser.parse_args()
    queue = json.loads(args.queue.read_text())
    lint(queue)
    waves = [w for w in queue["waves"] if args.wave in (None, w["wave_id"])]
    if args.action == "lint" or args.dry_run:
        print("Static lint OK, 29 systems, live bindings unchecked")
        for w in waves:
            print(w["wave_id"], w["title"])
        return 0
    try:
        adapter = Adapter(queue)
    except KeyError:
        raise SystemExit("Live preflight unavailable. Configure DELIVERY_ADAPTER and the four DNS bindings.")
    if args.action == "baseline":
        failed = False
        for w in waves:
            r = initial(w)
            try:
                advance(adapter, w, r)
                print(r["wave"], *observe(adapter, w, r, "JUMP_HOST")[0])
            except ERRORS:
                print(r["wave"], "INVALID")
                failed = True
        return int(failed)
    if not os.environ.get("DELIVERY_JOURNAL"):
        raise SystemExit("Set DELIVERY_JOURNAL to a private durable file.")
    results = run(queue, adapter, Path(os.environ["DELIVERY_JOURNAL"]), args.wave)
    print(json.dumps(results))
    if set(results.values()) - SUCCESS:
        print(json.dumps(queue["human_lane"]))
        return 1
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ERRORS as error:
        raise SystemExit("Runner refused input or unavailable binding (" + type(error).__name__ + ")")
