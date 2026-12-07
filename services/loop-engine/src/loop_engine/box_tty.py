"""An agent box's interactive terminal (spec 0058): a PTY session with stdin, stdout and resize, relayed over an RFC 6455
WebSocket or read and written over plain HTTP. Standard library only (`pty`-free `os.openpty`, `selectors`, `socket`).

**Off by default.** LOOP_ENGINE_BOX_TTY names the transport: `off` (the default; every terminal route is 503
`tty_disabled`), `k8s` (needs live boxes: the box's pod's `exec` subresource with stdin and a tty, over the API server's
`v4.channel.k8s.io` WebSocket, as the box's own UID 1000 in its own container) or `local` (a developer's machine and CI
only, refused by serve on a host other than loopback: a PTY on this machine running LOOP_ENGINE_BOX_TTY_SHELL, default
/bin/sh, in an empty temporary folder with an environment of PATH, HOME, TERM and LANG only, never this server's).

**A session.** `open` (an admin's POST) starts one for a box: `k8s` needs the box running; `local` any box not stopped.
At most MAX_PER_BOX a box and MAX_SESSIONS in all. A pump thread copies the terminal's output into a ring of BUFFER_MAX
bytes, each byte at an offset that only grows, so a reader asks for what comes after the offset it saw (`read`, which may
wait up to WAIT_MAX_MS). `write` takes at most INPUT_MAX bytes a call, `resize` 1 to 500 columns and 1 to 200 rows. A
session closes on the terminal's end (its exit code kept), on `close`, after IDLE_TIMEOUT seconds with no input or output
read, or LIFETIME after it opened. The keys typed are never stored: only `opened` and `closed` lifecycle lines (who, the
transport, the size, why it closed, the bytes each way and the exit code) and a `box` row of the change trail.

**The WebSocket** (`relay`, which api.py runs after its 101 answer): a client's binary frame is stdin, a text frame JSON
`{"type": "input", "data"}` or `{"type": "resize", "cols", "rows"}`; the server sends output as binary frames and, at the
end, a text frame `{"type": "exit", "exit_code", "reason"}` and a close frame. Frames are at most FRAME_MAX bytes (1009
otherwise), a client's must be masked (1002 otherwise), and a ping is answered.
"""

from __future__ import annotations

import base64
import contextlib
import datetime
import errno
import fcntl
import json
import os
import re
import secrets
import selectors
import shutil
import signal
import socket
import ssl
import struct
import subprocess
import tempfile
import termios
import threading
import time
import urllib.parse
from typing import Any, Callable, Mapping

from . import ws
from .box_live import CONTAINER, BoxController, BoxError, BoxRefused, _append, _need, check_box_id
from .checkpoint import iso_utc
from .policy_gate import utc_now
from .workbench import WorkbenchStore, check_change_actor

MODE_ENV = "LOOP_ENGINE_BOX_TTY"
SHELL_ENV = "LOOP_ENGINE_BOX_TTY_SHELL"
MODES = ("off", "k8s", "local")
SESSION_ID = re.compile(r"^tty-[0-9a-f]{32}$")
MAX_PER_BOX = 2
MAX_SESSIONS = 8
BUFFER_MAX = 262_144
OUTPUT_PER_READ = 65_536
INPUT_MAX = 8192
FRAME_MAX = 65_536
WAIT_MAX_MS = 5000
IDLE_TIMEOUT = 300
LIFETIME = 3600
COLS_MAX, ROWS_MAX = 500, 200
DEFAULT_COLS, DEFAULT_ROWS = 80, 24
POLL = 0.2
# The k8s terminal: the agent-box image's login shell (its transcript for the watch sidecar), else a plain sh.
K8S_COMMAND = ("/bin/sh", "-c", "if [ -x /usr/local/bin/agent-box-entrypoint ]; then exec /usr/local/bin/agent-box-entrypoint"
               " --shell; fi; exec /bin/sh -i")


class TtyRefused(BoxRefused):
    """A terminal request refused: a status, a fixed code and a fixed sentence."""


def check_session_id(value: Any) -> str:
    if not isinstance(value, str) or not SESSION_ID.match(value):
        raise TtyRefused(400, "invalid_session_id", "a terminal session id is tty- and 32 lower-case hex digits")
    return value


def check_size(cols: Any, rows: Any) -> tuple[int, int]:
    if type(cols) is not int or type(rows) is not int or not 1 <= cols <= COLS_MAX or not 1 <= rows <= ROWS_MAX:
        raise TtyRefused(400, "invalid_body", f"cols is 1 to {COLS_MAX} and rows 1 to {ROWS_MAX}")
    return cols, rows


# --- the channels: one terminal each ------------------------------------------------------------------------------------


class Channel:
    """One terminal: bytes in and out, a size, an end."""

    exit_code: int | None = None

    def read(self, timeout: float) -> bytes | None:
        """Output, b'' at the terminal's end, or None when nothing came within `timeout` seconds."""
        raise NotImplementedError

    def write(self, data: bytes) -> None:
        raise NotImplementedError

    def resize(self, cols: int, rows: int) -> None:
        raise NotImplementedError

    def close(self) -> None:
        raise NotImplementedError


class LocalChannel(Channel):
    """A PTY on this machine running `argv` in an empty temporary folder, with a minimal environment."""

    def __init__(self, argv: list[str], cols: int, rows: int) -> None:
        self._dir = tempfile.mkdtemp(prefix="loop-engine-tty-")
        master, slave = os.openpty()
        self._set_size(master, cols, rows)
        env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": self._dir, "TERM": "xterm-256color", "LANG": "C.UTF-8",
               "PS1": "$ "}
        try:
            self._proc = subprocess.Popen(argv, stdin=slave, stdout=slave, stderr=slave, cwd=self._dir, env=env,
                                          start_new_session=True, close_fds=True)
        except OSError:
            os.close(master)
            os.close(slave)
            shutil.rmtree(self._dir, ignore_errors=True)
            raise BoxError("tty_unavailable", "the local terminal's shell could not be started") from None
        os.close(slave)
        self._fd = master
        os.set_blocking(master, False)
        self._sel = selectors.DefaultSelector()
        self._sel.register(master, selectors.EVENT_READ)
        self._closed = False

    @staticmethod
    def _set_size(fd: int, cols: int, rows: int) -> None:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def read(self, timeout: float) -> bytes | None:
        if self._closed:
            return b""
        if not self._sel.select(timeout):
            return self._ended_or_none()
        try:
            data = os.read(self._fd, OUTPUT_PER_READ)
        except BlockingIOError:
            return None
        except OSError as exc:  # EIO: the shell ended and the PTY's other side is closed
            if exc.errno in (errno.EIO, errno.EBADF):
                return self._finish()
            raise
        return data if data else self._finish()

    def _ended_or_none(self) -> bytes | None:
        return self._finish() if self._proc.poll() is not None else None

    def _finish(self) -> bytes:
        with contextlib.suppress(subprocess.TimeoutExpired):
            self._proc.wait(timeout=1)
        code = self._proc.poll()
        self.exit_code = None if code is None else (code if code >= 0 else 128 - code)
        return b""

    def write(self, data: bytes) -> None:
        view = memoryview(data)
        deadline = time.monotonic() + 5
        while view:
            try:
                n = os.write(self._fd, view)
            except BlockingIOError:
                if time.monotonic() > deadline:
                    raise BoxError("tty_stalled", "the terminal took no input for 5 seconds") from None
                time.sleep(0.01)
                continue
            view = view[n:]

    def resize(self, cols: int, rows: int) -> None:
        self._set_size(self._fd, cols, rows)
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(self._proc.pid, signal.SIGWINCH)

    def close(self) -> None:
        if not self._closed:
            self._closed = True
            if self._proc.poll() is None:
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.killpg(self._proc.pid, signal.SIGHUP)
                try:
                    self._proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    with contextlib.suppress(ProcessLookupError, PermissionError):
                        os.killpg(self._proc.pid, signal.SIGKILL)
                    with contextlib.suppress(subprocess.TimeoutExpired):
                        self._proc.wait(timeout=2)
            if self.exit_code is None and self._proc.returncode is not None:
                code = self._proc.returncode
                self.exit_code = code if code >= 0 else 128 - code
            self._sel.close()
            with contextlib.suppress(OSError):
                os.close(self._fd)
            shutil.rmtree(self._dir, ignore_errors=True)


class K8sChannel(Channel):
    """The box pod's exec subresource with stdin and a tty: channel 0 stdin, 1 stdout, 3 the exit status, 4 resize."""

    def __init__(self, sock: Any, reader: ws.Reader, cols: int, rows: int) -> None:
        self._sock, self._reader = sock, reader
        self._lock = threading.Lock()
        self._closed = False
        self.resize(cols, rows)

    def _send(self, payload: bytes) -> None:
        with self._lock:
            self._sock.sendall(ws.encode(ws.BINARY, payload, mask=True))

    def read(self, timeout: float) -> bytes | None:
        if self._closed:
            return b""
        try:
            opcode, data = self._reader.message(max_size=1_048_576, require_mask=False,
                                                deadline=time.monotonic() + timeout)
        except TimeoutError:  # socket.timeout too
            return None
        except (ws.WsClosed, ws.WsError, OSError, ssl.SSLError):
            return b""
        if opcode == ws.CLOSE:
            return b""
        if opcode == ws.PING:
            with contextlib.suppress(OSError, ssl.SSLError), self._lock:
                self._sock.sendall(ws.encode(ws.PONG, data, mask=True))
            return None
        if opcode not in (ws.BINARY, ws.TEXT) or not data:
            return None
        channel, rest = data[0], data[1:]
        if channel in (1, 2):
            return rest or None
        if channel == 3:
            from .box_live import _exit_code

            self.exit_code = _exit_code(rest)
        return None

    def write(self, data: bytes) -> None:
        try:
            self._send(b"\x00" + data)
        except (OSError, ssl.SSLError):
            raise BoxError("tty_stalled", "the terminal's stream to the Kubernetes API failed") from None

    def resize(self, cols: int, rows: int) -> None:
        with contextlib.suppress(OSError, ssl.SSLError):
            self._send(b"\x04" + json.dumps({"Width": cols, "Height": rows}).encode("ascii"))

    def close(self) -> None:
        if not self._closed:
            self._closed = True
            with contextlib.suppress(OSError, ssl.SSLError), self._lock:
                self._sock.sendall(ws.encode(ws.CLOSE, ws.close_payload(1000), mask=True))
            with contextlib.suppress(OSError):
                self._sock.close()


# --- the sessions ---------------------------------------------------------------------------------------------------------


class Session:
    """One terminal session: its channel, its output ring and its counters."""

    def __init__(self, session_id: str, box_id: str, transport: str, channel: Channel, cols: int, rows: int,
                 now: datetime.datetime, timer: Callable[[], float]) -> None:
        self.session_id, self.box_id, self.transport, self.channel = session_id, box_id, transport, channel
        self.cols, self.rows = cols, rows
        self.created_at = now
        self._timer = timer
        self.opened_at = timer()
        self.last_activity = timer()
        self.buf = bytearray()
        self.start = 0  # the offset of buf[0]
        self.bytes_in = self.bytes_out = 0
        self.status = "open"
        self.closing = False
        self.close_reason: str | None = None
        self.cond = threading.Condition()

    @property
    def end(self) -> int:
        return self.start + len(self.buf)

    def touch(self) -> None:
        self.last_activity = self._timer()

    def push(self, data: bytes) -> None:
        with self.cond:
            self.buf += data
            self.bytes_out += len(data)
            if len(self.buf) > BUFFER_MAX:
                cut = len(self.buf) - BUFFER_MAX
                del self.buf[:cut]
                self.start += cut
            self.cond.notify_all()

    def output(self, after: int, wait: float) -> tuple[bytes, int, bool]:
        """(bytes after `after`, at most OUTPUT_PER_READ, from where, whether some before were dropped)."""
        with self.cond:
            if after >= self.end and self.status == "open" and wait > 0:
                self.cond.wait_for(lambda: self.end > after or self.status != "open", timeout=wait)
            truncated = after < self.start
            begin = max(after, self.start)
            data = bytes(self.buf[begin - self.start:begin - self.start + OUTPUT_PER_READ])
            return data, begin, truncated

    def view(self, idle: int, lifetime: int) -> dict:
        exp = self.created_at + datetime.timedelta(seconds=lifetime)
        return {"session_id": self.session_id, "box_id": self.box_id, "transport": self.transport, "cols": self.cols,
                "rows": self.rows, "status": self.status, "created_at": iso_utc(self.created_at),
                "last_activity_at": iso_utc(self.created_at + datetime.timedelta(
                    seconds=max(0.0, self.last_activity - self.opened_at))),
                "expires_at": iso_utc(exp), "idle_timeout_seconds": idle, "bytes_in": self.bytes_in,
                "bytes_out": self.bytes_out, "exit_code": self.channel.exit_code, "close_reason": self.close_reason,
                "ws_path": f"/workbench/boxes/{self.box_id}/tty/{self.session_id}"}


class TtySessions:
    """Every terminal session of one loop-engine, behind one lock; `mode` off, k8s or local."""

    def __init__(self, controller: BoxController, *, mode: str = "off",
                 store_factory: Callable[[], WorkbenchStore] | None = None, local_argv: list[str] | None = None,
                 idle_timeout: int = IDLE_TIMEOUT, lifetime: int = LIFETIME,
                 clock: Callable[[], datetime.datetime] = utc_now, timer: Callable[[], float] = time.monotonic) -> None:
        if mode not in MODES:
            raise BoxError("tty_misconfigured", f"{MODE_ENV} is one of {', '.join(MODES)}")
        if mode == "k8s" and not controller.live:
            raise BoxError("tty_misconfigured", f"{MODE_ENV}=k8s needs live boxes (--allow-live-boxes)")
        self.mode, self._boxes, self._factory = mode, controller, store_factory
        self._argv = list(local_argv or ["/bin/sh", "-i"])
        self.idle_timeout, self.lifetime = idle_timeout, lifetime
        self._clock, self._timer = clock, timer
        self._lock = threading.Lock()
        self._sessions: dict[str, Session] = {}

    @classmethod
    def from_env(cls, controller: BoxController, store_factory: Callable[[], WorkbenchStore] | None,
                 environ: Mapping[str, str] | None = None) -> TtySessions:
        env = os.environ if environ is None else environ
        mode = str(env.get(MODE_ENV, "") or "").strip() or "off"
        shell = str(env.get(SHELL_ENV, "") or "").strip() or "/bin/sh"
        if not shell.startswith("/") or any(ch.isspace() for ch in shell):
            raise BoxError("tty_misconfigured", f"{SHELL_ENV} is an absolute path with no space")
        return cls(controller, mode=mode, store_factory=store_factory, local_argv=[shell, "-i"])

    # --- opening ------------------------------------------------------------------------------------------------------

    def _channel(self, box: dict, cols: int, rows: int) -> Channel:
        if self.mode == "local":
            return LocalChannel(self._argv, cols, rows)
        query = urllib.parse.urlencode([("container", CONTAINER), ("stdin", "true"), ("stdout", "true"),
                                        ("tty", "true"), *[("command", a) for a in K8S_COMMAND]])
        sock, reader = self._boxes._client.open_ws(  # type: ignore[union-attr]
            f"/api/v1/namespaces/{box['k8s_namespace']}/pods/{box['pod_name']}/exec?{query}", "v4.channel.k8s.io")
        return K8sChannel(sock, reader, cols, rows)

    def open(self, store: WorkbenchStore, box_id: str, body: Any, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        if self.mode == "off":
            raise TtyRefused(503, "tty_disabled", f"the box terminal is off: serve runs with {MODE_ENV} off")
        if not isinstance(body, dict) or set(body) - {"cols", "rows"}:
            raise TtyRefused(400, "invalid_body", 'the body is {"cols"?, "rows"?}')
        cols, rows = check_size(body.get("cols", DEFAULT_COLS), body.get("rows", DEFAULT_ROWS))
        box = _need(store, check_box_id(box_id))
        if self.mode == "k8s":
            if box["dry_run"]:
                raise TtyRefused(409, "box_not_running", "a dry run has no pod to open a terminal in")
            with contextlib.suppress(BoxError):
                self._boxes._refresh(store, box)
            box = _need(store, box_id)
            if box["status"] != "running" or not box["pod_name"]:
                raise TtyRefused(409, "box_not_running", f"the box is {box['status']}; a terminal opens in a running box")
        elif box["status"] in ("stopped", "failed"):
            raise TtyRefused(409, "box_not_running", f"the box is {box['status']}; a terminal opens in a box not ended")
        self.reap()
        with self._lock:
            open_now = [s for s in self._sessions.values() if s.status == "open"]
            if len(open_now) >= MAX_SESSIONS or sum(s.box_id == box_id for s in open_now) >= MAX_PER_BOX:
                raise TtyRefused(409, "too_many_sessions", f"at most {MAX_PER_BOX} terminals a box and {MAX_SESSIONS} in"
                                 " all are open; close one first")
            session_id = "tty-" + secrets.token_hex(16)
            placeholder = Session(session_id, box_id, self.mode, Channel(), cols, rows, self._clock(), self._timer)
            self._sessions[session_id] = placeholder  # the slot is held while the channel opens
        try:
            channel = self._channel(box, cols, rows)
        except BoxError as exc:
            with self._lock:
                self._sessions.pop(session_id, None)
            with store._tx():
                _append(store, box_id, "lifecycle", f"terminal could not be opened: {exc.detail}", self._clock())
            raise TtyRefused(502, exc.code, exc.detail) from None
        session = Session(session_id, box_id, self.mode, channel, cols, rows, self._clock(), self._timer)
        with self._lock:
            self._sessions[session_id] = session
        with store._tx():
            _append(store, box_id, "lifecycle", f"terminal {session_id} opened by {actor} ({self.mode}, {cols}x{rows})",
                    self._clock())
            store.record_box_change(box_id, "executed", f"terminal opened ({self.mode})", actor=actor)
        threading.Thread(target=self._pump, args=(session,), name=f"tty-{session_id[4:12]}", daemon=True).start()
        return {"session": self.view(session)}

    def _pump(self, session: Session) -> None:
        while session.status == "open":
            now = self._timer()
            if now - session.last_activity > self.idle_timeout:
                self._close(session, "idle")
                return
            if now - session.opened_at > self.lifetime:
                self._close(session, "lifetime")
                return
            try:
                data = session.channel.read(POLL)
            except (BoxError, OSError):
                data = b""
            if data is None:
                continue
            if data == b"":
                self._close(session, "ended")
                return
            session.push(data)

    # --- using one ----------------------------------------------------------------------------------------------------

    def get(self, box_id: str, session_id: str) -> Session:
        check_box_id(box_id)
        check_session_id(session_id)
        with self._lock:
            session = self._sessions.get(session_id)
        if session is None or session.box_id != box_id or type(session.channel) is Channel:  # not yet opened
            raise TtyRefused(404, "no_such_session", "no such terminal session for this box")
        return session

    def view(self, session: Session) -> dict:
        return session.view(self.idle_timeout, self.lifetime)

    def read(self, box_id: str, session_id: str, after: int, wait_ms: int) -> dict:
        session = self.get(box_id, session_id)
        session.touch()
        data, begin, truncated = session.output(after, min(wait_ms, WAIT_MAX_MS) / 1000)
        session.touch()
        return {"session": self.view(session), "output_b64": base64.b64encode(data).decode("ascii"), "offset": begin,
                "next_offset": begin + len(data), "closed": session.status != "open" and begin + len(data) >= session.end,
                "truncated": truncated}

    def send(self, box_id: str, session_id: str, body: Any) -> dict:
        session = self.get(box_id, session_id)
        if not isinstance(body, dict) or not body or set(body) - {"input", "cols", "rows"} \
                or (("cols" in body) != ("rows" in body)):
            raise TtyRefused(400, "invalid_body", 'the body is {"input"?, "cols"?, "rows"?}: input, a size, or both')
        data = None
        if "input" in body:
            if not isinstance(body["input"], str) or len(body["input"]) > INPUT_MAX:
                raise TtyRefused(400, "invalid_body", f"input is text of at most {INPUT_MAX} characters")
            data = body["input"].encode("utf-8")
            if len(data) > INPUT_MAX:
                raise TtyRefused(400, "invalid_body", f"input is at most {INPUT_MAX} bytes")
        size = check_size(body["cols"], body["rows"]) if "cols" in body else None
        self.write(session, data, size)
        return {"session": self.view(session)}

    def write(self, session: Session, data: bytes | None, size: tuple[int, int] | None) -> None:
        if session.status != "open" or session.closing:
            raise TtyRefused(409, "session_closed", "the terminal session is closed")
        try:
            if size is not None:
                session.channel.resize(*size)
                session.cols, session.rows = size
            if data:
                session.channel.write(data)
                session.bytes_in += len(data)
        except BoxError as exc:
            self._close(session, "stalled")
            raise TtyRefused(502, exc.code, exc.detail) from None
        except OSError:  # the terminal ended between the check and the write
            raise TtyRefused(409, "session_closed", "the terminal session is closed") from None
        session.touch()

    def close(self, box_id: str, session_id: str, *, actor: str | None = None) -> dict:
        check_change_actor(actor)
        session = self.get(box_id, session_id)
        self._close(session, "closed")
        return {"session": self.view(session)}

    def _close(self, session: Session, reason: str) -> None:
        """End the session once: the channel closed and the audit line written before anyone sees it closed."""
        with session.cond:
            if session.closing:
                return
            session.closing = True
        with contextlib.suppress(Exception):
            session.channel.close()
        if self._factory is not None:
            with contextlib.suppress(Exception), contextlib.closing(self._factory()) as store, store._tx():
                code = session.channel.exit_code
                _append(store, session.box_id, "lifecycle", f"terminal {session.session_id} closed ({reason}):"
                        f" {session.bytes_in} bytes in, {session.bytes_out} bytes out, exit"
                        f" {'unknown' if code is None else code}", self._clock())
        with session.cond:
            session.status, session.close_reason = "closed", reason
            session.cond.notify_all()

    def reap(self) -> None:
        """Forget sessions closed more than a lifetime ago."""
        with self._lock:
            for sid in [k for k, s in self._sessions.items() if s.status != "open"
                        and self._timer() - s.last_activity > self.lifetime]:
                del self._sessions[sid]

    def close_box(self, box_id: str) -> None:
        """Close every session of a box (it stopped)."""
        with self._lock:
            mine = [s for s in self._sessions.values() if s.box_id == box_id]
        for session in mine:
            self._close(session, "box_stopped")

    def close_all(self) -> None:
        with self._lock:
            every = list(self._sessions.values())
        for session in every:
            self._close(session, "server_stopped")

    # --- the WebSocket ------------------------------------------------------------------------------------------------

    def relay(self, session: Session, sock: socket.socket, reader: ws.Reader) -> None:
        """Run one client's WebSocket on an open session until either side ends; the caller closes the socket."""
        send_lock = threading.Lock()
        done = threading.Event()

        def send(opcode: int, payload: bytes) -> None:
            with send_lock:
                sock.sendall(ws.encode(opcode, payload))

        def inbound() -> None:
            try:
                while not done.is_set() and session.status == "open":
                    try:
                        opcode, data = reader.message(max_size=FRAME_MAX, require_mask=True,
                                                      deadline=time.monotonic() + 1.0)
                    except TimeoutError:
                        continue
                    if opcode == ws.CLOSE:
                        break
                    if opcode == ws.PING:
                        send(ws.PONG, data)
                    elif opcode == ws.BINARY:
                        self.write(session, data, None)
                    elif opcode == ws.TEXT:
                        self._control(session, data)
            except ws.WsError as exc:
                with contextlib.suppress(OSError):
                    send(ws.CLOSE, ws.close_payload(exc.close_code, exc.code))
            except (ws.WsClosed, OSError, TtyRefused):
                pass
            finally:
                done.set()

        threading.Thread(target=inbound, daemon=True).start()
        offset = session.start
        try:
            while not done.is_set():
                data, begin, _ = session.output(offset, 0.5)
                if data:
                    send(ws.BINARY, data)
                    offset = begin + len(data)
                    session.touch()
                elif session.status != "open":
                    break
            if session.status != "open":
                send(ws.TEXT, ws.text({"type": "exit", "exit_code": session.channel.exit_code,
                                       "reason": session.close_reason}))
            send(ws.CLOSE, ws.close_payload(1000))
        except OSError:
            pass
        finally:
            done.set()

    def _control(self, session: Session, data: bytes) -> None:
        try:
            message = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise ws.WsError("bad_control", 1003) from None
        if not isinstance(message, dict):
            raise ws.WsError("bad_control", 1003)
        if message.get("type") == "resize" and set(message) == {"type", "cols", "rows"}:
            try:
                size = check_size(message["cols"], message["rows"])
            except TtyRefused:
                raise ws.WsError("bad_control", 1003) from None
            self.write(session, None, size)
        elif message.get("type") == "input" and set(message) == {"type", "data"} and isinstance(message["data"], str):
            self.write(session, message["data"].encode("utf-8")[:FRAME_MAX], None)
        else:
            raise ws.WsError("bad_control", 1003)

