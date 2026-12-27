"""An agent's box, launched, watched, sent commands and stopped (spec 0046). Standard library only.

`box_runner.py` (spec 0042) builds an agent's hardened Job and default-deny NetworkPolicy; this module applies them to
a Kubernetes API server and keeps what happens on the workbench's database: one `box_executions` row a box, changed in
place, and its append-only `box_events` (`lifecycle`, `stdout`, `stderr`, `terminal`), each line redacted of anything
shaped like a key, of the ServiceAccount token the client has read and of the runtime secrets the controller was given
(serve's bearer and worker tokens, the PostgreSQL DSN), and cut to 4,000 characters before it is written. A PEM or PGP
private key a box prints across many lines is kept as one `<redacted private key>` line, from its BEGIN line to its END
line (or the end of the output), even when a log read starts inside it. A refusal's detail is redacted the same way.

**Off by default.** `serve --allow-live-boxes` (or LOOP_ENGINE_ALLOW_LIVE_BOXES=1) turns live boxes on; without it a
launch is `503 boxes_disabled` unless it asks for `dry_run`, which builds both manifests, records them and applies
nothing (the box ends `succeeded` at once, `dry_run` true). `status()` says which, and how many boxes are active.

**The cluster.** `K8sClient` talks to LOOP_ENGINE_BOX_K8S_API (default `https://kubernetes.default.svc`) over HTTPS
only, trusting only the CA it is given (the pod's ServiceAccount `ca.crt`, under LOOP_ENGINE_BOX_SA_DIR), with the
ServiceAccount token read again on each call (a projected token is rotated), no proxy, no redirect followed and an
answer read up to 1 MiB. Boxes go to LOOP_ENGINE_BOX_NAMESPACE (default `hub-agents`). LOOP_ENGINE_BOX_TARGET (`c1`,
the default, or `local`, a developer's cluster) is the target this loop-engine's cluster is: an agent whose box_target
is another (talos, azure) is `409 target_not_attached`, except on `local`, which takes every agent's box. At most
LOOP_ENGINE_BOX_MAX_ACTIVE (default 3) live boxes are queued, creating or running at once (`409 too_many_boxes`).

**A launch.** The Job and NetworkPolicy are named for the box (`hub-box-<agent>-<8 hex of the box id>`, at most 63
characters) and labelled `hub-box/box-id`; the NetworkPolicy is created first, so the pod never runs without it, and
removed again when the Job is refused. Spec 0050: a launch may name a `template_id` (box_templates.py); the box is then built
from that template's image, argv command, bounds and egress policy, and its command summary names the argv. Without
one the container runs `sleep 1800`, so it stays Running for the terminal. A refusal by the API server ends the box `failed` with a lifecycle line naming
the HTTP status, never the server's text.

**Watching.** Each read of a live box that has not ended asks the API server for its pod (by label) and maps its phase
(Pending creating, Running running, Succeeded succeeded, Failed failed, with the container's exit code), then reads the
pod's log (the first 256 KiB) and appends the complete lines not yet kept, at most 500 a read. `log_lines_read` counts
them; the row is changed only where it still holds the status and count read (compare and set), so two readers at
once never append a line twice. A Job that is gone (deleted outside the hub, or past its TTL) ends the box `failed`.

**Commands.** `exec` runs one command in the running pod through the API server's exec subresource (a WebSocket,
`v4.channel.k8s.io`, over the same TLS and token), never through a shell: the command is split like a shell's words
and must be one of COMMANDS, with no shell metacharacter, no `..` and absolute paths only under `/workspace` or
`/tmp` (git only for its read subcommands). The command is appended as a `terminal` line before it runs, its output
as `stdout` and `stderr` lines (at most 200, 64 KiB), and a lifecycle line with its exit code and time. A `note` is a
terminal line only (`# ...`), on any box.

**Stopping.** `stop` reads the log a last time, deletes the Job (its pod with it, `propagationPolicy: Background`) and
the NetworkPolicy (each 404 taken as already gone) and ends the box `stopped`.

Every launch, command and stop is also a `box` row of the change trail (created, executed, updated), naming the agent,
target and mode, or the command's program only. Every refusal is `BoxRefused(status, code, detail)`, `detail` a fixed
sentence naming no token, address or server text.

**Spec 0058.** With box tokens on (box_auth.py, LOOP_ENGINE_BOX_TOKENS=1) a live launch mints the box's token and
creates Secret `<job>-token` (immutable, its one key `box-token`) after the NetworkPolicy and before the Job, which mounts
it as a read-only projected file; a refused Job takes the Secret back, and stop (or the box ending) revokes every token of
the box and deletes the Secret. The token is never in a line, an answer or a refusal, and anything shaped like one is
redacted from every stored line. A box's own token may post its heartbeat (`heartbeat`) and its own stdout and stderr
lines (`post_events`). A launch may ask for the loopback watch sidecar (`"watch": true`, or every launch with
LOOP_ENGINE_BOX_WATCH=1), which needs LOOP_ENGINE_BOX_WATCH_IMAGE pinned by digest; such a box's command summary starts
with `[watch] `. Every box container gets HUB_BOX_ID.
"""

from __future__ import annotations

import base64
import contextlib
import copy
import datetime
import hashlib
import http.client
import itertools
import json
import os
import re
import secrets
import shlex
import socket
import ssl
import struct
import time
import unicodedata
import urllib.parse
from typing import Any, Callable, Mapping, Sequence

from .agent_governance import check_launch_allowed
from .box_auth import BoxTokens, redact_box_tokens
from .box_runner import NAMESPACE, PINNED_IMAGE, TOKEN_SECRET_KEY, WATCH_IMAGE_ENV, box_spec, token_secret_name
from .box_templates import TEMPLATE_ID, BoxTemplates
from .checkpoint import iso_utc
from .policy_gate import utc_now
from .providers import redact
from .workbench import WorkbenchNotFound, WorkbenchStore, check_change_actor, check_slug

LIVE_ENV = "LOOP_ENGINE_ALLOW_LIVE_BOXES"
API_ENV = "LOOP_ENGINE_BOX_K8S_API"
SA_DIR_ENV = "LOOP_ENGINE_BOX_SA_DIR"
NAMESPACE_ENV = "LOOP_ENGINE_BOX_NAMESPACE"
TARGET_ENV = "LOOP_ENGINE_BOX_TARGET"
MAX_ACTIVE_ENV = "LOOP_ENGINE_BOX_MAX_ACTIVE"
PG_DSN_ENV = "LOOP_ENGINE_PG_DSN"
WATCH_DEFAULT_ENV = "LOOP_ENGINE_BOX_WATCH"
WATCH_MARK = "[watch] "
EVENT_POST_MAX = 50
K8S_API = "https://kubernetes.default.svc"
SA_DIR = "/var/run/secrets/kubernetes.io/serviceaccount"

TARGETS = ("c1", "talos", "azure", "local")
CLUSTER_TARGETS = ("c1", "local")
STATUSES = ("queued", "creating", "running", "succeeded", "failed", "stopped")
FINAL = ("succeeded", "failed", "stopped")
ACTIVE = ("queued", "creating", "running")
EVENT_KINDS = ("lifecycle", "stdout", "stderr", "terminal")
BOX_ID = re.compile(r"^bx-[0-9a-f]{8,64}$")
RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
K8S_NAME = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
POD_NAME = re.compile(r"^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$")
BOX_LABEL = "hub-box/box-id"
CONTAINER = "box"
LINE_MAX = 4000
SUMMARY_MAX = 200
TIMEOUT = 10.0
EXEC_TIMEOUT = 20.0
MAX_ANSWER = 1_048_576
LOG_MAX_BYTES = 262_144
LOG_LINES_PER_READ = 500
EXEC_LINES_MAX = 200
EXEC_OUTPUT_MAX = 65_536
DEFAULT_MAX_ACTIVE = 3
EVENTS_DEFAULT = 500
EVENTS_MAX = 2000
LIST_DEFAULT = 50
LIST_MAX = 200
NOTE_MAX = 500
COMMAND_MAX = 500
ARGS_MAX = 16
ARG_MAX = 256
USER_AGENT = "loop-engine-box/1"
TOKENS_KEPT = 4
PRIVATE_KEY = "<redacted private key>"
PEM_BEGIN = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----")
PEM_END = re.compile(r"-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----")
_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

# The programs a command may run, and git's read-only subcommands; nothing that writes outside the box's own emptyDir
# volumes, and no shell.
COMMANDS = frozenset({"pwd", "ls", "whoami", "id", "uname", "date", "uptime", "df", "du", "ps", "cat", "head", "tail",
                      "wc", "stat", "echo", "true", "git"})
GIT_SUBCOMMANDS = frozenset({"status", "log", "diff", "branch", "rev-parse", "show"})
GIT_REFUSED = ("-c", "--config", "--exec-path", "--output", "--ext-diff", "--upload-pack", "--git-dir", "--work-tree")
SHELL_CHARS = frozenset(";&|`$<>(){}\n\r\0")
PATH_ROOTS = ("/workspace", "/tmp")


class BoxError(Exception):
    """The Kubernetes API could not be reached or refused; `code` a fixed reason and `detail` a fixed sentence."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code, self.detail = code, detail


class BoxRefused(Exception):
    """A request refused: `status` its HTTP status, `code` a fixed reason, `detail` a fixed sentence."""

    def __init__(self, status: int, code: str, detail: str, *, extra: dict[str, Any] | None = None) -> None:
        super().__init__(detail)
        self.status, self.code, self.detail = status, code, detail
        self.extra = dict(extra) if extra else {}

    def body(self) -> dict:
        out: dict[str, Any] = {"error": self.detail, "code": self.code}
        if self.extra:
            out.update(self.extra)
        return out


class _Stale(Exception):
    """Another reader changed the box first: this one's lines are not appended."""


# --- the Kubernetes API, over HTTPS with the ServiceAccount's token ---------------------------------------------------


def _read_small(path: str, what: str) -> str:
    try:
        with open(path, "rb") as handle:
            text = handle.read(65_536).decode("utf-8").strip()
    except (OSError, UnicodeDecodeError):
        raise BoxError("k8s_misconfigured", f"the {what} cannot be read") from None
    if not text:
        raise BoxError("k8s_misconfigured", f"the {what} is empty")
    return text


class K8sClient:
    """One call at a time to one API server: its CA only, a fresh read of the token each call, no proxy, no redirect."""

    def __init__(self, api_url: str, *, token_file: str, ca_file: str | None, timeout: float = TIMEOUT) -> None:
        split = urllib.parse.urlsplit(api_url or "")
        if split.scheme != "https" or not split.hostname or split.username or split.query or split.fragment:
            raise BoxError("k8s_misconfigured", "the Kubernetes API's address is an https URL with a host")
        try:
            self._context = ssl.create_default_context(cafile=ca_file or None)
        except (OSError, ssl.SSLError):
            raise BoxError("k8s_misconfigured", "the Kubernetes API's CA file cannot be read") from None
        self._host, self._port = split.hostname, split.port or 443
        self._prefix = split.path.rstrip("/")
        self._token_file = token_file
        self._timeout = timeout
        self._tokens: list[str] = []  # the tokens read, the latest last: a rotated one is still never written out
        self._keep(_read_small(token_file, "ServiceAccount token"))  # a missing token stops serve's start

    def _keep(self, token: str) -> str:
        if token not in self._tokens:
            self._tokens = (self._tokens + [token])[-TOKENS_KEPT:]
        return token

    def known_secrets(self) -> tuple[str, ...]:
        """The ServiceAccount tokens this client has read, for redaction only."""
        return tuple(self._tokens)

    def _auth(self) -> str:
        return "Bearer " + self._keep(_read_small(self._token_file, "ServiceAccount token"))

    def call(self, method: str, path: str, body: Any = None, *, accept: str = "application/json",
             max_bytes: int = MAX_ANSWER) -> tuple[int, bytes]:
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {"Authorization": self._auth(), "Accept": accept, "User-Agent": USER_AGENT, "Connection": "close"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        conn = http.client.HTTPSConnection(self._host, self._port, timeout=self._timeout, context=self._context)
        try:
            conn.request(method, self._prefix + path, body=data, headers=headers)
            resp = conn.getresponse()
            if 300 <= resp.status < 400:
                raise BoxError("k8s_redirect", "the Kubernetes API answered with a redirect, which is never followed")
            raw = resp.read(max_bytes + 1)
            return resp.status, raw[:max_bytes]
        except BoxError:
            raise
        except (OSError, ssl.SSLError, http.client.HTTPException):
            raise BoxError("k8s_unreachable", "the Kubernetes API cannot be reached") from None
        finally:
            conn.close()

    def json(self, method: str, path: str, body: Any = None) -> tuple[int, Any]:
        status, raw = self.call(method, path, body)
        try:
            return status, json.loads(raw.decode("utf-8")) if raw else None
        except (UnicodeDecodeError, ValueError):
            return status, None

    def exec(self, path: str, timeout: float = EXEC_TIMEOUT) -> tuple[bytes, bytes, int | None, bool]:
        """Run an exec subresource `path` (its query names the command) over a WebSocket: (stdout, stderr, exit code
        or None when the server said none, whether the output was cut at EXEC_OUTPUT_MAX)."""
        deadline = time.monotonic() + timeout
        key = base64.b64encode(secrets.token_bytes(16)).decode("ascii")
        host = self._host if ":" not in self._host else f"[{self._host}]"
        request = (f"GET {self._prefix}{path} HTTP/1.1\r\nHost: {host}:{self._port}\r\nAuthorization: {self._auth()}\r\n"
                   f"User-Agent: {USER_AGENT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
                   "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: v4.channel.k8s.io\r\n\r\n")
        try:
            raw = socket.create_connection((self._host, self._port), timeout=timeout)
        except OSError:
            raise BoxError("k8s_unreachable", "the Kubernetes API cannot be reached") from None
        try:
            sock = self._context.wrap_socket(raw, server_hostname=self._host)
        except (OSError, ssl.SSLError):
            raw.close()
            raise BoxError("k8s_unreachable", "the Kubernetes API cannot be reached") from None
        out, err, status = bytearray(), bytearray(), None
        cut = False
        try:
            sock.sendall(request.encode("utf-8"))
            reader = _Reader(sock, deadline)
            head = reader.until(b"\r\n\r\n", 16_384).decode("latin-1")
            first = head.split("\r\n", 1)[0].split(" ")
            if len(first) < 2 or first[1] != "101":
                code = first[1] if len(first) > 1 and first[1].isdigit() else "?"
                raise BoxError("k8s_refused", f"the Kubernetes API refused the command ({code})")
            accept = base64.b64encode(hashlib.sha1((key + _WS_GUID).encode()).digest()).decode()
            if f"sec-websocket-accept: {accept}".lower() not in head.lower():
                raise BoxError("k8s_refused", "the Kubernetes API's WebSocket answer did not match")
            total = 0
            while True:
                opcode, payload = reader.frame()
                if opcode == 0x8:
                    break
                if opcode == 0x9:
                    _send_frame(sock, 0xA, payload)
                    continue
                if opcode not in (0x1, 0x2) or not payload:
                    continue
                total += len(payload)
                if total > MAX_ANSWER:
                    cut = True
                    break
                channel, data = payload[0], payload[1:]
                if channel in (1, 2):
                    target = out if channel == 1 else err
                    room = EXEC_OUTPUT_MAX - len(out) - len(err)
                    if len(data) > room:
                        cut = True
                    target += data[:max(0, room)]
                elif channel == 3:
                    status = _exit_code(bytes(data))
        except BoxError:
            raise
        except TimeoutError:
            raise BoxError("exec_timeout", f"the command ran past {int(timeout)} seconds") from None
        except (OSError, ssl.SSLError, ValueError):
            raise BoxError("k8s_unreachable", "the command's connection to the Kubernetes API failed") from None
        finally:
            with contextlib.suppress(OSError, ssl.SSLError):
                _send_frame(sock, 0x8, b"")
            sock.close()
        return bytes(out), bytes(err), status, cut

    def open_ws(self, path: str, protocol: str, timeout: float = TIMEOUT) -> tuple[ssl.SSLSocket, Any]:
        """Spec 0058: a long-lived WebSocket to a subresource (`exec` with a tty, `portforward`): the TLS socket and a
        ws.Reader on it, the handshake done; BoxError when it cannot be opened. The caller closes the socket."""
        from . import ws

        try:
            raw = socket.create_connection((self._host, self._port), timeout=timeout)
        except OSError:
            raise BoxError("k8s_unreachable", "the Kubernetes API cannot be reached") from None
        try:
            sock = self._context.wrap_socket(raw, server_hostname=self._host)
        except (OSError, ssl.SSLError):
            raw.close()
            raise BoxError("k8s_unreachable", "the Kubernetes API cannot be reached") from None
        host = self._host if ":" not in self._host else f"[{self._host}]"
        reader = ws.Reader(sock.recv, sock.settimeout)
        try:
            ws.client_handshake(sock.sendall, reader, host=f"{host}:{self._port}", path=self._prefix + path,
                                protocol=protocol, headers={"Authorization": self._auth(), "User-Agent": USER_AGENT},
                                deadline=time.monotonic() + timeout)
        except ws.WsError as exc:
            sock.close()
            code = exc.code.split(":", 1)[1] if exc.code.startswith("refused:") else "?"
            raise BoxError("k8s_refused", f"the Kubernetes API refused the stream ({code})") from None
        except (OSError, ssl.SSLError, TimeoutError, ws.WsClosed):
            sock.close()
            raise BoxError("k8s_unreachable", "the stream's connection to the Kubernetes API failed") from None
        return sock, reader


class _Reader:
    """Bytes from a socket, each read bounded by the deadline."""

    def __init__(self, sock: socket.socket, deadline: float) -> None:
        self._sock, self._deadline, self._buf = sock, deadline, bytearray()

    def _more(self) -> None:
        left = self._deadline - time.monotonic()
        if left <= 0:
            raise TimeoutError
        self._sock.settimeout(left)
        piece = self._sock.recv(65_536)
        if not piece:
            raise OSError("closed")
        self._buf += piece

    def take(self, n: int) -> bytes:
        while len(self._buf) < n:
            self._more()
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def until(self, mark: bytes, limit: int) -> bytes:
        while mark not in self._buf:
            if len(self._buf) > limit:
                raise ValueError("header too long")
            self._more()
        i = self._buf.index(mark) + len(mark)
        out = bytes(self._buf[:i])
        del self._buf[:i]
        return out

    def frame(self) -> tuple[int, bytes]:
        try:
            b0, b1 = self.take(2)
        except OSError:
            return 0x8, b""  # the server closed the connection: the command's output ended
        opcode, length = b0 & 0x0F, b1 & 0x7F
        if length == 126:
            length = struct.unpack(">H", self.take(2))[0]
        elif length == 127:
            length = struct.unpack(">Q", self.take(8))[0]
        if length > MAX_ANSWER:
            raise ValueError("frame too large")
        mask = self.take(4) if b1 & 0x80 else None
        data = self.take(length)
        if mask:
            data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        return opcode, data


def _send_frame(sock: socket.socket, opcode: int, payload: bytes) -> None:
    """A client frame: final, masked as RFC 6455 requires of a client."""
    mask = secrets.token_bytes(4)
    head = bytes([0x80 | opcode])
    n = len(payload)
    head += bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n)
    sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))


def _exit_code(data: bytes) -> int | None:
    """The exit code in the error channel's metav1.Status: 0 for Success, the ExitCode cause for a non-zero one."""
    try:
        status = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    if not isinstance(status, dict):
        return None
    if status.get("status") == "Success":
        return 0
    for cause in ((status.get("details") or {}).get("causes") or []):
        if isinstance(cause, dict) and cause.get("reason") == "ExitCode" and str(cause.get("message", "")).isdigit():
            return min(255, int(cause["message"]))
    return None


# --- commands ----------------------------------------------------------------------------------------------------------


def parse_command(command: Any) -> list[str]:
    """A command's words, or BoxRefused 400 command_refused naming the rule it breaks (never the command)."""
    def refuse(detail: str) -> BoxRefused:
        return BoxRefused(400, "command_refused", detail)

    if not isinstance(command, str) or not 1 <= len(command) <= COMMAND_MAX or not command.strip():
        raise refuse(f"command is 1 to {COMMAND_MAX} characters")
    if any(ch in SHELL_CHARS for ch in command) or any(unicodedata.category(ch) in ("Cc", "Cs") for ch in command):
        raise refuse("no shell: a command has no ; & | ` $ < > ( ) { } or control character")
    try:
        argv = shlex.split(command)
    except ValueError:
        raise refuse("the command's quotes do not close") from None
    if not argv or len(argv) > ARGS_MAX or any(len(a) > ARG_MAX for a in argv):
        raise refuse(f"a command is 1 to {ARGS_MAX} words of at most {ARG_MAX} characters")
    if argv[0] not in COMMANDS:
        raise refuse(f"the command is one of {', '.join(sorted(COMMANDS))}")
    for arg in argv[1:]:
        if ".." in arg.split("/") or ".." in arg.split("="):
            raise refuse("no argument climbs out of a folder ('..')")
        path = arg.split("=", 1)[1] if arg.startswith("-") and "=" in arg else arg
        if path.startswith("/") and not any(path == r or path.startswith(r + "/") for r in PATH_ROOTS):
            raise refuse("an absolute path is under /workspace or /tmp")
        if path.startswith("~"):
            raise refuse("an absolute path is under /workspace or /tmp")
    if argv[0] == "git":
        if len(argv) < 2 or argv[1] not in GIT_SUBCOMMANDS:
            raise refuse(f"git runs only {', '.join(sorted(GIT_SUBCOMMANDS))}")
        if any(a == r or a.startswith(r + "=") for a in argv[2:] for r in GIT_REFUSED):
            raise refuse("git takes no option that runs a program or writes a file")
    return argv


# --- the rows ----------------------------------------------------------------------------------------------------------

_BOX_COLUMNS = ("box_id, agent_id, run_id, target, k8s_namespace, k8s_job_name, pod_name, status, exit_code,"
                " command_summary, created_by, dry_run, log_lines_read, started_at, finished_at, created_at, updated_at")


def _time(value: Any) -> str | None:
    return None if value is None else iso_utc(value)


def _box(row: dict) -> dict:
    out = dict(row)
    out["dry_run"] = bool(out["dry_run"])
    out["log_lines_read"] = int(out["log_lines_read"])
    out["exit_code"] = None if out["exit_code"] is None else int(out["exit_code"])
    for key in ("started_at", "finished_at", "created_at", "updated_at"):
        out[key] = _time(out[key])
    return out


def check_box_id(value: Any) -> str:
    if not isinstance(value, str) or not BOX_ID.match(value):
        raise BoxRefused(400, "invalid_box_id", "a box id is bx- and 8 to 64 lower-case hex digits")
    return value


def get_box(store: WorkbenchStore, box_id: str) -> dict | None:
    rows = store._rows(f"SELECT {_BOX_COLUMNS} FROM box_executions WHERE box_id = ?", (check_box_id(box_id),))
    return _box(rows[0]) if rows else None


def _need(store: WorkbenchStore, box_id: str) -> dict:
    box = get_box(store, box_id)
    if box is None:
        raise WorkbenchNotFound("no such box")
    return box


def box_events(store: WorkbenchStore, box_id: str, after_seq: int = 0, limit: int = EVENTS_DEFAULT) -> list[dict]:
    rows = store._rows("SELECT seq, kind, line, created_at FROM box_events WHERE box_id = ? AND seq > ?"
                       " ORDER BY seq LIMIT ?", (box_id, after_seq, limit))
    return [{"seq": int(r["seq"]), "kind": r["kind"], "line": r["line"], "created_at": iso_utc(r["created_at"])}
            for r in rows]


def _last_seq(store: WorkbenchStore, box_id: str) -> int:
    rows = store._rows("SELECT MAX(seq) AS seq FROM box_events WHERE box_id = ?", (box_id,))
    return int(rows[0]["seq"] or 0) if rows else 0


def _clean(text: str, secrets: Sequence[str] = ()) -> str:
    """One stored line: control characters but tab as '?', the known secrets and anything shaped like a key redacted,
    at most LINE_MAX."""
    text = "".join("?" if unicodedata.category(ch) in ("Cc", "Cs") and ch != "\t" else ch for ch in text)
    return redact(redact_box_tokens(text), secrets)[:LINE_MAX]


def _append(store: WorkbenchStore, box_id: str, kind: str, line: str, now: datetime.datetime,
            secrets: Sequence[str] = ()) -> None:
    store._insert("box_events", {"box_id": box_id, "kind": kind, "line": _clean(line, secrets), "created_at": now})


def _key_open(lines: Sequence[str]) -> bool:
    """Whether `lines` end inside a private key: a BEGIN line not yet followed by its END."""
    inside = False
    for line in lines:
        for mark in re.finditer(f"{PEM_BEGIN.pattern}|{PEM_END.pattern}", line):
            inside = mark.group().startswith("-----BEGIN")
    return inside


def scrub_private_keys(lines: Sequence[str], inside: bool = False) -> list[str]:
    """`lines` with each PEM or PGP private key, its BEGIN line to its END line, as one PRIVATE_KEY line; `inside`
    when the lines start within a key whose BEGIN line came before (its marker is then already kept). A key whose END
    never comes runs to the end of the lines: nothing after an unclosed BEGIN is kept."""
    out: list[str] = []
    for line in lines:
        kept, rest = "", line
        while rest:
            if inside:
                end = PEM_END.search(rest)
                if end is None:
                    rest = ""
                    break
                inside, rest = False, rest[end.end():]
                continue
            begin = PEM_BEGIN.search(rest)
            if begin is None:
                kept, rest = kept + rest, ""
                break
            kept += rest[:begin.start()] + PRIVATE_KEY
            inside, rest = True, rest[begin.end():]
        if kept or (not line and not inside):
            out.append(kept)
    return out


def job_name(agent_id: str, box_id: str) -> str:
    """`hub-box-<agent>-<8 hex of the box id>`, a DNS-1123 label of at most 63 characters."""
    base = "hub-box-" + agent_id.replace("_", "-")
    if len(base) > 54:
        base = base[:45].rstrip("-") + "-" + hashlib.sha256(agent_id.encode()).hexdigest()[:8]
    return f"{base}-{box_id[3:11]}"


def manifests_for_box(manifests: dict, name: str, box_id: str, namespace: str, agent_id: str) -> tuple[dict, dict]:
    """box_runner's Job and NetworkPolicy, named and labelled for one box in `namespace`; nothing else changes."""
    job, policy = copy.deepcopy(manifests["job"]), copy.deepcopy(manifests["network_policy"])
    labels = {**job["metadata"]["labels"], "app.kubernetes.io/instance": name, BOX_LABEL: box_id}
    job["metadata"].update({"name": name, "namespace": namespace, "labels": labels,
                            "annotations": {"hub-box/agent-id": agent_id}})
    job["spec"]["template"]["metadata"]["labels"] = dict(labels)
    pod = job["spec"]["template"]["spec"]
    for volume in pod.get("volumes", []):  # spec 0058: the box token's Secret is the box's own
        for source in (volume.get("projected") or {}).get("sources", []):
            if "secret" in source:
                source["secret"]["name"] = token_secret_name(name)
    for container in pod["containers"]:
        if container["name"] == CONTAINER:
            container["env"].append({"name": "HUB_BOX_ID", "value": box_id})
    policy["metadata"].update({"name": f"{name}-egress"[:63].rstrip("-"), "namespace": namespace, "labels": dict(labels)})
    policy["spec"]["podSelector"] = {"matchLabels": {BOX_LABEL: box_id}}
    return job, policy


# --- the controller ----------------------------------------------------------------------------------------------------


class BoxController:
    """The boxes of one loop-engine: off (dry runs only) unless `live` with a `client`."""

    def __init__(self, *, live: bool = False, client: K8sClient | None = None, namespace: str = NAMESPACE,
                 target: str = "c1", max_active: int = DEFAULT_MAX_ACTIVE,
                 clock: Callable[[], datetime.datetime] = utc_now, timer: Callable[[], float] = time.monotonic,
                 secrets: Sequence[str] = (), tokens: BoxTokens | None = None, watch_image: str | None = None,
                 watch_default: bool = False,
                 governance_factory: Callable[[], Any] | None = None) -> None:
        if live and client is None:
            raise BoxError("k8s_misconfigured", "live boxes need a Kubernetes API client")
        if not K8S_NAME.match(namespace or ""):
            raise BoxError("k8s_misconfigured", f"{NAMESPACE_ENV} is a Kubernetes namespace name")
        if target not in CLUSTER_TARGETS:
            raise BoxError("k8s_misconfigured", f"{TARGET_ENV} is c1 or local")
        if type(max_active) is not int or not 1 <= max_active <= 50:
            raise BoxError("k8s_misconfigured", f"{MAX_ACTIVE_ENV} is a whole number from 1 to 50")
        self.live, self._client = live, client
        self.namespace, self.target, self.max_active = namespace, target, max_active
        self._clock, self._timer = clock, timer
        self._runtime_secrets = tuple(s for s in secrets if isinstance(s, str) and s)
        if watch_image is not None and not PINNED_IMAGE.match(watch_image):
            raise BoxError("k8s_misconfigured", f"{WATCH_IMAGE_ENV} is an image pinned by digest")
        if watch_default and watch_image is None:
            raise BoxError("k8s_misconfigured", f"{WATCH_DEFAULT_ENV}=1 needs {WATCH_IMAGE_ENV}")
        self.tokens, self.watch_image, self.watch_default = tokens, watch_image, watch_default
        self.governance_factory = governance_factory
        self._heartbeats: dict[str, datetime.datetime] = {}  # spec 0058: in memory, gone at a restart

    def _secrets(self) -> tuple[str, ...]:
        """What a line or a refusal is redacted of: the ServiceAccount tokens read and the runtime secrets given."""
        known = self._client.known_secrets() if self._client is not None else ()
        return (*known, *self._runtime_secrets)

    def _append(self, store: WorkbenchStore, box_id: str, kind: str, line: str, now: datetime.datetime) -> None:
        _append(store, box_id, kind, line, now, self._secrets())

    def _refused(self, status: int, exc: BoxError) -> BoxRefused:
        return BoxRefused(status, exc.code, redact(exc.detail, self._secrets()))

    @classmethod
    def from_env(cls, live: bool | None = None, environ: Mapping[str, str] | None = None,
                 secrets: Sequence[str] = (), tokens: BoxTokens | None = None) -> BoxController:
        """The controller the environment names; live only when asked (`live`, or LOOP_ENGINE_ALLOW_LIVE_BOXES=1), and
        then with the API server's address, the ServiceAccount's token and CA, or BoxError. `secrets` (serve's tokens)
        and the PostgreSQL DSN, when set, are redacted from every line and refusal."""
        env = os.environ if environ is None else environ
        on = (str(env.get(LIVE_ENV, "") or "") == "1") if live is None else live
        namespace = str(env.get(NAMESPACE_ENV, "") or "").strip() or NAMESPACE
        target = str(env.get(TARGET_ENV, "") or "").strip() or "c1"
        raw = str(env.get(MAX_ACTIVE_ENV, "") or "").strip()
        if raw and not raw.isdigit():
            raise BoxError("k8s_misconfigured", f"{MAX_ACTIVE_ENV} is a whole number from 1 to 50")
        max_active = int(raw) if raw else DEFAULT_MAX_ACTIVE
        client = None
        if on:
            sa = str(env.get(SA_DIR_ENV, "") or "").strip() or SA_DIR
            client = K8sClient(str(env.get(API_ENV, "") or "").strip() or K8S_API,
                               token_file=os.path.join(sa, "token"), ca_file=os.path.join(sa, "ca.crt"))
        dsn = str(env.get(PG_DSN_ENV, "") or "")
        watch_image = str(env.get(WATCH_IMAGE_ENV, "") or "").strip() or None
        watch_default = str(env.get(WATCH_DEFAULT_ENV, "") or "") == "1"
        return cls(live=on, client=client, namespace=namespace, target=target, max_active=max_active,
                   secrets=(*secrets, dsn), tokens=tokens, watch_image=watch_image, watch_default=watch_default)

    def _now(self) -> datetime.datetime:
        return self._clock()

    # --- reads --------------------------------------------------------------------------------------------------------

    def _active(self, store: WorkbenchStore) -> int:
        rows = store._rows("SELECT COUNT(*) AS n FROM box_executions WHERE dry_run = ? AND status IN (?, ?, ?)",
                           (store._param(False), *ACTIVE))
        return int(rows[0]["n"])

    def status(self, store: WorkbenchStore) -> dict:
        return {"live_enabled": self.live, "target": self.target, "target_namespace": self.namespace,
                "active_count": self._active(store), "max_active": self.max_active,
                "box_tokens_enabled": self.tokens is not None, "watch_default_enabled": self.watch_default,
                "watch_available": self.watch_image is not None}

    def list_boxes(self, store: WorkbenchStore, *, agent_id: str | None = None, status: str | None = None,
                   limit: int = LIST_DEFAULT) -> dict:
        if agent_id is not None:
            check_slug(agent_id, "agent_id")
        if status is not None and status not in STATUSES:
            raise BoxRefused(400, "invalid_query", f"status is one of {', '.join(STATUSES)}")
        if type(limit) is not int or not 1 <= limit <= LIST_MAX:
            raise BoxRefused(400, "invalid_query", f"limit is a whole number from 1 to {LIST_MAX}")
        if self.live:  # the active ones read again, so the list says what the cluster says
            for row in store._rows("SELECT box_id FROM box_executions WHERE dry_run = ? AND status IN (?, ?, ?)"
                                   " ORDER BY created_at DESC LIMIT ?", (store._param(False), *ACTIVE, self.max_active)):
                with contextlib.suppress(BoxError):
                    self._refresh(store, _need(store, row["box_id"]))
        rows = store._rows(
            f"SELECT {_BOX_COLUMNS} FROM box_executions WHERE (CAST(? AS TEXT) IS NULL OR agent_id = CAST(? AS TEXT))"
            " AND (CAST(? AS TEXT) IS NULL OR status = CAST(? AS TEXT)) ORDER BY created_at DESC, box_id LIMIT ?",
            (agent_id, agent_id, status, status, limit))
        boxes = [_box(r) for r in rows]
        return {"boxes": boxes, "count": len(boxes), "limit": limit, "live_enabled": self.live,
                "active_count": self._active(store), "filters": {"agent_id": agent_id, "status": status}}

    def detail(self, store: WorkbenchStore, box_id: str, *, after_seq: int = 0, limit: int = EVENTS_DEFAULT) -> dict:
        box = _need(store, box_id)
        refresh_error = None
        if self.live and not box["dry_run"] and box["status"] not in FINAL:
            try:
                self._refresh(store, box)
            except BoxError as exc:
                refresh_error = exc.code
            box = _need(store, box_id)
        events = box_events(store, box_id, after_seq, limit)
        return {"box": box, "events": events, "last_seq": events[-1]["seq"] if events else after_seq,
                "more": len(events) == limit, "live_enabled": self.live, "refresh_error": refresh_error}

    # --- a launch -----------------------------------------------------------------------------------------------------

    def launch(self, store: WorkbenchStore, body: Any, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        if not isinstance(body, dict) or "agent_id" not in body \
                or set(body) - {"agent_id", "run_id", "dry_run", "template_id", "watch"}:
            raise BoxRefused(400, "invalid_body",
                             'the body is {"agent_id", "run_id"?, "dry_run"?, "template_id"?, "watch"?} and nothing else')
        watch = body.get("watch", self.watch_default)
        if type(watch) is not bool:
            raise BoxRefused(400, "invalid_body", "watch is true or false")
        if watch and self.watch_image is None:
            raise BoxRefused(409, "watch_unavailable", f"the watch sidecar needs {WATCH_IMAGE_ENV}, an image pinned by"
                             " digest; launch without watch")
        agent_id = check_slug(body["agent_id"], "agent_id")
        if self.governance_factory is not None:
            with contextlib.closing(self.governance_factory()) as gov_store:
                blocked = check_launch_allowed(gov_store, agent_id)
            if blocked is not None:
                extra = {"agent_id": blocked["agent_id"]}
                if "state" in blocked:
                    extra["state"] = blocked["state"]
                if "rule" in blocked:
                    extra["rule"] = blocked["rule"]
                raise BoxRefused(blocked["status"], blocked["error"], blocked["detail"], extra=extra)
        run_id, dry_run = body.get("run_id"), body.get("dry_run", False)
        if run_id is not None and (not isinstance(run_id, str) or not RUN_ID.match(run_id)):
            raise BoxRefused(400, "invalid_body", "run_id is null or a run id")
        if type(dry_run) is not bool:
            raise BoxRefused(400, "invalid_body", "dry_run is true or false")
        template_id = body.get("template_id")
        if template_id is not None and (not isinstance(template_id, str) or not TEMPLATE_ID.match(template_id)):
            raise BoxRefused(400, "invalid_body", "template_id is null or a box template id (bt- and 16 hex digits)")
        agent = store.get_agent(agent_id)
        if agent is None:
            raise WorkbenchNotFound("no such agent")
        template = None if template_id is None else BoxTemplates().get(store, template_id)  # spec 0050
        spec = box_spec(agent, template=template, box_token=self.tokens is not None,
                        watch_image=self.watch_image if watch else None)
        if spec["manifests"] is None:
            raise BoxRefused(409, "no_box_configured", "the agent's box_runtime is none: it runs in the engine, with no box")
        if not dry_run and not self.live:
            raise BoxRefused(503, "boxes_disabled", "live boxes are off: serve was started without --allow-live-boxes"
                             f" ({LIVE_ENV}=1); a dry run builds the manifests and applies nothing")
        target = agent["box_target"]
        if not dry_run:
            if self.target == "local":
                target = "local"
            elif target != self.target:
                raise BoxRefused(409, "target_not_attached",
                                 f"the agent's box target is {target}; this loop-engine launches boxes on {self.target}")
        box_id = "bx-" + secrets.token_hex(8)
        name = job_name(agent_id, box_id)
        job, policy = manifests_for_box(spec["manifests"], name, box_id, self.namespace, agent_id)
        now = self._now()
        mode = "dry run" if dry_run else "live"
        with store._tx():
            if not dry_run and self._active(store) >= self.max_active:
                raise BoxRefused(409, "too_many_boxes", f"{self.max_active} live boxes are active; stop one first")
            store._insert("box_executions", {
                "box_id": box_id, "agent_id": agent_id, "run_id": run_id, "target": target,
                "k8s_namespace": self.namespace, "k8s_job_name": name, "pod_name": None, "status": "queued",
                "exit_code": None,
                "command_summary": f"{WATCH_MARK if watch else ''}{spec['image']} ({' '.join(spec['command'])})"[:SUMMARY_MAX],
                "created_by": actor, "dry_run": dry_run, "log_lines_read": 0, "started_at": None, "finished_at": None,
                "created_at": now, "updated_at": now,
            })
            self._append(store, box_id, "lifecycle", f"queued by {actor}: agent {agent_id}, target {target}, namespace"
                    f" {self.namespace}, Job {name} ({mode})", now)
            store.record_box_change(box_id, "created", f"agent {agent_id}; target {target}; {mode}"
                                    + (f"; template {template_id}" if template_id else ""), actor=actor)
        checks = f"{spec['checks_passed']}/{spec['checks_total']} security checks pass"
        if dry_run:
            with store._tx():
                self._append(store, box_id, "lifecycle", f"dry run: Job {name} and NetworkPolicy {policy['metadata']['name']}"
                        f" built, {checks}{'' if spec['image_pinned'] else '; the image is not pinned by digest'}", now)
                if self.tokens is not None:
                    self._append(store, box_id, "lifecycle", "dry run: no box token was minted", now)
                self._append(store, box_id, "lifecycle", "dry run: nothing was applied to a cluster; the box ends here", now)
                self._set(store, box_id, ("queued",), status="succeeded", started_at=now, finished_at=now)
            return self.detail(store, box_id)
        with store._tx():
            self._set(store, box_id, ("queued",), status="creating")
            self._append(store, box_id, "lifecycle", f"applying NetworkPolicy {policy['metadata']['name']} and Job {name}"
                    f" ({checks})", now)
        secret = None
        if self.tokens is not None:  # spec 0058: minted now, handed to the cluster only, never kept or shown
            from .box_auth import DEFAULT_SCOPES

            if spec.get("egress_policy") == "https_allowlist":
                mint_scopes = DEFAULT_SCOPES
                mint_hosts = template.get("allowed_hosts") if isinstance(template, dict) else None
            else:
                mint_scopes = tuple(s for s in DEFAULT_SCOPES if s != "box:egress")
                mint_hosts = None
            token, claims = self.tokens.mint(
                box_id,
                agent_id,
                run_id,
                scopes=mint_scopes,
                allowed_hosts=mint_hosts,
            )
            secret = token_secret(job, token)
            del token
            with store._tx():
                self._append(store, box_id, "lifecycle", f"box token minted: jti {claims['jti']}, scopes"
                             f" {' '.join(claims['scopes'])}, expires at {iso_utc(datetime.datetime.fromtimestamp(claims['exp'], datetime.timezone.utc))}"
                             f"; mounted read-only from Secret {secret['metadata']['name']}", now)
        failure = self._apply(job, policy, secret)
        if failure and self.tokens is not None:
            self.tokens.revoke_box(box_id)
        with store._tx():
            if failure:
                self._append(store, box_id, "lifecycle", failure, self._now())
                self._set(store, box_id, ("creating",), status="failed", finished_at=self._now())
            else:
                self._append(store, box_id, "lifecycle", f"Job {name} created; waiting for its pod", self._now())
        if not failure:
            with contextlib.suppress(BoxError):
                self._refresh(store, _need(store, box_id))
        return self.detail(store, box_id)

    def _apply(self, job: dict, policy: dict, secret: dict | None = None) -> str | None:
        """Create the NetworkPolicy, then (spec 0058) the box token's Secret, then the Job; the sentence of the first
        refusal, or None. What was made before a refusal is removed again."""
        ns = self.namespace
        policies = f"/apis/networking.k8s.io/v1/namespaces/{ns}/networkpolicies"
        secrets_path = f"/api/v1/namespaces/{ns}/secrets"

        def undo(*, with_secret: bool) -> None:
            with contextlib.suppress(BoxError):
                self._client.call("DELETE", f"{policies}/{policy['metadata']['name']}")  # type: ignore[union-attr]
            if with_secret and secret is not None:
                with contextlib.suppress(BoxError):
                    self._client.call("DELETE", f"{secrets_path}/{secret['metadata']['name']}")  # type: ignore[union-attr]

        try:
            status, _ = self._client.json("POST", policies, policy)  # type: ignore[union-attr]
            if status not in (200, 201):
                return f"the Kubernetes API refused the NetworkPolicy ({status}); nothing was started"
            if secret is not None:
                status, _ = self._client.json("POST", secrets_path, secret)  # type: ignore[union-attr]
                if status not in (200, 201):
                    undo(with_secret=False)
                    return (f"the Kubernetes API refused the box token's Secret ({status}); its NetworkPolicy was removed"
                            " again and nothing was started")
            status, _ = self._client.json("POST", f"/apis/batch/v1/namespaces/{ns}/jobs", job)  # type: ignore[union-attr]
            if status not in (200, 201):
                undo(with_secret=True)
                extra = " and token Secret were" if secret is not None else " was"
                return f"the Kubernetes API refused the Job ({status}); its NetworkPolicy{extra} removed again"
        except BoxError as exc:
            return f"the box could not be applied: {redact(exc.detail, self._secrets())}"
        return None

    # --- watching -----------------------------------------------------------------------------------------------------

    def _set(self, store: WorkbenchStore, box_id: str, current: tuple[str, ...], **fields: Any) -> None:
        """Change the box where it is still in one of `current`; _Stale otherwise."""
        fields["updated_at"] = self._now()
        sets = ", ".join(f"{k} = ?" for k in fields)
        marks = ", ".join("?" for _ in current)
        changed = store._write(f"UPDATE box_executions SET {sets} WHERE box_id = ? AND status IN ({marks})",
                               tuple(store._param(v) for v in fields.values()) + (box_id, *current))
        if changed != 1:
            raise _Stale()

    def _refresh(self, store: WorkbenchStore, box: dict) -> None:
        """Read the box's pod and log once and keep what is new; BoxError when the API cannot be asked."""
        if not self.live or box["dry_run"] or box["status"] in FINAL:
            return
        client = self._client
        ns, job, box_id = box["k8s_namespace"], box["k8s_job_name"], box["box_id"]
        selector = urllib.parse.quote(f"{BOX_LABEL}={box_id}", safe="")
        status, pods = client.json("GET", f"/api/v1/namespaces/{ns}/pods?labelSelector={selector}")  # type: ignore[union-attr]
        if status != 200 or not isinstance(pods, dict):
            raise BoxError("k8s_refused", f"the Kubernetes API answered {status} for the box's pod")
        items = [p for p in pods.get("items") or [] if isinstance(p, dict)]
        now = self._now()
        if not items:
            gone, _ = client.json("GET", f"/apis/batch/v1/namespaces/{ns}/jobs/{job}")  # type: ignore[union-attr]
            if gone == 404 and box["status"] != "queued":
                with contextlib.suppress(_Stale), store._tx():
                    self._set(store, box_id, (box["status"],), status="failed", finished_at=now)
                    self._append(store, box_id, "lifecycle", f"the Job {job} is gone (deleted outside the hub, or past its"
                            " TTL); the box ends failed", now)
            return
        pod = sorted(items, key=lambda p: str((p.get("metadata") or {}).get("creationTimestamp", "")))[-1]
        pod_name = str((pod.get("metadata") or {}).get("name", ""))
        if not POD_NAME.match(pod_name):
            raise BoxError("k8s_refused", "the Kubernetes API named a pod that is not a pod name")
        phase = str((pod.get("status") or {}).get("phase", ""))
        new_status = {"Pending": "creating", "Running": "running", "Succeeded": "succeeded", "Failed": "failed"}.get(
            phase, box["status"])
        exit_code, waiting = _container_state(pod)
        lines: list[str] = []
        read, taken = box["log_lines_read"], 0
        if phase in ("Running", "Succeeded", "Failed"):
            code, raw = client.call(  # type: ignore[union-attr]
                "GET", f"/api/v1/namespaces/{ns}/pods/{pod_name}/log?container={CONTAINER}&limitBytes={LOG_MAX_BYTES}",
                accept="text/plain", max_bytes=LOG_MAX_BYTES)
            if code == 200:
                text = raw.decode("utf-8", errors="replace")
                every = text.split("\n") if text else []
                # While the pod runs its last line may be half written: only whole lines are kept until it ends.
                if every and (phase == "Running" or text.endswith("\n")):
                    every = every[:-1]
                fresh = every[read:read + LOG_LINES_PER_READ]
                taken = len(fresh)
                lines = scrub_private_keys(fresh, _key_open(every[:read]))
        events: list[tuple[str, str]] = []
        if pod_name != box["pod_name"]:
            events.append(("lifecycle", f"pod {pod_name} scheduled"))
        if new_status != box["status"]:
            what = {"creating": "pending", "running": "running", "succeeded": "succeeded", "failed": "failed"}[new_status]
            extra = f" ({waiting})" if waiting and new_status == "creating" else ""
            extra += f", exit {exit_code}" if new_status in FINAL and exit_code is not None else ""
            events.append(("lifecycle", f"pod {pod_name} is {what}{extra}"))
        events.extend(("stdout", line) for line in lines)
        if not events and not taken:
            return
        fields: dict[str, Any] = {"pod_name": pod_name, "status": new_status, "log_lines_read": read + taken}
        if new_status in ("running", "succeeded", "failed") and box["started_at"] is None:
            fields["started_at"] = now
        if new_status in FINAL:
            fields["finished_at"] = now
            fields["exit_code"] = exit_code
            if self.tokens is not None:  # spec 0058: an ended box's tokens are refused at once
                self.tokens.revoke_box(box_id)
        with contextlib.suppress(_Stale), store._tx():
            fields["updated_at"] = now
            sets = ", ".join(f"{k} = ?" for k in fields)
            changed = store._write(f"UPDATE box_executions SET {sets} WHERE box_id = ? AND status = ? AND log_lines_read = ?",
                                   tuple(store._param(v) for v in fields.values()) + (box_id, box["status"], read))
            if changed != 1:
                raise _Stale()
            for kind, line in events:
                self._append(store, box_id, kind, line, now)

    # --- commands and stopping ----------------------------------------------------------------------------------------

    def exec(self, store: WorkbenchStore, box_id: str, body: Any, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        if not isinstance(body, dict) or len(body) != 1 or not set(body) <= {"command", "note"}:
            raise BoxRefused(400, "invalid_body", 'the body is {"command": "..."} or {"note": "..."}')
        box = _need(store, box_id)
        last = _last_seq(store, box_id)
        if "note" in body:
            note = body["note"]
            if not isinstance(note, str) or not 1 <= len(note) <= NOTE_MAX or not note.strip() or any(
                    unicodedata.category(ch) in ("Cc", "Cs") for ch in note):
                raise BoxRefused(400, "invalid_body", f"a note is one line of 1 to {NOTE_MAX} characters")
            with store._tx():
                self._append(store, box_id, "terminal", f"# {note}", self._now())
                store.record_box_change(box_id, "executed", "note", actor=actor)
            return {"box": _need(store, box_id), "events": box_events(store, box_id, last), "exit_code": None,
                    "duration_ms": None}
        argv = parse_command(body["command"])
        if box["dry_run"] or not self.live:
            raise BoxRefused(409, "box_not_running", "a dry run, or a box with live boxes off, has no pod to run it in")
        with contextlib.suppress(BoxError):
            self._refresh(store, box)
        box = _need(store, box_id)
        if box["status"] != "running" or not box["pod_name"]:
            raise BoxRefused(409, "box_not_running", f"the box is {box['status']}; a command runs in a running box")
        shown = shlex.join(argv)
        with store._tx():
            self._append(store, box_id, "terminal", f"$ {shown}", self._now())
            store.record_box_change(box_id, "executed", f"command {argv[0]}", actor=actor)
        query = urllib.parse.urlencode([("container", CONTAINER), ("stdout", "true"), ("stderr", "true"),
                                        *[("command", a) for a in argv]])
        started = self._timer()
        try:
            out, err, code, cut = self._client.exec(  # type: ignore[union-attr]
                f"/api/v1/namespaces/{box['k8s_namespace']}/pods/{box['pod_name']}/exec?{query}")
        except BoxError as exc:
            with store._tx():
                self._append(store, box_id, "lifecycle", f"the command could not be run: {exc.detail}", self._now())
            raise self._refused(502, exc) from None
        ms = max(0, int(round((self._timer() - started) * 1000)))
        streams = [("stdout", line) for line in scrub_private_keys(out.decode("utf-8", errors="replace").splitlines())]
        streams += [("stderr", line) for line in scrub_private_keys(err.decode("utf-8", errors="replace").splitlines())]
        if len(streams) > EXEC_LINES_MAX:
            streams, cut = streams[:EXEC_LINES_MAX], True
        now = self._now()
        with store._tx():
            for kind, line in streams:
                self._append(store, box_id, kind, line, now)
            if cut:
                self._append(store, box_id, "lifecycle", f"[output cut at {EXEC_LINES_MAX} lines or 64 KiB]", now)
            self._append(store, box_id, "lifecycle", f"exit {'unknown' if code is None else code} · {ms} ms", now)
        return {"box": _need(store, box_id), "events": box_events(store, box_id, last), "exit_code": code,
                "duration_ms": ms}

    def stop(self, store: WorkbenchStore, box_id: str, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        box = _need(store, box_id)
        if box["status"] in FINAL:
            raise BoxRefused(409, "box_ended", f"the box is {box['status']}; nothing to stop")
        policy = f"{box['k8s_job_name']}-egress"[:63].rstrip("-")
        notes: list[str] = []
        if self.live and not box["dry_run"]:
            with contextlib.suppress(BoxError):
                self._refresh(store, box)  # the log's last lines, before the pod goes
            ns = box["k8s_namespace"]
            try:
                status, _ = self._client.json(  # type: ignore[union-attr]
                    "DELETE", f"/apis/batch/v1/namespaces/{ns}/jobs/{box['k8s_job_name']}",
                    {"apiVersion": "v1", "kind": "DeleteOptions", "propagationPolicy": "Background"})
                if status not in (200, 202, 404):
                    raise BoxError("k8s_refused", f"the Kubernetes API refused to delete the Job ({status})")
                status, _ = self._client.json(  # type: ignore[union-attr]
                    "DELETE", f"/apis/networking.k8s.io/v1/namespaces/{ns}/networkpolicies/{policy}")
                if status not in (200, 202, 404):
                    notes.append(f"the NetworkPolicy {policy} was not deleted ({status})")
                if self.tokens is not None:  # spec 0058: the token's Secret goes with the box
                    name = token_secret_name(box["k8s_job_name"])
                    status, _ = self._client.json("DELETE", f"/api/v1/namespaces/{ns}/secrets/{name}")  # type: ignore[union-attr]
                    if status not in (200, 202, 404):
                        notes.append(f"the box token's Secret {name} was not deleted ({status})")
            except BoxError as exc:
                with store._tx():
                    self._append(store, box_id, "lifecycle", f"stop failed: {exc.detail}", self._now())
                raise self._refused(502, exc) from None
        revoked = self.tokens.revoke_box(box_id) if self.tokens is not None else 0
        box = _need(store, box_id)
        if box["status"] in FINAL:  # it ended while the log was read: the Job is deleted all the same
            return self.detail(store, box_id)
        now = self._now()
        with store._tx():
            self._set(store, box_id, (box["status"],), status="stopped", finished_at=now)
            self._append(store, box_id, "lifecycle", f"stopped by {actor}: Job {box['k8s_job_name']} and its pod deleted,"
                    f" NetworkPolicy {policy} deleted", now)
            if self.tokens is not None:
                self._append(store, box_id, "lifecycle", f"box token revoked ({revoked} minted by this server)", now)
            for note in notes:
                self._append(store, box_id, "lifecycle", note, now)
            store.record_box_change(box_id, "updated", "stopped", actor=actor)
        return self.detail(store, box_id)

    # --- spec 0058: what a box's own token may do -------------------------------------------------------------------

    def heartbeat(self, store: WorkbenchStore, box_id: str, claims: dict) -> dict:
        """The box reported in: kept in memory; the first one of this server is a lifecycle line."""
        box = _need(store, box_id)
        now = self._now()
        first = box_id not in self._heartbeats
        self._heartbeats[box_id] = now
        if first:
            with store._tx():
                self._append(store, box_id, "lifecycle", "the box reported in with its token (first heartbeat)", now)
        return {"box_id": box_id, "status": box["status"], "received_at": iso_utc(now),
                "token_expires_at": iso_utc(datetime.datetime.fromtimestamp(claims["exp"], datetime.timezone.utc))}

    def last_heartbeat(self, box_id: str) -> str | None:
        seen = self._heartbeats.get(box_id)
        return None if seen is None else iso_utc(seen)

    def post_events(self, store: WorkbenchStore, box_id: str, body: Any) -> dict:
        """{"lines": [{"kind": "stdout" | "stderr", "line": "..."}]}: 1 to 50 of the box's own lines, each redacted and
        cut as a log line is, a private key kept as one redacted line."""
        if not isinstance(body, dict) or set(body) != {"lines"} or not isinstance(body["lines"], list) \
                or not 1 <= len(body["lines"]) <= EVENT_POST_MAX:
            raise BoxRefused(400, "invalid_body", f'the body is {{"lines": [...]}}, 1 to {EVENT_POST_MAX} lines')
        lines: list[tuple[str, str]] = []
        for item in body["lines"]:
            if not isinstance(item, dict) or set(item) != {"kind", "line"} or item["kind"] not in ("stdout", "stderr") \
                    or not isinstance(item["line"], str) or len(item["line"]) > LINE_MAX:
                raise BoxRefused(400, "invalid_body", f"each line is {{\"kind\": \"stdout\" | \"stderr\", \"line\"}}, at most"
                                 f" {LINE_MAX} characters")
            lines.append((item["kind"], item["line"]))
        _need(store, box_id)
        last = _last_seq(store, box_id)
        now = self._now()
        with store._tx():  # in order; a key across lines of one kind is one redacted line
            for kind, run in itertools.groupby(lines, key=lambda kl: kl[0]):
                for line in scrub_private_keys([text for _, text in run]):
                    self._append(store, box_id, kind, line, now)
        return {"box_id": box_id, "appended": len(box_events(store, box_id, last, EVENTS_MAX)),
                "last_seq": _last_seq(store, box_id)}


def token_secret(job: dict, token: str) -> dict:
    """Spec 0058: the box token's Secret, immutable, named and labelled for the box's Job."""
    meta = job["metadata"]
    return {"apiVersion": "v1", "kind": "Secret", "type": "Opaque", "immutable": True,
            "metadata": {"name": token_secret_name(meta["name"]), "namespace": meta["namespace"],
                         "labels": dict(meta["labels"])},
            "stringData": {TOKEN_SECRET_KEY: token}}


def has_watch(box: dict) -> bool:
    """Spec 0058: whether the box was launched with the watch sidecar."""
    return str(box.get("command_summary") or "").startswith(WATCH_MARK)


def _container_state(pod: dict) -> tuple[int | None, str | None]:
    """The box container's exit code once it terminated, and why it waits (ImagePullBackOff, ...) while it does."""
    for status in ((pod.get("status") or {}).get("containerStatuses") or []):
        if not isinstance(status, dict) or status.get("name") != CONTAINER:
            continue
        state = status.get("state") or {}
        term = state.get("terminated") or {}
        code = term.get("exitCode")
        reason = (state.get("waiting") or {}).get("reason")
        return (min(255, max(0, code)) if type(code) is int else None,
                str(reason)[:64] if isinstance(reason, str) and re.fullmatch(r"[A-Za-z]{1,64}", reason) else None)
    return None, None
