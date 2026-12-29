"""The subscription meta-harness's pull worker (spec 0044). Standard library only, so it runs on an agent box with
nothing but Python and acpx installed:

    python -m loop_engine worker --hub-url https://loop-engine.example --token-file ~/.config/hub/worker-token \\
        --worker-id agent-box-1 --harnesses claude-acpx,codex-acpx

It registers with loop-engine (`POST /workbench/harness/workers/register`), then polls (`POST /workbench/harness/poll`)
for a job of its harnesses. A job is run as one acpx command, from `--command-template` (default
`acpx --approve-reads {agent} exec`): the template is split into an argv once (shlex, no shell ever), `{agent}` is the
harness's agent (claude, codex, gemini) and `{harness}` its name, and no other placeholder is taken. The prompt is
never put in the command: it goes on the child's stdin only, so no other user on the box can read it from `ps` or
`/proc/<pid>/cmdline`. The child runs in `--workdir` (a new empty folder by default), with `--job-timeout` seconds.

While it runs, a background thread renews the job's lease (`POST .../jobs/<id>/heartbeat`) every quarter of the lease;
if loop-engine answers 409 (the lease was lost, or the job was cancelled) the child is stopped. The child's stdout is
the result (`POST .../jobs/<id>/complete`, `completed`); an exit code other than 0, no output, or a timeout is `failed`
with the end of its stderr, redacted. SIGTERM or SIGINT stops the worker cleanly: a running child is stopped and its
job reported failed, and the worker registers itself `offline`.

The bearer token is read from `--token-file` (never an argument or a log line), which must not be readable by group or
others. The hub URL is https, or http to loopback only, and no redirect is followed. Every log line names the job id
and the outcome, never the prompt, the result or the token.
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import ipaddress
import json
import os
import re
import shlex
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from dataclasses import dataclass
from typing import Any, Callable

from .agy_adapter import (
    _MODEL_RE as AGY_MODEL_RE,
    build_agy_invocation,
    extract_stream_json_text,
    scrub_text,
    validate_cwd,
)
from .harness_auth_broker import AUTH_HARNESSES, LOGIN_COMMANDS, run_brokered_login
from .providers import redact

HARNESSES = (
    "claude-acpx",
    "codex-acpx",
    "gemini-acpx",
    "antigravity",
    "hermes",
    "openclaw",
    "claude-code",
    "codex",
)
DEFAULT_TEMPLATE = "acpx --approve-reads {agent} exec"
WORKER_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
PLACEHOLDER = re.compile(r"\{([^{}]*)\}")
REQUEST_TIMEOUT = 30.0
RESULT_MAX = 64_000
ERROR_MAX = 1000
REGISTER_EVERY = 30.0
DEFAULT_TELEMETRY_INTERVAL = 60.0


class WorkerError(Exception):
    """A setting or answer the worker refuses; its text names no token, prompt or result."""


def agent_of(harness: str) -> str:
    return harness.rsplit("-acpx", 1)[0]


def command_for(template: str, harness: str) -> list[str]:
    """The argv for one job: the template split once, `{agent}` and `{harness}` filled in each element. The prompt is
    never in it (stdin carries it). WorkerError for any other placeholder or an empty template."""
    try:
        argv = shlex.split(template)
    except ValueError:
        raise WorkerError("--command-template cannot be split into arguments") from None
    if not argv:
        raise WorkerError("--command-template is empty")
    out = []
    for arg in argv:
        unknown = [name for name in PLACEHOLDER.findall(arg) if name not in ("agent", "harness")]
        if unknown:
            raise WorkerError("--command-template takes only the {agent} and {harness} placeholders")
        out.append(arg.replace("{agent}", agent_of(harness)).replace("{harness}", harness))
    return out


def build_harness_invocation(
    template: str,
    harness: str,
    prompt: str,
    *,
    model_hint: str | None = None,
) -> tuple[list[str], str | None]:
    """Return ``(argv, stdin_text)`` for one job with ``shell=False``.

    Backwards-compatible ``*-acpx`` harnesses and custom ``--command-template`` overrides always run
    ``command_for(template, harness)`` with the prompt on stdin. Official direct harnesses invoke
    their first-party non-interactive CLI safely.
    """
    if harness.endswith("-acpx") or template != DEFAULT_TEMPLATE:
        return command_for(template, harness), prompt

    safe_model: str | None = None
    if isinstance(model_hint, str):
        stripped = model_hint.strip()
        if stripped and not stripped.startswith("-") and AGY_MODEL_RE.fullmatch(stripped):
            safe_model = stripped

    if harness == "antigravity":
        try:
            argv, stdin_text, _ = build_agy_invocation(
                prompt=prompt,
                model=safe_model,
                stream_json=True,
            )
        except ValueError as exc:
            raise WorkerError(str(exc)) from None
        return argv, stdin_text
    if harness == "claude-code":
        argv = ["claude", "-p"]
        if safe_model:
            argv.extend(["--model", safe_model])
        return argv, prompt
    if harness == "codex":
        argv = ["codex", "exec", "--skip-git-repo-check"]
        if safe_model:
            argv.extend(["--model", safe_model])
        argv.append("-")
        return argv, prompt
    if harness == "hermes":
        argv = ["hermes", "chat", "--query-file", "-", "--oneshot", "-Q"]
        if safe_model:
            argv.extend(["--model", safe_model])
        return argv, prompt
    if harness == "openclaw":
        argv = ["openclaw", "agent", "exec", "--message-file", "-", "--no-auth-env-only"]
        if safe_model:
            argv.extend(["--model", safe_model])
        return argv, prompt
    return command_for(template, harness), prompt


def check_hub_url(url: str) -> urllib.parse.SplitResult:
    split = urllib.parse.urlsplit(url)
    if split.scheme not in ("https", "http") or not split.hostname or split.query or split.fragment or "@" in split.netloc:
        raise WorkerError("--hub-url is an https URL with a host, and no user, query or fragment")
    if split.scheme == "http":
        host = split.hostname
        try:
            loopback = ipaddress.ip_address(host).is_loopback
        except ValueError:
            loopback = host == "localhost"
        if not loopback:
            raise WorkerError("--hub-url is https; http only to loopback, so the token never crosses a network in clear")
    return split


def read_token(path: str) -> str:
    try:
        info = os.stat(path)
    except OSError:
        raise WorkerError("--token-file cannot be read") from None
    if info.st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        raise WorkerError("--token-file is readable by group or others; chmod 600 it")
    try:
        with open(path, encoding="utf-8") as handle:
            token = handle.read().strip()
    except (OSError, UnicodeDecodeError):
        raise WorkerError("--token-file cannot be read") from None
    if len(token) < 16 or any(c.isspace() for c in token):
        raise WorkerError("--token-file holds no token (16 or more characters, no space)")
    return token


@dataclass
class Answer:
    status: int
    body: dict | None


class HubClient:
    """loop-engine's worker routes over HTTP(S), the token in a header only, no redirect followed."""

    def __init__(self, hub_url: str, token: str, timeout: float = REQUEST_TIMEOUT) -> None:
        self._url = check_hub_url(hub_url)
        self._token = token
        self._timeout = timeout

    def __repr__(self) -> str:  # never the token
        return f"HubClient({self._url.scheme}://{self._url.hostname})"

    def post(self, path: str, body: dict) -> Answer:
        split = self._url
        conn_class = http.client.HTTPSConnection if split.scheme == "https" else http.client.HTTPConnection
        conn = conn_class(split.hostname, split.port, timeout=self._timeout)
        base = split.path.rstrip("/")
        data = json.dumps(body).encode("utf-8")
        try:
            conn.request("POST", base + path, body=data, headers={
                "Authorization": f"Bearer {self._token}", "Content-Type": "application/json",
                "Accept": "application/json", "User-Agent": "loop-engine-harness-worker", "Connection": "close"})
            resp = conn.getresponse()
            raw = resp.read(8 * 1024 * 1024)
        except (OSError, http.client.HTTPException) as exc:
            raise WorkerError(f"loop-engine could not be reached ({exc.__class__.__name__})") from None
        finally:
            conn.close()
        if 300 <= resp.status < 400:
            raise WorkerError("loop-engine answered a redirect, which the worker never follows")
        try:
            parsed = json.loads(raw.decode("utf-8")) if raw else None
        except (UnicodeDecodeError, ValueError):
            parsed = None
        return Answer(resp.status, parsed if isinstance(parsed, dict) else None)


Runner = Callable[..., subprocess.CompletedProcess]


class HarnessWorker:
    """Register, poll, run, heartbeat, complete; `run()` until stopped, `run_once()` for one poll."""

    def __init__(self, client: HubClient, worker_id: str, harnesses: list[str], *, display_name: str | None = None,
                 host_label: str = "agent-box", template: str = DEFAULT_TEMPLATE,
                 studio: bool = False, workdir: str | None = None, job_timeout: float = 900.0, poll_interval: float = 2.0,
                 push_pack_telemetry: bool = False, telemetry_interval: float = DEFAULT_TELEMETRY_INTERVAL,
                 auth_broker: bool = False, log: Callable[[str], None] | None = None) -> None:
        if not WORKER_ID.match(worker_id):
            raise WorkerError("--worker-id is 1 to 64 lower-case letters, digits, '.', '_' or '-'")
        if not harnesses or any(h not in HARNESSES for h in harnesses) or len(set(harnesses)) != len(harnesses):
            raise WorkerError(f"--harnesses is a comma list of {', '.join(HARNESSES)}")
        if not WORKER_ID.match(host_label) or re.fullmatch(r"[0-9._-]+", host_label):
            raise WorkerError("--host-label is a generic label: lower-case letters, digits, '.', '_' or '-'")
        for harness in harnesses:
            command_for(template, harness)  # refuse a bad template before the first job
        self.client, self.worker_id, self.harnesses = client, worker_id, list(harnesses)
        self.display_name, self.host_label = display_name or worker_id, host_label
        self.template = template
        self.studio = studio
        if studio and (not workdir or harnesses != ["antigravity"]):
            raise WorkerError("--studio requires --workdir and only the antigravity harness")
        self.workdir = workdir or tempfile.mkdtemp(prefix="acpx-worker-")
        self.job_timeout, self.poll_interval = job_timeout, poll_interval
        self.push_pack_telemetry = bool(push_pack_telemetry)
        self.telemetry_interval = max(5.0, float(telemetry_interval))
        self.stopping = threading.Event()
        self._child: subprocess.Popen | None = None
        self._child_lock = threading.Lock()
        self._log = log or (lambda line: sys.stderr.write(f"loop-engine worker: {line}\n"))
        self.jobs_done = 0
        # Spec 0130: also claim brokered CLI sign-ins for the subscription harnesses this worker runs.
        self.auth_harnesses = [h for h in self.harnesses if h in AUTH_HARNESSES] if auth_broker else []

    # --- the hub ---------------------------------------------------------------------------------------------------

    def register(self, status: str = "online") -> None:
        answer = self.client.post("/workbench/harness/workers/register", {
            "worker_id": self.worker_id, "display_name": self.display_name, "host_label": self.host_label,
            "harnesses": self.harnesses, "status": status})
        if answer.status != 200:
            raise WorkerError(f"loop-engine refused the registration (HTTP {answer.status})")

    def poll(self) -> dict | None:
        request = {"worker_id": self.worker_id, "harnesses": self.harnesses}
        if self.studio:
            request["studio"] = True
        answer = self.client.post("/workbench/harness/poll", request)
        if answer.status == 204:
            return None
        if answer.status != 200 or not answer.body or not isinstance(answer.body.get("job"), dict):
            raise WorkerError(f"loop-engine refused the poll (HTTP {answer.status})")
        return answer.body["job"]

    # --- one job ---------------------------------------------------------------------------------------------------

    def run_job(self, job: dict) -> str:
        """Run one claimed job and report it; its outcome (completed, failed or lost)."""
        job_id, harness = job["job_id"], job["harness"]
        lost = threading.Event()
        done = threading.Event()
        beat = threading.Thread(target=self._heartbeat, args=(job_id, job.get("lease_seconds", 120), lost, done),
                                name=f"heartbeat-{job_id}", daemon=True)
        started = time.monotonic()
        self._log(f"job {job_id} ({harness}, {job.get('job_kind')}) started")
        beat.start()
        try:
            status, result, error = self._execute(job, lost)
        finally:
            done.set()
            beat.join(5)
        duration = int((time.monotonic() - started) * 1000)
        if lost.is_set():
            self._log(f"job {job_id} stopped: its lease was lost or it was cancelled")
            return "lost"
        body: dict[str, Any] = {"worker_id": self.worker_id, "status": status, "duration_ms": duration}
        if status == "completed":
            body["result_text"] = result
        else:
            body["error_text"] = error
        answer = self.client.post(f"/workbench/harness/jobs/{job_id}/complete", body)
        self.jobs_done += 1
        if answer.status != 200:
            self._log(f"job {job_id} ended {status}, but loop-engine refused the completion (HTTP {answer.status})")
            return "lost"
        self._log(f"job {job_id} {status} in {duration} ms")
        return status

    def _studio_git(self, *args: str) -> str:
        return subprocess.check_output(["git", *args], cwd=self.workdir, stderr=subprocess.DEVNULL,
                                       timeout=10, text=True, errors="replace")

    def _studio_base(self) -> str:
        root = os.path.realpath(self.workdir)
        if (not re.fullmatch(r"/(?:private/)?tmp/wt-[\w.-]+", root)
                or self._studio_git("rev-parse", "--show-toplevel").strip() != root
                or not os.path.isfile(os.path.join(root, ".git"))
                or not self._studio_git("branch", "--show-current").strip().startswith("feat/")
                or self._studio_git("status", "--porcelain")):
            raise ValueError("expected a clean feature worktree")
        subprocess.run(["git", "config", "--get", "remote.origin.url",
                        r"^(https://github\.com/|git@github\.com:)jonhill90/central-hub-app(\.git)?$"],
                       cwd=root, check=True, timeout=5, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return self._studio_git("rev-parse", "HEAD").strip()

    def _studio_result(self, base: str) -> str:
        diff = self._studio_git("diff", "--no-ext-diff", "--no-textconv", base, "--")
        if not diff or self._studio_git("ls-files", "--others", "--exclude-standard"):
            raise ValueError("expected tracked edits")
        clean = scrub_text(redact(diff)).replace("\r", "")
        if re.search(r"BEGIN .*PRIVATE KEY|^diff --git .*[/ ](\.env\b|id_rsa|secrets\b|[^/ ]+\.(pem|key)\b)",
                     clean, re.M | re.I):
            raise ValueError("sensitive diff")
        link = None
        try:
            url = subprocess.check_output(["gh", "pr", "view", "--json", "url", "--jq", ".url"],
                                          cwd=self.workdir, timeout=5, text=True, stderr=subprocess.DEVNULL).strip()
            if re.fullmatch(r"https://github\.com/jonhill90/central-hub-app/pull/[1-9][0-9]*", url):
                link = url
        except (OSError, subprocess.SubprocessError):
            pass
        size = min(len(clean), 55000)
        diff_sha = hashlib.sha256(clean.encode("utf-8")).hexdigest()
        while True:
            result = json.dumps({
                "diff": clean[:size],
                "truncated": size < len(clean),
                "prUrl": link,
                "baseSha": base,
                "diffSha256": diff_sha,
            })
            if len(result) <= RESULT_MAX:
                return result
            size //= 2

    def _studio_reset(self, base: str) -> None:
        subprocess.run(["git", "reset", "--hard", base], cwd=self.workdir, check=True,
                       timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["git", "clean", "-fd"], cwd=self.workdir, check=True,
                       timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    @staticmethod
    def _is_unsafe_diff_path(raw_path: str) -> bool:
        path = raw_path.strip().split("\t", 1)[0].strip()
        if not path or path == "/dev/null":
            return False
        if path.startswith(("a/", "b/")):
            path = path[2:]
        if path.startswith("/") or ".." in path.split("/"):
            return True
        if re.search(r"(^|/)(\.env(\b|\.)|id_rsa|secrets(\b|/)|\.git(/|$)|[^/]+\.(pem|key)$)", path, re.I):
            return True
        return False

    @classmethod
    def _has_sensitive_diff(cls, diff: str) -> bool:
        if re.search(r"BEGIN .*PRIVATE KEY", diff, re.I):
            return True
        for line in diff.splitlines():
            if line.startswith("diff --git "):
                parts = line[len("diff --git "):].split(" ", 1)
                if any(cls._is_unsafe_diff_path(p) for p in parts):
                    return True
            elif line.startswith(("--- ", "+++ ")):
                if cls._is_unsafe_diff_path(line[4:]):
                    return True
            elif line.startswith(("rename from ", "rename to ")):
                if cls._is_unsafe_diff_path(line.split(" ", 2)[2]):
                    return True
        return False

    def _studio_publish(self, job: dict, lost: threading.Event) -> tuple[str, str | None, str | None]:
        context = job.get("context") if isinstance(job.get("context"), dict) else {}
        base_sha = context.get("baseSha")
        diff_sha = context.get("diffSha256")
        diff = context.get("diff")
        title = context.get("title")
        summary = context.get("summary")
        slug = context.get("slug")
        if context.get("truncated") is True:
            return "failed", None, "Studio publish rejects truncated diffs"
        if not isinstance(diff, str) or not diff.strip():
            return "failed", None, "Studio publish requires a non-empty diff"
        if not isinstance(base_sha, str) or not re.fullmatch(r"[0-9a-f]{7,40}", base_sha):
            return "failed", None, "Studio publish requires a valid baseSha"
        if not isinstance(diff_sha, str) or not re.fullmatch(r"[0-9a-f]{64}", diff_sha):
            return "failed", None, "Studio publish requires a valid diffSha256"
        if hashlib.sha256(diff.encode("utf-8")).hexdigest() != diff_sha:
            return "failed", None, "Studio publish diffSha256 mismatch"
        if scrub_text(redact(diff)) != diff:
            return "failed", None, "Studio publish diff failed secret scrubbing"
        if self._has_sensitive_diff(diff):
            return "failed", None, "Studio publish rejected sensitive diff"
        if not isinstance(title, str) or not title.strip() or len(title) > 120:
            return "failed", None, "Studio publish requires a title up to 120 chars"
        if not isinstance(summary, str) or len(summary) > 500:
            return "failed", None, "Studio publish requires a summary up to 500 chars"
        raw_slug = slug if isinstance(slug, str) and slug.strip() else "variant"
        safe_slug = re.sub(r"[^a-z0-9-]+", "-", raw_slug.lower()).strip("-")[:40] or "variant"
        branch = f"studio/{safe_slug}-{diff_sha[:8]}"
        if lost.is_set():
            return "failed", None, "Studio publish cancelled"
        try:
            self._studio_base()
            orig_branch = self._studio_git("branch", "--show-current").strip()
            orig_head = self._studio_git("rev-parse", "HEAD").strip()
            subprocess.run(["git", "cat-file", "-e", f"{base_sha}^{{commit}}"], cwd=self.workdir, check=True,
                           timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except (OSError, ValueError, subprocess.SubprocessError):
            return "failed", None, "Studio publish requires a clean feature worktree and valid baseSha"
        branch_created = False
        try:
            numstat = subprocess.run(
                ["git", "apply", "--numstat", "-"], input=diff, text=True, cwd=self.workdir,
                check=True, timeout=10, capture_output=True,
            )
            for row in numstat.stdout.splitlines():
                cols = row.split("\t", 2)
                if len(cols) == 3 and self._is_unsafe_diff_path(cols[2]):
                    return "failed", None, "Studio publish rejected sensitive diff"
            subprocess.run(["git", "checkout", "-b", branch, base_sha], cwd=self.workdir, check=True,
                           timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            branch_created = True
            subprocess.run(["git", "apply", "--check", "-"], input=diff, text=True, cwd=self.workdir, check=True,
                           timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            subprocess.run(["git", "apply", "-"], input=diff, text=True, cwd=self.workdir, check=True,
                           timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            subprocess.run(["git", "add", "-A"], cwd=self.workdir, check=True,
                           timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            commit_msg = f"{title.strip()}\n\nAuthor-Lane: studio-publish"
            subprocess.run(["git", "commit", "-m", commit_msg], cwd=self.workdir, check=True,
                           timeout=15, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            subprocess.run(["git", "push", "-u", "origin", branch], cwd=self.workdir, check=True,
                           timeout=60, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            pr_body = (f"{summary.strip()}\n\n"
                       f"- Base SHA: `{base_sha}`\n"
                       f"- Diff SHA-256: `{diff_sha}`\n"
                       f"- Lane: `studio-publish`\n")
            pr_url = subprocess.check_output(
                ["gh", "pr", "create", "--draft", "--title", title.strip(), "--body", pr_body],
                cwd=self.workdir, timeout=30, text=True, stderr=subprocess.DEVNULL,
            ).strip()
            if not re.fullmatch(r"https://github\.com/jonhill90/central-hub-app/pull/[1-9][0-9]*", pr_url):
                return "failed", None, "Studio publish returned an invalid PR URL"
            return "completed", json.dumps({
                "prUrl": pr_url,
                "branch": branch,
                "baseSha": base_sha,
                "diffSha256": diff_sha,
            }), None
        except (OSError, ValueError, subprocess.SubprocessError):
            return "failed", None, "Studio publish failed"
        finally:
            self._studio_reset(orig_head)
            subprocess.run(["git", "checkout", orig_branch], cwd=self.workdir, check=False,
                           timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if branch_created:
                subprocess.run(["git", "branch", "-D", branch], cwd=self.workdir, check=False,
                               timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def _execute(self, job: dict, lost: threading.Event) -> tuple[str, str | None, str | None]:
        is_edit = (job.get("agent_id") == "studio-edit" and job.get("step_id") == "studio-edit"
                   and job.get("job_kind") == "loop_step" and job.get("run_id") is None)
        is_publish = (job.get("agent_id") == "studio-publish" and job.get("step_id") == "studio-publish"
                      and job.get("job_kind") == "loop_step" and job.get("run_id") is None)
        is_studio_job = is_edit or is_publish
        if self.studio != is_studio_job or (is_studio_job and job["harness"] != "antigravity"):
            return "failed", None, "wrong worker scope"
        if is_publish:
            return self._studio_publish(job, lost)
        prompt = job.get("prompt_text") or ""
        context = job.get("context") if isinstance(job.get("context"), dict) else {}
        model_hint = context.get("model_hint") if isinstance(context.get("model_hint"), str) else None
        if "\x00" in prompt:
            return "failed", None, "the harness prompt contained a NUL byte"
        try:
            argv, stdin_text = build_harness_invocation(self.template, job["harness"], prompt, model_hint=model_hint)
        except WorkerError as exc:
            return "failed", None, str(exc)
        base: str | None = None
        try:
            safe_cwd = validate_cwd(self.workdir)
            env = None
            if is_edit:
                base = self._studio_base()
                argv = ["agy", "--mode", "accept-edits", "--output-format", "text", "--print=" + prompt]
                stdin_text = None
                env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "LANG", "TMPDIR") if k in os.environ}
            child = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     cwd=safe_cwd, env=env, shell=False, text=True, encoding="utf-8", errors="replace",
                                     start_new_session=True)
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            return "failed", None, f"the harness command could not start ({exc.__class__.__name__})"
        with self._child_lock:
            self._child = child
        try:
            try:
                out, err = child.communicate(stdin_text, timeout=self.job_timeout)
            except subprocess.TimeoutExpired:
                self._stop_child()
                child.communicate()
                return "failed", None, f"the harness ran past its {int(self.job_timeout)} second timeout"
            finally:
                with self._child_lock:
                    self._child = None
            if self.stopping.is_set() and child.returncode != 0:
                return "failed", None, "the worker was stopped while the harness ran"
            if is_edit:
                if child.returncode or lost.is_set():
                    return "failed", None, "Studio edit failed"
                try:
                    return "completed", self._studio_result(base), None  # type: ignore[arg-type]
                except (OSError, ValueError, subprocess.SubprocessError):
                    return "failed", None, "Studio could not produce a safe tracked diff"
            if child.returncode != 0 or not out.strip():
                tail = scrub_text(redact((err or "").strip()))[-ERROR_MAX + 60:]
                why = f"exit code {child.returncode}" if child.returncode != 0 else "no output"
                return "failed", None, f"the harness failed ({why})" + (f": {tail}" if tail else "")
            cleaned_out = extract_stream_json_text(out) if job.get("harness") == "antigravity" else out.strip()
            return "completed", scrub_text(redact(cleaned_out))[:RESULT_MAX], None
        finally:
            if is_edit and base is not None:
                self._studio_reset(base)

    def _heartbeat(self, job_id: str, lease_seconds: Any, lost: threading.Event, done: threading.Event) -> None:
        every = max(1.0, float(lease_seconds if isinstance(lease_seconds, (int, float)) else 120) / 4)
        while not done.wait(every):
            try:
                answer = self.client.post(f"/workbench/harness/jobs/{job_id}/heartbeat",
                                          {"worker_id": self.worker_id, "status": "running", "note": "running"})
            except WorkerError as exc:
                self._log(f"job {job_id}: a heartbeat failed ({exc}); retrying")
                continue
            if answer.status == 409:
                lost.set()
                self._stop_child()
                return

    def _stop_child(self, wait: bool = True) -> None:
        """SIGTERM to the child's process group; with `wait`, SIGKILL after 10 seconds. A signal handler never waits."""
        with self._child_lock:
            child = self._child
        if child is None or child.poll() is not None:
            return
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except OSError:
            child.terminate()
        if wait:
            try:
                child.wait(10)
            except subprocess.TimeoutExpired:
                child.kill()

    # --- the loop --------------------------------------------------------------------------------------------------

    def stop(self, *_: Any) -> None:
        self.stopping.set()
        self._stop_child(wait=False)

    def push_telemetry(self) -> dict[str, Any] | None:
        """Run the parallel 19-pack probe engine and POST the snapshot to loop-engine."""
        from .pack_probes import run_all_probes

        snapshot = run_all_probes()
        answer = self.client.post(
            "/workbench/harness/packs/telemetry",
            {
                "worker_id": self.worker_id,
                "collected_at": snapshot["collected_at"],
                "packs": snapshot["packs"],
            },
        )
        if answer.status not in (200, 202):
            raise WorkerError(f"loop-engine refused pack telemetry (HTTP {answer.status})")
        summary = snapshot.get("summary") or {}
        self._log(
            f"pushed pack telemetry ({snapshot.get('count', 0)} packs: "
            f"{summary.get('live', 0)} live, {summary.get('degraded', 0)} degraded, "
            f"{summary.get('offline', 0)} offline, {summary.get('unconfigured', 0)} unconfigured)"
        )
        return answer.body

    def login_command(self, harness: str) -> list[str]:
        """The harness's own headless login; agy from ~/.local/bin when it is installed there."""
        argv = list(LOGIN_COMMANDS[harness])
        local = os.path.expanduser(f"~/.local/bin/{argv[0]}")
        if os.path.isfile(local) and os.access(local, os.X_OK):
            argv[0] = local
        return argv

    def auth_once(self) -> str | None:
        """Spec 0130: claim one brokered sign-in and drive it; its final state, or None when nothing waits."""
        if not self.auth_harnesses:
            return None
        answer = self.client.post("/workbench/harness/auth-sessions/claim",
                                  {"worker_id": self.worker_id, "harnesses": self.auth_harnesses})
        if answer.status == 204:
            return None
        if answer.status != 200 or not answer.body or not isinstance(answer.body.get("session"), dict):
            raise WorkerError(f"loop-engine refused the sign-in claim (HTTP {answer.status})")
        session = answer.body["session"]
        self._log(f"brokered sign-in claimed for {session.get('harness')}")
        state = run_brokered_login(self.client.post, self.worker_id, session,
                                   command=self.login_command(session["harness"]))
        self._log(f"brokered sign-in for {session.get('harness')}: {state}")  # the state only, never output or code
        return state

    def run_once(self) -> str | None:
        if self.auth_harnesses:
            try:
                if self.auth_once() is not None:
                    return "auth"
            except WorkerError as exc:
                self._log(str(exc))
        job = self.poll()
        return None if job is None else self.run_job(job)

    def run(self, max_jobs: int | None = None) -> int:
        self.register()
        self._log(f"{self.worker_id} registered for {', '.join(self.harnesses)}")
        last_register, idle = time.monotonic(), self.poll_interval
        last_telemetry = 0.0
        try:
            while not self.stopping.is_set():
                if max_jobs is not None and self.jobs_done >= max_jobs:
                    break
                try:
                    now_mono = time.monotonic()
                    if now_mono - last_register >= REGISTER_EVERY:
                        self.register()
                        last_register = now_mono
                    if self.push_pack_telemetry and (last_telemetry == 0.0 or now_mono - last_telemetry >= self.telemetry_interval):
                        try:
                            self.push_telemetry()
                        except WorkerError as exc:
                            self._log(f"pack telemetry push failed ({exc})")
                        last_telemetry = time.monotonic()
                    outcome = self.run_once()
                except WorkerError as exc:
                    self._log(str(exc))
                    outcome = None
                    idle = min(30.0, idle * 2)
                else:
                    idle = self.poll_interval
                if outcome is None:
                    self.stopping.wait(idle)
        finally:
            try:
                self.register("offline")
            except WorkerError as exc:
                self._log(f"could not say offline ({exc})")
            self._log(f"{self.worker_id} stopped after {self.jobs_done} job(s)")
        return 0


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--hub-url", required=True, help="loop-engine's URL: https, or http to loopback")
    parser.add_argument("--token-file", required=True, help="a file (mode 600) holding loop-engine's worker token")
    parser.add_argument("--worker-id", required=True, help="this worker's id, such as agent-box-1")
    parser.add_argument("--harnesses", required=True, help=f"a comma list of {', '.join(HARNESSES)}")
    parser.add_argument("--display-name", help="the name /connect shows (default the worker id)")
    parser.add_argument("--host-label", default="agent-box", help="a generic label for the box, never an address")
    parser.add_argument("--command-template", default=DEFAULT_TEMPLATE,
                        help="the acpx command, split once with no shell; {agent} and {harness} only "
                             f"(default '{DEFAULT_TEMPLATE}'); the prompt goes on stdin")
    parser.add_argument("--studio", action="store_true", help="claim only Studio edits in a dedicated worktree")
    parser.add_argument("--workdir", help="the folder the harness runs in (default a new empty one)")
    parser.add_argument("--job-timeout", type=float, default=900.0, help="seconds one job may run (default 900)")
    parser.add_argument("--poll-interval", type=float, default=2.0, help="seconds between empty polls (default 2)")
    parser.add_argument("--push-pack-telemetry", action="store_true",
                        help="periodically run pack probes and push snapshots to POST /workbench/harness/packs/telemetry")
    parser.add_argument("--telemetry-interval", type=float, default=DEFAULT_TELEMETRY_INTERVAL,
                        help=f"seconds between pack telemetry pushes (default {int(DEFAULT_TELEMETRY_INTERVAL)})")
    parser.add_argument("--auth-broker", action="store_true",
                        help="also claim brokered CLI sign-ins (spec 0130) for antigravity, claude-code and codex")
    parser.add_argument("--max-jobs", type=int, help="stop after this many jobs (default: run until stopped)")


def main(args: argparse.Namespace) -> int:
    try:
        token = read_token(os.path.expanduser(args.token_file))
        client = HubClient(args.hub_url, token)
        worker = HarnessWorker(
            client, args.worker_id, [h.strip() for h in args.harnesses.split(",") if h.strip()],
            display_name=args.display_name, host_label=args.host_label, template=args.command_template,
            studio=getattr(args, "studio", False), workdir=args.workdir, job_timeout=args.job_timeout,
            poll_interval=args.poll_interval,
            push_pack_telemetry=bool(getattr(args, "push_pack_telemetry", False)),
            telemetry_interval=float(getattr(args, "telemetry_interval", DEFAULT_TELEMETRY_INTERVAL)),
            auth_broker=bool(getattr(args, "auth_broker", False)))
    except WorkerError as exc:
        print(f"loop-engine worker: {exc}", file=sys.stderr)
        return 2
    signal.signal(signal.SIGTERM, worker.stop)
    signal.signal(signal.SIGINT, worker.stop)
    try:
        return worker.run(args.max_jobs)
    except WorkerError as exc:
        print(f"loop-engine worker: {exc}", file=sys.stderr)
        return 1
