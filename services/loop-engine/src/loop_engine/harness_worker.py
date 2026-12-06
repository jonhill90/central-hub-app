"""The subscription meta-harness's pull worker (spec 0044). Standard library only, so it runs on an agent box with
nothing but Python and acpx installed:

    python -m loop_engine worker --hub-url https://loop-engine.example --token-file ~/.config/hub/worker-token \\
        --worker-id agent-box-1 --harnesses claude-acpx,codex-acpx

It registers with loop-engine (`POST /workbench/harness/workers/register`), then polls (`POST /workbench/harness/poll`)
for a job of its harnesses. A job is run as one acpx command, from `--command-template` (default
`acpx --approve-reads {agent} exec`): the template is split into an argv once (shlex, no shell ever), `{agent}` is the
harness's agent (claude, codex, gemini) and `{harness}` its name, and no other placeholder is taken. The prompt is
never put in the command: it goes on the child's stdin (or, with `--prompt-arg`, as one more argv element, still never
through a shell). The child runs in `--workdir` (a new empty folder by default), with `--job-timeout` seconds.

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

from .providers import redact

HARNESSES = ("claude-acpx", "codex-acpx", "gemini-acpx")
DEFAULT_TEMPLATE = "acpx --approve-reads {agent} exec"
WORKER_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
PLACEHOLDER = re.compile(r"\{([^{}]*)\}")
REQUEST_TIMEOUT = 30.0
RESULT_MAX = 64_000
ERROR_MAX = 1000
REGISTER_EVERY = 30.0


class WorkerError(Exception):
    """A setting or answer the worker refuses; its text names no token, prompt or result."""


def agent_of(harness: str) -> str:
    return harness.rsplit("-acpx", 1)[0]


def command_for(template: str, harness: str, prompt: str | None = None) -> list[str]:
    """The argv for one job: the template split once, `{agent}` and `{harness}` filled in each element, the prompt
    appended as its own element only when given. WorkerError for any other placeholder or an empty template."""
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
    return out + ([prompt] if prompt is not None else [])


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
                 host_label: str = "agent-box", template: str = DEFAULT_TEMPLATE, prompt_arg: bool = False,
                 workdir: str | None = None, job_timeout: float = 900.0, poll_interval: float = 2.0,
                 log: Callable[[str], None] | None = None) -> None:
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
        self.template, self.prompt_arg = template, prompt_arg
        self.workdir = workdir or tempfile.mkdtemp(prefix="acpx-worker-")
        self.job_timeout, self.poll_interval = job_timeout, poll_interval
        self.stopping = threading.Event()
        self._child: subprocess.Popen | None = None
        self._child_lock = threading.Lock()
        self._log = log or (lambda line: sys.stderr.write(f"loop-engine worker: {line}\n"))
        self.jobs_done = 0

    # --- the hub ---------------------------------------------------------------------------------------------------

    def register(self, status: str = "online") -> None:
        answer = self.client.post("/workbench/harness/workers/register", {
            "worker_id": self.worker_id, "display_name": self.display_name, "host_label": self.host_label,
            "harnesses": self.harnesses, "status": status})
        if answer.status != 200:
            raise WorkerError(f"loop-engine refused the registration (HTTP {answer.status})")

    def poll(self) -> dict | None:
        answer = self.client.post("/workbench/harness/poll", {"worker_id": self.worker_id, "harnesses": self.harnesses})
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

    def _execute(self, job: dict, lost: threading.Event) -> tuple[str, str | None, str | None]:
        prompt = job.get("prompt_text") or ""
        try:
            argv = command_for(self.template, job["harness"], prompt if self.prompt_arg else None)
        except WorkerError as exc:
            return "failed", None, str(exc)
        try:
            child = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     cwd=self.workdir, shell=False, text=True, encoding="utf-8", errors="replace",
                                     start_new_session=True)
        except OSError as exc:
            return "failed", None, f"the harness command could not start ({exc.__class__.__name__})"
        with self._child_lock:
            self._child = child
        try:
            out, err = child.communicate(None if self.prompt_arg else prompt, timeout=self.job_timeout)
        except subprocess.TimeoutExpired:
            self._stop_child()
            child.communicate()
            return "failed", None, f"the harness ran past its {int(self.job_timeout)} second timeout"
        finally:
            with self._child_lock:
                self._child = None
        if self.stopping.is_set() and child.returncode != 0:
            return "failed", None, "the worker was stopped while the harness ran"
        if child.returncode != 0 or not out.strip():
            tail = redact((err or "").strip())[-ERROR_MAX + 60:]
            why = f"exit code {child.returncode}" if child.returncode != 0 else "no output"
            return "failed", None, f"the harness failed ({why})" + (f": {tail}" if tail else "")
        return "completed", out.strip()[:RESULT_MAX], None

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

    def run_once(self) -> str | None:
        job = self.poll()
        return None if job is None else self.run_job(job)

    def run(self, max_jobs: int | None = None) -> int:
        self.register()
        self._log(f"{self.worker_id} registered for {', '.join(self.harnesses)}")
        last_register, idle = time.monotonic(), self.poll_interval
        try:
            while not self.stopping.is_set():
                if max_jobs is not None and self.jobs_done >= max_jobs:
                    break
                try:
                    if time.monotonic() - last_register >= REGISTER_EVERY:
                        self.register()
                        last_register = time.monotonic()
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
    parser.add_argument("--prompt-arg", action="store_true", help="pass the prompt as the last argument, not on stdin")
    parser.add_argument("--workdir", help="the folder the harness runs in (default a new empty one)")
    parser.add_argument("--job-timeout", type=float, default=900.0, help="seconds one job may run (default 900)")
    parser.add_argument("--poll-interval", type=float, default=2.0, help="seconds between empty polls (default 2)")
    parser.add_argument("--max-jobs", type=int, help="stop after this many jobs (default: run until stopped)")


def main(args: argparse.Namespace) -> int:
    try:
        token = read_token(os.path.expanduser(args.token_file))
        client = HubClient(args.hub_url, token)
        worker = HarnessWorker(
            client, args.worker_id, [h.strip() for h in args.harnesses.split(",") if h.strip()],
            display_name=args.display_name, host_label=args.host_label, template=args.command_template,
            prompt_arg=args.prompt_arg, workdir=args.workdir, job_timeout=args.job_timeout,
            poll_interval=args.poll_interval)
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
