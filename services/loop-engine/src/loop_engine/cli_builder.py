"""A worker that changes code: a CLI builder in its own git worktree (spec 0020). Standard library only.

    with CliBuilder(repo, "main", "loop/fix-123", ["my-builder", "--prompt-file", "{prompt_file}"]) as builder:
        receipt = run_graph(graph, store, Executors(builder, judges, scripts), builder, run_id="fix-123")
        if receipt["status"] == "DELIVERED":
            delivered = builder.deliver(receipt)

`open()` checks the branch name and base revision, resolves the base to a commit, and adds a new worktree for the
new branch at that commit in a fresh temporary directory. Each worker step (`execute`) writes the task, the failed
judges' findings with their `feedback_for_builder`, and any steer messages to a JSON prompt file outside the
worktree, then runs the bound command, an argument list (never a shell line), in the worktree with a timeout and an
environment holding only a few plain variables plus those allowlisted by name. `{prompt_file}` and `{worktree}` in
an argument are replaced by those paths; nothing else in it is read. The builder is also the run's diff source
(`snapshot`): every change in the worktree is staged and diffed against the base, so the judges and the risk facts
see exactly the bytes that `deliver` commits, and the sha256 of that diff is the `reviewed_diff_sha256` a judge's
PASS must name.

Fail closed: a non-zero exit, a signal, a timeout (the builder's whole process group is killed), a missing command
or an empty diff is a worker that did not finish (status crash, timeout or malformed), so the run stops FAILED and a
resume tries it again. Output is cut to its last 4,000 characters and redacted: V08's patterns and the value of
every variable passed through by name (4 characters or longer, as `providers.redact` takes them).

`deliver(receipt)` commits only for a DELIVERED receipt whose own sha256 checks out and whose
`reviewed_diff_sha256` is the sha256 of the worktree's diff now; it never pushes. A `publish` callable, when given,
is handed the commit (to push or open a pull request); it is the caller's. `close()` removes the worktree and the
prompt files, and the branch too unless a commit was delivered on it.

Across processes (spec 0023): with `worktree_root`, the worktree is `<root>/loop-builder-<key>/wt`, the key taken from
the repository and branch, so another process finds it again. Each worker step that changed something is then also
committed on the branch (a checkpoint commit naming the base in a `Loop-Engine-Base:` trailer), and `close(keep=True)`
leaves the worktree and branch in place. A builder made with `resume=True` re-attaches to that worktree when it is
still there, or checks the branch out into a fresh one when it is gone (its edits are in the checkpoint commits), and
reads the base from the trailer. `deliver` squashes the branch back onto the base (`reset --soft`), so the delivered
commit's diff is still the reviewed diff byte for byte, and a second `deliver` for the same receipt, in any process,
returns the commit already made instead of making another.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Mapping, Sequence

from .checkpoint import canonical_json
from .providers import TAIL, WORKER_INSTRUCTIONS, Artifact, NodeRequest, NodeResult, redact

# A branch is plain: letters, digits and . _ / -, never starting with '-' (no option injection), never '..', '//',
# '@{', a trailing '/' or '.', or '.lock'; `git check-ref-format --branch` checks it again.
BRANCH = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$")
BASE_REF = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$")
BASE_TRAILER = re.compile(r"^Loop-Engine-Base: ([0-9a-f]{40}|[0-9a-f]{64})$", re.MULTILINE)
ENV_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,127}$")
# The only variables a builder inherits without being named: none of them is a credential.
BASE_ENV = ("PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TZ", "TERM", "USER", "LOGNAME")
PLACEHOLDERS = ("{prompt_file}", "{worktree}")
DEFAULT_AUTHOR = ("loop-engine", "loop-engine@users.noreply.github.com")


class BuilderError(Exception):
    """A configuration or request the builder refuses, or a git step that failed. Its message holds no secret."""


@dataclass(frozen=True)
class DeliveredCommit:
    """What `deliver` made: the commit on the branch, the diff it holds, and the receipt that approved it."""

    branch: str
    commit: str
    base: str
    changed_files: tuple[str, ...]
    reviewed_diff_sha256: str
    receipt_sha256: str
    run_id: str


def _plain(pattern: re.Pattern, value: object) -> bool:
    if not isinstance(value, str) or not pattern.match(value):
        return False
    return not (".." in value or "//" in value or "@{" in value or value.endswith(("/", ".", ".lock")))


class CliBuilder:
    def __init__(
        self,
        repo: str | os.PathLike,
        base_ref: str,
        branch: str,
        command: Sequence[str],
        *,
        timeout: float = 3600.0,
        git_timeout: float = 120.0,
        env_allow: Sequence[str] = (),
        environ: Mapping[str, str] | None = None,
        workdir: str | os.PathLike | None = None,
        author: tuple[str, str] = DEFAULT_AUTHOR,
        secrets: Sequence[str] = (),
        publish: Callable[[DeliveredCommit], object] | None = None,
        worktree_root: str | os.PathLike | None = None,
        resume: bool = False,
    ) -> None:
        if not _plain(BRANCH, branch):
            raise BuilderError("branch must be a plain git branch name: letters, digits, '.', '_', '/' and '-'")
        if not _plain(BASE_REF, base_ref):
            raise BuilderError("base_ref must be a plain git revision: letters, digits, '.', '_', '/' and '-'")
        if isinstance(command, str) or not command or not all(isinstance(a, str) and a for a in command):
            raise BuilderError("the builder command must be a non-empty list of arguments, not a shell line")
        for name in env_allow:
            if not isinstance(name, str) or not ENV_NAME.match(name):
                raise BuilderError("env_allow holds variable names only")
        name, email = author
        if not all(isinstance(v, str) and v and "\n" not in v and "<" not in v and ">" not in v for v in author):
            raise BuilderError("author is a (name, email) pair of plain one-line strings")
        self.repo = str(Path(repo).resolve())
        self.base_ref = base_ref
        self.branch = branch
        self.command = tuple(command)
        self.timeout = timeout
        self.git_timeout = git_timeout
        self.author = (name, email)
        self.publish = publish
        self._workdir = None if workdir is None else str(workdir)
        self._root = None if worktree_root is None else str(Path(worktree_root).resolve())
        self.resume = resume
        # How open() found the worktree: "new", "attached" (a live worktree, spec 0023) or "checked-out" (the branch
        # checked out again into a fresh worktree).
        self.opened: str | None = None
        source = os.environ if environ is None else environ
        passed = {k: source[k] for k in (*BASE_ENV, *env_allow) if k in source}
        self._env = passed
        # Values the builder may print back: every variable passed through on request, and any given secret. As in
        # providers.redact, a value under 4 characters is not one: no credential is that short, and removing every
        # '1' or 'on' from the output would garble it. Such a value is passed, but never redacted.
        self._secrets = tuple(v for v in (*(source.get(k, "") for k in env_allow), *secrets) if v and len(v) >= 4)
        self.base: str | None = None
        self.worktree: str | None = None
        self._scratch: str | None = None
        self.delivered: DeliveredCommit | None = None

    def __repr__(self) -> str:
        return f"CliBuilder(branch={self.branch!r}, base={self.base_ref!r}, worktree={self.worktree!r})"

    def redaction_values(self) -> tuple[str, ...]:
        """What the engine must keep out of checkpoints and receipts: the values passed to the builder by name."""
        return self._secrets

    # --- the worktree ------------------------------------------------------------------------------------------------

    @property
    def persistent(self) -> bool:
        """Whether the worktree outlives the process (a `worktree_root` was given, spec 0023)."""
        return self._root is not None

    def open(self) -> CliBuilder:
        if self.worktree is not None:
            return self
        check = self._git_in(self.repo, "check-ref-format", "--branch", self.branch, check=False)
        if check.returncode != 0:
            raise BuilderError("branch is not a valid git branch name")
        if self._root is not None:
            return self._open_persistent()
        self.base = self._resolve_base()
        if self._branch_exists():
            raise BuilderError("the branch already exists; a builder starts a new one")
        self._scratch = tempfile.mkdtemp(prefix="loop-builder-", dir=self._workdir)
        worktree = os.path.join(self._scratch, "wt")
        try:
            self._git_in(self.repo, "worktree", "add", "--quiet", "-b", self.branch, "--", worktree, self.base)
        except BaseException:
            shutil.rmtree(self._scratch, ignore_errors=True)
            self._scratch = None
            raise
        self.worktree = worktree
        self.opened = "new"
        return self

    def _resolve_base(self) -> str:
        resolved = self._git_in(
            self.repo,
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            f"{self.base_ref}^{{commit}}",
            check=False,
        )
        if resolved.returncode != 0:
            raise BuilderError("base_ref does not name a commit in the repository")
        return resolved.stdout.decode().strip()

    def _branch_exists(self) -> bool:
        found = self._git_in(self.repo, "show-ref", "--verify", "--quiet", f"refs/heads/{self.branch}", check=False)
        return found.returncode == 0

    def _open_persistent(self) -> CliBuilder:
        """The worktree under `worktree_root`: new for a new run; for a resumed one, the live worktree again, or the
        branch (with its checkpoint commits) checked out into a fresh one."""
        key = hashlib.sha256(f"{self.repo}\0{self.branch}".encode("utf-8")).hexdigest()[:16]
        scratch = os.path.join(self._root, f"loop-builder-{key}")  # type: ignore[arg-type]
        worktree = os.path.join(scratch, "wt")
        self._git_in(self.repo, "worktree", "prune", check=False)  # forget worktrees whose folder is gone
        if not self._branch_exists():
            if self.resume and os.path.exists(worktree):
                raise BuilderError("the worktree's folder is there but its branch is not; nothing re-attached")
            self.base = self._resolve_base()
            if os.path.exists(worktree):
                raise BuilderError("the worktree's folder already exists; a builder starts a new one")
            os.makedirs(scratch, mode=0o700, exist_ok=True)
            self._git_in(self.repo, "worktree", "add", "--quiet", "-b", self.branch, "--", worktree, self.base)
            self.worktree, self._scratch, self.opened = worktree, scratch, "new"
            return self
        if not self.resume:
            raise BuilderError("the branch already exists; a builder starts a new one (resume to re-attach)")
        held = self._worktree_of_branch()
        if held is not None and os.path.realpath(held) != os.path.realpath(worktree):
            raise BuilderError("the branch is checked out in another worktree; nothing re-attached")
        self.base = self._recorded_base()
        os.makedirs(scratch, mode=0o700, exist_ok=True)
        if held is None:
            if os.path.exists(worktree):
                raise BuilderError("a folder git does not know is in the worktree's place; remove it, then resume")
            self._git_in(self.repo, "worktree", "add", "--quiet", "--", worktree, self.branch)
            self.opened = "checked-out"
        else:
            self.opened = "attached"
        self.worktree, self._scratch = worktree, scratch
        return self

    def _worktree_of_branch(self) -> str | None:
        listing = self._git_in(self.repo, "worktree", "list", "--porcelain", "-z").stdout.decode("utf-8", "replace")
        path = None
        for field in listing.split("\0"):
            if field.startswith("worktree "):
                path = field[len("worktree ") :]
            elif field == f"branch refs/heads/{self.branch}":
                return path
        return None

    def _recorded_base(self) -> str:
        """The base a resumed branch was started from: the newest checkpoint commit's trailer, or, before the first
        checkpoint, `base_ref` when the branch still points at it. It must be an ancestor of the branch."""
        tip = self._git_in(self.repo, "rev-parse", "--verify", f"refs/heads/{self.branch}^{{commit}}")
        tip_sha = tip.stdout.decode().strip()
        found = self._git_in(
            self.repo, "log", "-1", "-E", "--grep=^Loop-Engine-Base: [0-9a-f]+$", "--format=%B", tip_sha, "--"
        ).stdout.decode("utf-8", "replace")
        match = BASE_TRAILER.search(found)
        if match is None:
            base = self._resolve_base()
            if base != tip_sha:
                raise BuilderError("the branch names no base and has moved from base_ref; nothing re-attached")
            return base
        base = match.group(1)
        ancestor = self._git_in(self.repo, "merge-base", "--is-ancestor", base, tip_sha, check=False)
        if ancestor.returncode != 0:
            raise BuilderError("the branch's recorded base is not one of its ancestors; nothing re-attached")
        return base

    def close(self, keep: bool = False) -> None:
        """Remove the worktree and the prompt files; delete the branch unless a commit was delivered on it. With
        `keep` and a `worktree_root`, leave both for a resume in another process (spec 0023)."""
        if keep and self._root is not None:
            self.worktree = self._scratch = None
            return
        if self.worktree is not None:
            self._git_in(self.repo, "worktree", "remove", "--force", "--", self.worktree, check=False)
            self._git_in(self.repo, "worktree", "prune", check=False)
            if self.delivered is None:
                self._git_in(self.repo, "branch", "-D", "--", self.branch, check=False)
            self.worktree = None
        if self._scratch is not None:
            shutil.rmtree(self._scratch, ignore_errors=True)
            self._scratch = None

    def __enter__(self) -> CliBuilder:
        return self.open()

    def __exit__(self, *exc: object) -> None:
        self.close()

    # --- a worker step -----------------------------------------------------------------------------------------------

    def execute(self, request: NodeRequest) -> NodeResult:
        if request.kind != "worker":
            return NodeResult("crash", "BLOCKED", {"error": f"the CLI builder cannot run a {request.kind} node"})
        if self.worktree is None or self._scratch is None:
            return NodeResult("crash", None, {"error": "the builder's worktree is not open"})
        prompt = os.path.join(self._scratch, f"prompt-{request.node_id}-{request.round_num}.json")
        brief = {
            "instructions": WORKER_INSTRUCTIONS,
            "run_id": request.run_id,
            "node": request.node_id,
            "description": request.description,
            "round": request.round_num,
            "task": dict(request.inputs),
            "feedback": list(request.feedback),
            "feedback_for_builder": [
                f.get("feedback_for_builder", "") for f in request.feedback if isinstance(f, dict)
            ],
            "steer": list(request.steer),
        }
        with open(prompt, "w", encoding="utf-8") as f:
            json.dump(brief, f, ensure_ascii=False, indent=2, sort_keys=True)
        argv = [self._fill(a, prompt) for a in self.command]
        env = {
            **self._env,
            "LOOP_ENGINE_RUN_ID": request.run_id,
            "LOOP_ENGINE_NODE": request.node_id,
            "LOOP_ENGINE_ROUND": str(request.round_num),
            "LOOP_ENGINE_PROMPT_FILE": prompt,
            "GIT_TERMINAL_PROMPT": "0",
        }
        try:
            proc = subprocess.Popen(
                argv,
                shell=False,
                cwd=self.worktree,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
            )
        except OSError as exc:
            return NodeResult("crash", None, {"error": f"cannot start the builder ({exc.__class__.__name__})"})
        try:
            stdout, stderr = proc.communicate(timeout=self.timeout)
        except subprocess.TimeoutExpired:
            _kill_group(proc)
            stdout, stderr = proc.communicate()
            out = self._output(None, stdout, stderr)
            return NodeResult("timeout", None, {**out, "error": f"the builder ran past {self.timeout:g} seconds"})
        out = self._output(proc.returncode, stdout, stderr)
        if proc.returncode != 0:
            return NodeResult("crash", None, {**out, "error": f"the builder exited {proc.returncode}"})
        try:
            artifact = self.snapshot()
        except BuilderError as exc:
            return NodeResult("crash", None, {**out, "error": str(exc)})
        if not artifact.content:
            return NodeResult("malformed", None, {**out, "error": "the builder changed nothing"})
        if self._root is not None:
            try:
                self._checkpoint(request)
            except BuilderError as exc:
                return NodeResult("crash", None, {**out, "error": str(exc)})
        return NodeResult("ok", None, {**out, "changed_files": list(artifact.paths)})

    def _checkpoint(self, request: NodeRequest) -> None:
        """Commit the staged change on the branch, so a fresh worktree of it holds this round's edits (spec 0023)."""
        same = self._git_in(self.worktree or self.repo, "diff", "--cached", "--quiet", "HEAD", "--", check=False)
        if same.returncode == 0:
            return
        self._commit(
            f"loop-engine: checkpoint, run {request.run_id} {request.node_id} round {request.round_num}\n\n"
            f"Loop-Engine-Base: {self.base}\n"
        )

    def _fill(self, arg: str, prompt: str) -> str:
        return arg.replace("{prompt_file}", prompt).replace("{worktree}", self.worktree or "")

    def _output(self, code: int | None, stdout: bytes | None, stderr: bytes | None) -> dict:
        return {"exit_code": code, "stdout_tail": self._tail(stdout), "stderr_tail": self._tail(stderr)}

    def _tail(self, data: bytes | None) -> str:
        text = (data or b"").decode("utf-8", errors="replace")
        return redact(text[-TAIL:], self._secrets)

    # --- the change under review -------------------------------------------------------------------------------------

    def snapshot(self) -> Artifact:
        """Stage every change in the worktree and return its diff against the base: the bytes the judges review."""
        if self.worktree is None or self.base is None:
            raise BuilderError("the builder's worktree is not open")
        self._git("add", "--all", "--", ".")
        names = self._git("diff", "--cached", "--no-ext-diff", "--no-renames", "--name-only", "-z", self.base, "--")
        content = self._git(
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-renames",
            "--no-color",
            "--binary",
            "--full-index",
            self.base,
            "--",
        )
        paths = tuple(p.decode("utf-8", errors="surrogateescape") for p in names.split(b"\0") if p)
        return Artifact(paths, content)

    def deliver(self, receipt: dict) -> DeliveredCommit:
        """Commit the reviewed change on the branch, after checking the receipt and that the change is the one
        reviewed. Never pushes; `publish`, when given, gets the commit."""
        if self.delivered is not None:
            return self.delivered
        if not isinstance(receipt, dict) or receipt.get("status") != "DELIVERED":
            raise BuilderError("only a DELIVERED receipt is committed")
        claimed = receipt.get("receipt_sha256")
        body = {k: v for k, v in receipt.items() if k != "receipt_sha256"}
        if claimed != hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest():
            raise BuilderError("the receipt's sha256 does not match its contents")
        if self.worktree is None or self.base is None:
            raise BuilderError("the builder's worktree is not open")
        self.delivered = self._delivered_before(receipt)
        if self.delivered is None:
            artifact = self.snapshot()
            if not artifact.content or artifact.sha256 != receipt.get("reviewed_diff_sha256"):
                raise BuilderError("the change in the worktree is not the one the judges reviewed; nothing committed")
            # One commit on the base holds the whole reviewed change, checkpoint commits or not (the index keeps it).
            if self._git("rev-parse", "--verify", "HEAD").decode().strip() != self.base:
                self._git("reset", "--soft", "--quiet", self.base)
            self._commit(
                f"loop-engine: {receipt.get('graph')} run {receipt.get('run_id')}\n\n"
                f"Reviewed-Diff-SHA256: {artifact.sha256}\n"
                f"Receipt-SHA256: {claimed}\n"
                f"Loop-Engine-Base: {self.base}\n"
            )
            self.delivered = DeliveredCommit(
                branch=self.branch,
                commit=self._git("rev-parse", "--verify", "HEAD").decode().strip(),
                base=self.base,
                changed_files=artifact.paths,
                reviewed_diff_sha256=artifact.sha256,
                receipt_sha256=str(claimed),
                run_id=str(receipt.get("run_id")),
            )
        if self.publish is not None:
            self.publish(self.delivered)
        return self.delivered

    def _delivered_before(self, receipt: dict) -> DeliveredCommit | None:
        """The commit an earlier `deliver` of this receipt made (another process, say), checked again: the branch's
        tip, one commit on the base, naming both hashes, its diff the reviewed one. None when there is none."""
        head = self._git("rev-parse", "--verify", "HEAD").decode().strip()
        if head == self.base:
            return None
        message = self._git("log", "-1", "--format=%B", head, "--").decode("utf-8", "replace")
        reviewed, claimed = receipt.get("reviewed_diff_sha256"), receipt.get("receipt_sha256")
        if f"Receipt-SHA256: {claimed}" not in message.splitlines():
            return None
        parent = self._git_in(self.worktree or self.repo, "rev-parse", "--verify", "--quiet", f"{head}^", check=False)
        if parent.stdout.decode().strip() != self.base:
            raise BuilderError("the branch's delivered commit is not on the base; nothing committed")
        diff = self._git(
            "diff", "--no-ext-diff", "--no-renames", "--no-color", "--binary", "--full-index", self.base, head, "--"
        )
        if hashlib.sha256(diff).hexdigest() != reviewed:
            raise BuilderError("the branch's delivered commit is not the reviewed change; nothing committed")
        names = self._git("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", self.base, head, "--")
        return DeliveredCommit(
            branch=self.branch,
            commit=head,
            base=self.base or "",
            changed_files=tuple(p.decode("utf-8", errors="surrogateescape") for p in names.split(b"\0") if p),
            reviewed_diff_sha256=str(reviewed),
            receipt_sha256=str(claimed),
            run_id=str(receipt.get("run_id")),
        )

    def _commit(self, message: str) -> None:
        name, email = self.author
        env = {
            "GIT_AUTHOR_NAME": name,
            "GIT_AUTHOR_EMAIL": email,
            "GIT_COMMITTER_NAME": name,
            "GIT_COMMITTER_EMAIL": email,
        }
        # No hook runs (the builder could have written one) and no signing key is asked for.
        self._git(
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--quiet",
            "--no-verify",
            "--file",
            "-",
            extra_env=env,
            stdin=message.encode("utf-8"),
        )

    # --- git ---------------------------------------------------------------------------------------------------------

    def _git(self, *args: str, extra_env: Mapping[str, str] | None = None, stdin: bytes | None = None) -> bytes:
        return self._git_in(self.worktree or self.repo, *args, extra_env=extra_env, stdin=stdin).stdout

    def _git_in(
        self,
        cwd: str,
        *args: str,
        check: bool = True,
        extra_env: Mapping[str, str] | None = None,
        stdin: bytes | None = None,
    ) -> subprocess.CompletedProcess:
        env = {**self._env, "GIT_TERMINAL_PROMPT": "0", **(extra_env or {})}
        try:
            proc = subprocess.run(
                ["git", "-C", cwd, *args],
                shell=False,
                env={k: v for k, v in env.items() if k in BASE_ENV or k.startswith("GIT_")},
                input=stdin,
                stdin=None if stdin is not None else subprocess.DEVNULL,
                capture_output=True,
                timeout=self.git_timeout,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise BuilderError(f"git {_verb(args)} could not run ({exc.__class__.__name__})") from None
        if check and proc.returncode != 0:
            raise BuilderError(f"git {_verb(args)} failed with exit {proc.returncode}")
        return proc


def _verb(args: Sequence[str]) -> str:
    return next((a for a in args if not a.startswith("-") and "=" not in a), "?")


def _kill_group(proc: subprocess.Popen) -> None:
    """Kill the builder and everything it started (it leads its own session)."""
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        proc.kill()
