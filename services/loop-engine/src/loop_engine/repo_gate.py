"""A live run's repository gate (spec 0056). Standard library only.

Before spec 0056 a served live run bound no script command, so pr-review-loop's and bugfix-reproduce-loop's `repo_gate`
was BLOCKED every time and the run always escalated to a person. `RepoGate` is the opt-in path that gives it a real
verdict: `serve --repo-gate-config FILE` (or LOOP_ENGINE_REPO_GATE_CONFIG) names a JSON file the operator writes,

    {"root": "/abs/path/to/a/git/checkout", "worktree": true, "timeout_seconds": 600,
     "checks": {"repo_gate": [["python3", "-m", "pytest", "-q"], ["git", "diff", "--check"]]}}

and a live script node whose check is named there runs those commands, in order, never through a shell:

- **Fail closed, bounded.** The file is read once, at the start, and refused whole when anything is off: `root` an
  absolute folder holding `.git`; each command a non-empty list of plain strings (no NUL or line break), its program a
  bare name in ALLOWED_PROGRAMS found on PATH (no shell, no `env`, no network fetcher), `git` only with a read-only
  subcommand; at most MAX_COMMANDS per check; `timeout_seconds` 1 to TIMEOUT_MAX (one deadline for the whole check).
  Nothing a run gives (its inputs, a model's reply) ever becomes an argument: a run only chooses the revision.
- **Isolated.** With `worktree` (the default) the commands run in a new detached `git worktree` of `root` at the run's
  `head_sha` input (40 or 64 hex digits) or HEAD, removed afterwards, so a check never sees or changes the operator's
  working tree; without it they run in `root`. The environment is PATH, LANG and HOME (the worktree) only, plus the
  run's id and node: no provider key, token or other variable reaches a command.
- **Under the policy gate.** Each check is admitted by `PolicyGate.admit_tool` for the principal `loop-engine:repo-gate`,
  whose allowed tools are exactly the configured checks, so an unknown check is refused (`tool_not_allowed`).
- **A verdict and its evidence.** Every command exiting 0 is PASS; one that exits otherwise is FAIL (the later ones are
  not run); a timeout, a signal, 126 or 127, or a worktree that cannot be made is BLOCKED, never PASS. The output is a
  receipt: the revision checked, each command's argv, exit code, time, and its stdout and stderr tails (the last
  TAIL characters, redacted) with the sha256 of the whole stream, and the receipt's own sha256.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Mapping

from .checkpoint import canonical_json
from .policy_gate import PolicyGate, PolicySpec
from .providers import NodeRequest, NodeResult, redact

ENV = "LOOP_ENGINE_REPO_GATE_CONFIG"
PRINCIPAL = "loop-engine:repo-gate"
ALLOWED_PROGRAMS = frozenset({"git", "python", "python3", "pytest", "uv", "npm", "node", "make", "ruff", "go",
                              "cargo", "true", "false"})
GIT_READ_ONLY = frozenset({"diff", "status", "log", "show", "rev-parse", "ls-files", "grep", "check-ignore"})
MAX_CHECKS = 8
MAX_COMMANDS = 8
MAX_ARGS = 64
MAX_ARG = 512
TIMEOUT_DEFAULT = 600
TIMEOUT_MAX = 1800
TAIL = 4000
CHECK_NAME = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
REVISION = re.compile(r"^[0-9a-f]{40}([0-9a-f]{24})?$")


class RepoGateError(ValueError):
    """The configuration is refused; a fixed sentence that names no path or value."""


class RepoGate:
    """The configured checks, each a list of argv lists, run in a worktree of `root` (the module says how)."""

    def __init__(self, root: str, checks: Mapping[str, list[list[str]]], *, worktree: bool = True,
                 timeout_seconds: int = TIMEOUT_DEFAULT, environ: Mapping[str, str] | None = None) -> None:
        env = os.environ if environ is None else environ
        if not isinstance(root, str) or not os.path.isabs(root) or not (Path(root) / ".git").exists():
            raise RepoGateError("root is the absolute path of a git checkout")
        if type(timeout_seconds) is not int or not 1 <= timeout_seconds <= TIMEOUT_MAX:
            raise RepoGateError(f"timeout_seconds is a whole number from 1 to {TIMEOUT_MAX}")
        if not isinstance(worktree, bool):
            raise RepoGateError("worktree is true or false")
        if not isinstance(checks, Mapping) or not 1 <= len(checks) <= MAX_CHECKS:
            raise RepoGateError(f"checks names 1 to {MAX_CHECKS} checks")
        self.path = env.get("PATH", os.defpath)
        bound: dict[str, tuple[tuple[str, ...], ...]] = {}
        for name, commands in checks.items():
            if not isinstance(name, str) or not CHECK_NAME.match(name):
                raise RepoGateError("a check's name is 1 to 64 lower-case letters, digits or '_'")
            if not isinstance(commands, list) or not 1 <= len(commands) <= MAX_COMMANDS:
                raise RepoGateError(f"check {name}: 1 to {MAX_COMMANDS} commands")
            bound[name] = tuple(self._command(name, argv) for argv in commands)
        self.root = str(Path(root).resolve())
        self.checks = bound
        self.worktree = worktree
        self.timeout = timeout_seconds
        self.git = shutil.which("git", path=self.path)
        if worktree and self.git is None:
            raise RepoGateError("worktree needs git on PATH")
        self.policy = PolicySpec(principal=PRINCIPAL, allowed_tools=frozenset(bound))

    def _command(self, name: str, argv: Any) -> tuple[str, ...]:
        if (not isinstance(argv, list) or not 1 <= len(argv) <= MAX_ARGS
                or not all(isinstance(a, str) and a and len(a) <= MAX_ARG and not set(a) & {"\x00", "\n", "\r"}
                           for a in argv)):
            raise RepoGateError(f"check {name}: a command is a list of 1 to {MAX_ARGS} plain arguments")
        program = argv[0]
        if "/" in program or program not in ALLOWED_PROGRAMS:
            raise RepoGateError(f"check {name}: a program is a bare name, one of {', '.join(sorted(ALLOWED_PROGRAMS))}")
        if program == "git" and (len(argv) < 2 or argv[1] not in GIT_READ_ONLY):
            raise RepoGateError(f"check {name}: git runs only {', '.join(sorted(GIT_READ_ONLY))}")
        if shutil.which(program, path=self.path) is None:
            raise RepoGateError(f"check {name}: {program} is not on PATH")
        return tuple(argv)

    @classmethod
    def from_file(cls, path: str, environ: Mapping[str, str] | None = None) -> RepoGate:
        try:
            data = json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise RepoGateError("the repo gate's configuration cannot be read as JSON") from None
        if not isinstance(data, dict) or set(data) - {"root", "checks", "worktree", "timeout_seconds"}:
            raise RepoGateError('the configuration is {"root", "checks", "worktree"?, "timeout_seconds"?}')
        return cls(data.get("root"), data.get("checks"), worktree=data.get("worktree", True),
                   timeout_seconds=data.get("timeout_seconds", TIMEOUT_DEFAULT), environ=environ)

    @classmethod
    def from_env(cls, path: str | None = None, environ: Mapping[str, str] | None = None) -> RepoGate | None:
        """The gate the flag or LOOP_ENGINE_REPO_GATE_CONFIG names, or None when neither does."""
        env = os.environ if environ is None else environ
        chosen = path or env.get(ENV, "").strip() or None
        return None if chosen is None else cls.from_file(chosen, environ)

    def handles(self, check: str | None) -> bool:
        return check in self.checks

    def run(self, request: NodeRequest, gate: PolicyGate | None) -> NodeResult:
        """One check, as the module says: PASS, FAIL or BLOCKED with its evidence receipt."""
        check = request.check or ""
        if gate is not None:
            decision = gate.admit_tool(self.policy, check)
            if not decision.allowed:
                return NodeResult("ok", "BLOCKED", {"check": check, "error": f"the policy gate refused ({decision.reason})"})
        elif check not in self.checks:
            return NodeResult("ok", "BLOCKED", {"check": check, "error": "no command is bound to it"})
        head = request.inputs.get("head_sha")
        if head is not None and (not isinstance(head, str) or not REVISION.match(head)):
            return NodeResult("ok", "BLOCKED", {"check": check, "error": "inputs.head_sha is 40 or 64 hex digits"})
        started = time.monotonic()
        place = None
        try:
            if self.worktree:
                place = tempfile.mkdtemp(prefix="le-repo-gate-")
                made = self._git("worktree", "add", "--detach", place, head or "HEAD")
                if made.returncode != 0:
                    return NodeResult("ok", "BLOCKED", {"check": check, "error": "the worktree could not be made at "
                                                        "that revision"})
            cwd = place or self.root
            revision = self._git("rev-parse", "HEAD", cwd=cwd).stdout.decode("ascii", "replace").strip()
            commands, verdict = [], "PASS"
            for argv in self.checks[check]:
                left = self.timeout - (time.monotonic() - started)
                if left <= 0:
                    commands.append({"argv": list(argv), "exit_code": None, "error": "the check's time ran out"})
                    verdict = "BLOCKED"
                    break
                result = self._one(argv, cwd, left, request)
                commands.append(result)
                code = result["exit_code"]
                if code is None or code < 0 or code in (126, 127):
                    verdict = "BLOCKED"
                    break
                if code != 0:
                    verdict = "FAIL"
                    break
        finally:
            if place is not None:
                self._git("worktree", "remove", "--force", place)
                shutil.rmtree(place, ignore_errors=True)
        receipt = {"check": check, "revision": revision if REVISION.match(revision or "") else None,
                   "worktree": self.worktree, "commands": commands, "verdict": verdict,
                   "duration_ms": int((time.monotonic() - started) * 1000)}
        receipt["receipt_sha256"] = hashlib.sha256(canonical_json(receipt).encode("utf-8")).hexdigest()
        return NodeResult("ok", verdict, {"check": check, "repo_gate": receipt})

    def _one(self, argv: tuple[str, ...], cwd: str, timeout: float, request: NodeRequest) -> dict:
        env = {"PATH": self.path, "LANG": "C.UTF-8", "HOME": cwd, "LOOP_ENGINE_RUN_ID": request.run_id,
               "LOOP_ENGINE_NODE": request.node_id, "LOOP_ENGINE_CHECK": request.check or ""}
        started = time.monotonic()
        out = {"argv": list(argv)}
        try:
            proc = subprocess.run(list(argv), shell=False, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                  capture_output=True, timeout=timeout, check=False)
        except subprocess.TimeoutExpired as exc:
            return {**out, "exit_code": None, "error": "timed out", **_streams(exc.stdout, exc.stderr),
                    "duration_ms": int((time.monotonic() - started) * 1000)}
        except OSError as exc:
            return {**out, "exit_code": None, "error": f"cannot start the command ({exc.__class__.__name__})",
                    "duration_ms": 0}
        return {**out, "exit_code": proc.returncode, **_streams(proc.stdout, proc.stderr),
                "duration_ms": int((time.monotonic() - started) * 1000)}

    def _git(self, *args: str, cwd: str | None = None) -> subprocess.CompletedProcess:
        return subprocess.run([self.git or "git", *args], shell=False, cwd=cwd or self.root, capture_output=True,
                              stdin=subprocess.DEVNULL, timeout=120, check=False,
                              env={"PATH": self.path, "LANG": "C.UTF-8", "GIT_TERMINAL_PROMPT": "0"})


def _streams(stdout: Any, stderr: Any) -> dict:
    out = {}
    for name, data in (("stdout", stdout), ("stderr", stderr)):
        raw = data if isinstance(data, bytes) else (data or "").encode("utf-8")
        out[f"{name}_sha256"] = hashlib.sha256(raw).hexdigest()
        out[f"{name}_tail"] = redact(raw.decode("utf-8", errors="replace")[-TAIL:])
    return out


__all__ = ["ALLOWED_PROGRAMS", "ENV", "RepoGate", "RepoGateError"]
