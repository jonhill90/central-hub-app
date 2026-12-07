"""The read-only watch relay to a box's loopback watch sidecar (spec 0058). Standard library only.

A box launched with `"watch": true` has a `watch` sidecar (services/agent-box/Dockerfile.watch): ttyd, read-only, bound
to the pod's loopback 127.0.0.1:7681 and nothing else, following the box terminal's transcript. Nothing publishes that
port; this relay is the only way in, behind serve's admin bearer token:

- `k8s` (LOOP_ENGINE_BOX_TTY=k8s): the API server's `portforward` subresource of the box's pod, port 7681, over a
  `v4.channel.k8s.io` WebSocket (channel 0 the port's bytes, channel 1 its error). It needs `pods/portforward` in the
  box namespace's Role, which the platform grants only with the owner's go; until then the relay answers `unreachable`.
- `local` (LOOP_ENGINE_BOX_TTY=local, a developer's machine and CI): a TCP connection to LOOP_ENGINE_BOX_WATCH_TARGET
  (default 127.0.0.1:7681), which must be a loopback address: any other is refused when serve starts and by every call.
- `off`: every box's watch is `disabled`.

Over that stream the relay is ttyd's WebSocket client (`/ws`, protocol `tty`): it sends ttyd's opening JSON and keeps
only ttyd's output messages ('0' and the bytes), dropping its title and preference messages. `status` answers whether
the box has a sidecar and whether it answers; with `snapshot` it also reads what the sidecar shows for up to
SNAPSHOT_SECONDS (at most SNAPSHOT_MAX bytes). `relay` streams that output to a client's WebSocket as binary frames and
never forwards a byte the other way: whatever the client sends is dropped (only ping and close are answered), so the
watch can never type into the box.
"""

from __future__ import annotations

import base64
import contextlib
import ipaddress
import os
import socket
import ssl
import threading
import time
from typing import Any, Mapping

from . import ws
from .box_live import BoxController, BoxError, BoxRefused, _need, check_box_id, has_watch
from .box_runner import WATCH_BIND, WATCH_PORT
from .workbench import WorkbenchStore

TARGET_ENV = "LOOP_ENGINE_BOX_WATCH_TARGET"
SNAPSHOT_SECONDS = 1.5
SNAPSHOT_MAX = 65_536
CONNECT_TIMEOUT = 5.0
FRAME_MAX = 1_048_576
INIT = b'{"AuthToken":"","columns":120,"rows":40}'
STATUSES = ("disabled", "box_not_running", "unreachable", "ready")


class WatchRefused(BoxRefused):
    """A watch request refused: a status, a fixed code and a fixed sentence."""


def check_target(host: Any, port: Any) -> tuple[str, int]:
    """A loopback address and a port, or WatchRefused: the relay never dials anything else."""
    try:
        loopback = ipaddress.ip_address(str(host)).is_loopback
    except ValueError:
        loopback = False
    if not loopback:
        raise WatchRefused(400, "watch_target_not_loopback", "the watch relay reaches a loopback address only")
    if type(port) is not int or not 1 <= port <= 65_535:
        raise WatchRefused(400, "watch_target_invalid", "the watch target's port is 1 to 65535")
    return str(host), port


def parse_target(text: str) -> tuple[str, int]:
    host, _, port = text.strip().rpartition(":")
    host = host.strip("[]")
    return check_target(host, int(port) if port.isdigit() else -1)


# --- the streams to the sidecar --------------------------------------------------------------------------------------


class _LocalStream:
    def __init__(self, host: str, port: int) -> None:
        check_target(host, port)
        try:
            self._sock = socket.create_connection((host, port), timeout=CONNECT_TIMEOUT)
        except OSError:
            raise BoxError("watch_unreachable", "the watch sidecar does not answer") from None

    def sendall(self, data: bytes) -> None:
        self._sock.sendall(data)

    def recv(self, n: int) -> bytes:
        return self._sock.recv(n)

    def settimeout(self, value: float | None) -> None:
        self._sock.settimeout(value)

    def close(self) -> None:
        with contextlib.suppress(OSError):
            self._sock.close()


class _PortForwardStream:
    """The pod's port through the API server's portforward WebSocket: channel 0 its bytes (the first frame starts with the
    port, 2 bytes little-endian), channel 1 its error."""

    def __init__(self, sock: Any, reader: ws.Reader) -> None:
        self._sock, self._reader = sock, reader
        self._prefixed = {0: False, 1: False}
        self._lock = threading.Lock()

    def sendall(self, data: bytes) -> None:
        with self._lock:
            self._sock.sendall(ws.encode(ws.BINARY, b"\x00" + data, mask=True))

    def settimeout(self, value: float | None) -> None:
        self._timeout = value

    def recv(self, n: int) -> bytes:
        deadline = None if getattr(self, "_timeout", None) is None else time.monotonic() + self._timeout
        while True:
            try:
                opcode, payload = self._reader.message(max_size=FRAME_MAX, require_mask=False, deadline=deadline)
            except (ws.WsClosed, ws.WsError):
                return b""
            if opcode == ws.CLOSE:
                return b""
            if opcode == ws.PING:
                with self._lock:
                    self._sock.sendall(ws.encode(ws.PONG, payload, mask=True))
                continue
            if not payload or payload[0] not in (0, 1):
                continue
            channel, data = payload[0], payload[1:]
            if not self._prefixed[channel]:
                self._prefixed[channel], data = True, data[2:]
            if channel == 1:
                if data:
                    return b""  # the port could not be reached in the pod
                continue
            if data:
                return data  # at most one frame's bytes; n is a hint, as a socket's is

    def close(self) -> None:
        with contextlib.suppress(OSError, ssl.SSLError):
            self._sock.close()


class _Ttyd:
    """ttyd's WebSocket client over a stream: its output only."""

    def __init__(self, stream: Any) -> None:
        self._stream = stream
        self._reader = ws.Reader(stream.recv, stream.settimeout)
        try:
            ws.client_handshake(stream.sendall, self._reader, host=f"{WATCH_BIND}:{WATCH_PORT}", path="/ws",
                                protocol="tty", deadline=time.monotonic() + CONNECT_TIMEOUT)
            stream.sendall(ws.encode(ws.BINARY, INIT, mask=True))
        except (ws.WsError, ws.WsClosed, OSError, TimeoutError, ssl.SSLError):
            stream.close()
            raise BoxError("watch_unreachable", "the watch sidecar did not take the WebSocket") from None

    def output(self, timeout: float) -> bytes | None:
        """ttyd's next output bytes, None when none came within `timeout`, b'' at the end."""
        try:
            opcode, data = self._reader.message(max_size=FRAME_MAX, require_mask=False,
                                                deadline=time.monotonic() + timeout)
        except TimeoutError:
            return None
        except (ws.WsClosed, ws.WsError, OSError, ssl.SSLError):
            return b""
        if opcode == ws.CLOSE:
            return b""
        if opcode == ws.PING:
            with contextlib.suppress(OSError):
                self._stream.sendall(ws.encode(ws.PONG, data, mask=True))
            return None
        if opcode in (ws.BINARY, ws.TEXT) and data[:1] == b"0":
            return data[1:] or None
        return None  # a title or preferences message

    def close(self) -> None:
        with contextlib.suppress(OSError, ssl.SSLError):
            self._stream.sendall(ws.encode(ws.CLOSE, ws.close_payload(1000), mask=True))
        self._stream.close()


# --- the relay ---------------------------------------------------------------------------------------------------------


class WatchRelay:
    """The watch of every box of one loop-engine; `mode` off, k8s or local (LOOP_ENGINE_BOX_TTY's)."""

    def __init__(self, controller: BoxController, *, mode: str = "off", target: tuple[str, int] | None = None) -> None:
        self.mode, self._boxes = mode, controller
        self.target = check_target(*(target or (WATCH_BIND, WATCH_PORT)))

    @classmethod
    def from_env(cls, controller: BoxController, mode: str, environ: Mapping[str, str] | None = None) -> WatchRelay:
        env = os.environ if environ is None else environ
        raw = str(env.get(TARGET_ENV, "") or "").strip()
        try:
            target = parse_target(raw) if raw else None
        except WatchRefused as exc:
            raise BoxError("watch_misconfigured", f"{TARGET_ENV}: {exc.detail}") from None
        return cls(controller, mode=mode, target=target)

    def _state(self, store: WorkbenchStore, box_id: str) -> tuple[dict, str, str]:
        box = _need(store, check_box_id(box_id))
        if self.mode == "off":
            return box, "disabled", "the watch relay is off: serve runs with LOOP_ENGINE_BOX_TTY off"
        if not has_watch(box):
            return box, "disabled", "the box was launched without its watch sidecar"
        if self.mode == "k8s":
            with contextlib.suppress(BoxError):
                self._boxes._refresh(store, box)
            box = _need(store, box_id)
            if box["dry_run"] or box["status"] != "running" or not box["pod_name"]:
                return box, "box_not_running", f"the box is {box['status']}; its sidecar runs while it does"
        elif box["status"] in ("stopped", "failed"):
            return box, "box_not_running", f"the box is {box['status']}"
        return box, "ready", "the watch sidecar is bound to the pod's loopback; this relay is read-only"

    def open(self, box: dict) -> _Ttyd:
        if self.mode == "local":
            stream: Any = _LocalStream(*self.target)
        else:
            path = f"/api/v1/namespaces/{box['k8s_namespace']}/pods/{box['pod_name']}/portforward?ports={WATCH_PORT}"
            try:
                sock, reader = self._boxes._client.open_ws(path, "v4.channel.k8s.io")  # type: ignore[union-attr]
            except BoxError:
                raise BoxError("watch_unreachable", "the watch sidecar's port could not be forwarded") from None
            stream = _PortForwardStream(sock, reader)
        return _Ttyd(stream)

    def status(self, store: WorkbenchStore, box_id: str, *, snapshot: bool = False) -> dict:
        box, state, detail = self._state(store, box_id)
        shot = None
        if state == "ready":
            try:
                sidecar = self.open(box)
            except BoxError as exc:
                state, detail = "unreachable", exc.detail
            else:
                try:
                    if snapshot:
                        shot = base64.b64encode(self._snapshot(sidecar)).decode("ascii")
                finally:
                    sidecar.close()
        return {"box_id": box["box_id"], "enabled": state != "disabled", "status": state, "bind": WATCH_BIND,
                "port": WATCH_PORT, "detail": detail, "snapshot_b64": shot}

    @staticmethod
    def _snapshot(sidecar: _Ttyd) -> bytes:
        out, deadline = bytearray(), time.monotonic() + SNAPSHOT_SECONDS
        while len(out) < SNAPSHOT_MAX:
            left = deadline - time.monotonic()
            if left <= 0:
                break
            data = sidecar.output(left)
            if data == b"":
                break
            if data:
                out += data
        return bytes(out[:SNAPSHOT_MAX])

    def ready_box(self, store: WorkbenchStore, box_id: str) -> dict:
        box, state, detail = self._state(store, box_id)
        if state != "ready":
            raise WatchRefused(409 if state == "box_not_running" else 503, f"watch_{state}", detail)
        return box

    def relay(self, box: dict, sock: socket.socket, reader: ws.Reader) -> None:
        """Stream the sidecar's output to a client's WebSocket; nothing the client sends reaches the sidecar."""
        try:
            sidecar = self.open(box)
        except BoxError as exc:
            with contextlib.suppress(OSError):
                sock.sendall(ws.encode(ws.TEXT, ws.text({"type": "error", "code": exc.code, "detail": exc.detail})))
                sock.sendall(ws.encode(ws.CLOSE, ws.close_payload(1011, "unreachable")))
            return
        done = threading.Event()
        lock = threading.Lock()

        def send(opcode: int, payload: bytes) -> None:
            with lock:
                sock.sendall(ws.encode(opcode, payload))

        def inbound() -> None:  # read-only: drop data, answer ping, stop on close
            try:
                while not done.is_set():
                    try:
                        opcode, data = reader.message(max_size=ws.DEFAULT_MAX, require_mask=True,
                                                      deadline=time.monotonic() + 1.0)
                    except TimeoutError:
                        continue
                    if opcode == ws.CLOSE:
                        break
                    if opcode == ws.PING:
                        send(ws.PONG, data)
            except (ws.WsError, ws.WsClosed, OSError):
                pass
            finally:
                done.set()

        threading.Thread(target=inbound, daemon=True).start()
        try:
            while not done.is_set():
                data = sidecar.output(0.5)
                if data == b"":
                    break
                if data:
                    send(ws.BINARY, data)
            send(ws.CLOSE, ws.close_payload(1000))
        except OSError:
            pass
        finally:
            done.set()
            sidecar.close()
