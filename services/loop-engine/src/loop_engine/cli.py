"""loop-engine's command line. Slice 1 has one command, `validate`, which only reads the files it is given.

    python -m loop_engine validate [--validate-only] [--json] FILE...
    python -m loop_engine schema      # prints the graph JSON Schema, the source of schemas/graph.schema.json

`validate` exits 0 when every file is a valid graph, 1 when any is not (each problem printed with its code and
location), and 2 for a usage error.
"""

from __future__ import annotations

import argparse
import json
import sys

from .schema import JSON_SCHEMA
from .validator import load_file, summary, validate_graph


def _validate(path: str) -> dict:
    data, errors = load_file(path)
    errors = errors or validate_graph(data)
    result = {"file": path, "valid": not errors, "errors": [e.to_dict() for e in errors]}
    if not errors:
        result["graph"] = data["graph"]
        result["summary"] = summary(data)
    return result


def _count(n: int, word: str) -> str:
    return f"{n} {word}" + ("" if n == 1 else "s")


def _print_text(result: dict) -> None:
    if result["valid"]:
        s = result["summary"]
        words = (("nodes", "node"), ("panels", "panel"), ("edges", "edge"), ("bounded_edges", "bounded loop-back edge"))
        counts = ", ".join(_count(s[key], word) for key, word in words)
        print(f"{result['file']}: valid {result['graph']} ({counts})")
        return
    print(f"{result['file']}: invalid, {len(result['errors'])} problem(s)")
    for e in result["errors"]:
        where = e["path"]
        if e["node"] is not None:
            where += f" [node {e['node']}]"
        if e["edge"] is not None:
            where += f" [edge {e['edge']}]"
        print(f"  {e['code']} {where}: {e['message']}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="loop-engine", description="Declarative loop graphs, checked before any run.")
    commands = parser.add_subparsers(dest="command", required=True)
    validate = commands.add_parser("validate", help="statically check graph files; runs nothing, spends no tokens")
    validate.add_argument(
        "--validate-only",
        action="store_true",
        help="check and stop (the only mode in slice 1; accepted so callers can be explicit)",
    )
    validate.add_argument("--json", action="store_true", help="print one JSON document with every result")
    validate.add_argument("files", nargs="+", metavar="FILE", help="graph JSON files")
    commands.add_parser("schema", help="print the graph JSON Schema (draft 2020-12)")
    args = parser.parse_args(argv)
    # A graph file may hold any text, even a lone surrogate, and a diagnostic may name it: print it escaped, never fail.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="backslashreplace")
    if args.command == "schema":
        sys.stdout.write(json.dumps(JSON_SCHEMA, indent=2) + "\n")
        return 0

    results = [_validate(f) for f in args.files]
    valid = all(r["valid"] for r in results)
    if args.json:
        json.dump({"valid": valid, "results": results}, sys.stdout, indent=2)
        sys.stdout.write("\n")
    else:
        for r in results:
            _print_text(r)
    return 0 if valid else 1
