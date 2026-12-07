"""RFC 6455 WebSockets with the standard library only (spec 0058): the frames, the server's handshake answer and a
client's handshake over any byte stream. The box terminal's relay (box_tty.py) and the watch relay (box_watch.py) use
it; nothing here opens a socket of its own.

- A frame is read whole, its payload at most `max_size` bytes (a larger one is `WsError("too_big")`, close code 1009);
  a fragmented message is joined, at most `max_size` in all. A server requires every client frame to be masked (1002
  otherwise); a client never takes a masked one.
- A server's frames go out unmasked and a client's masked with 4 fresh random bytes, as the RFC says.
- `accept_key` is the Sec-WebSocket-Accept for a client's Sec-WebSocket-Key; `check_key` refuses a key that is not 16
  bytes of base64.
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import struct
import time
from typing import Callable

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
CONT, TEXT, BINARY, CLOSE, PING, PONG = 0x0, 0x1, 0x2, 0x8, 0x9, 0xA
CONTROL = (CLOSE, PING, PONG)
DEFAULT_MAX = 65_536
HEADER_MAX = 16_384


class WsError(Exception):
    """A frame or handshake the peer got wrong: `code` a fixed reason, `close_code` the close frame's code."""

    def __init__(self, code: str, close_code: int = 1002) -> None:
        super().__init__(code)
        self.code, self.close_code = code, close_code


class WsClosed(Exception):
    """The stream ended."""


def accept_key(key: str) -> str:
    return base64.b64encode(hashlib.sha1((key + GUID).encode("ascii")).digest()).decode("ascii")


def check_key(key: str | None) -> str:
    try:
        if key and len(base64.b64decode(key.encode("ascii"), validate=True)) == 16:
            return key
    except (ValueError, UnicodeEncodeError):
        pass
    raise WsError("bad_key")


def encode(opcode: int, payload: bytes = b"", *, mask: bool = False) -> bytes:
    """One final frame; masked (a client's) or not (a server's)."""
    n = len(payload)
    head = bytes([0x80 | opcode])
    bit = 0x80 if mask else 0
    if n < 126:
        head += bytes([bit | n])
    elif n < 65_536:
        head += bytes([bit | 126]) + struct.pack(">H", n)
    else:
        head += bytes([bit | 127]) + struct.pack(">Q", n)
    if not mask:
        return head + payload
    key = secrets.token_bytes(4)
    return head + key + _xor(payload, key)


def close_payload(code: int = 1000, reason: str = "") -> bytes:
    return struct.pack(">H", code) + reason.encode("utf-8")[:120]


def _xor(data: bytes, key: bytes) -> bytes:
    if not data:
        return b""
    whole = (key * (len(data) // 4 + 1))[:len(data)]
    return (int.from_bytes(data, "big") ^ int.from_bytes(whole, "big")).to_bytes(len(data), "big")


class Reader:
    """Bytes from `recv` (a socket's, or any stream's: b'' at its end), each wait bounded by `timeout` seconds."""

    def __init__(self, recv: Callable[[int], bytes], settimeout: Callable[[float | None], None] | None = None) -> None:
        self._recv, self._settimeout = recv, settimeout
        self.buf = bytearray()
        self._first: int | None = None  # a fragmented message's opcode and parts so far
        self._parts: list[bytes] = []

    def _more(self, deadline: float | None) -> None:
        if self._settimeout is not None:
            if deadline is None:
                self._settimeout(None)
            else:
                left = deadline - time.monotonic()
                if left <= 0:
                    raise TimeoutError
                self._settimeout(left)
        piece = self._recv(65_536)
        if not piece:
            raise WsClosed()
        self.buf += piece

    def take(self, n: int, deadline: float | None = None) -> bytes:
        while len(self.buf) < n:
            self._more(deadline)
        out = bytes(self.buf[:n])
        del self.buf[:n]
        return out

    def until(self, mark: bytes, deadline: float | None = None, limit: int = HEADER_MAX) -> bytes:
        while mark not in self.buf:
            if len(self.buf) > limit:
                raise WsError("header_too_long")
            self._more(deadline)
        i = self.buf.index(mark) + len(mark)
        out = bytes(self.buf[:i])
        del self.buf[:i]
        return out

    def _need(self, n: int, deadline: float | None) -> None:
        while len(self.buf) < n:
            self._more(deadline)

    def raw_frame(self, *, max_size: int, require_mask: bool | None,
                  deadline: float | None = None) -> tuple[bool, int, bytes]:
        """(final, opcode, payload) of one frame; `require_mask` True for a server, False for a client. Nothing is taken
        from the buffer until the whole frame is in it, so a timeout loses no byte."""
        self._need(2, deadline)
        b0, b1 = self.buf[0], self.buf[1]
        if b0 & 0x70:
            raise WsError("reserved_bits")
        final, opcode, masked, n = bool(b0 & 0x80), b0 & 0x0F, bool(b1 & 0x80), b1 & 0x7F
        if require_mask is True and not masked:
            raise WsError("unmasked")
        if require_mask is False and masked:
            raise WsError("masked")
        at = 2
        if n == 126:
            self._need(4, deadline)
            n, at = struct.unpack(">H", self.buf[2:4])[0], 4
        elif n == 127:
            self._need(10, deadline)
            n, at = struct.unpack(">Q", self.buf[2:10])[0], 10
        if opcode in CONTROL and (n > 125 or not final):
            raise WsError("bad_control")
        if n > max_size:
            raise WsError("too_big", 1009)
        key_end = at + (4 if masked else 0)
        self._need(key_end + n, deadline)
        key, data = bytes(self.buf[at:key_end]), bytes(self.buf[key_end:key_end + n])
        del self.buf[:key_end + n]
        return final, opcode, _xor(data, key) if masked else data

    def message(self, *, max_size: int = DEFAULT_MAX, require_mask: bool | None,
                deadline: float | None = None) -> tuple[int, bytes]:
        """One whole message (fragments joined, kept across a timeout) or one control frame: (opcode, payload)."""
        while True:
            final, opcode, data = self.raw_frame(max_size=max_size, require_mask=require_mask, deadline=deadline)
            if opcode in CONTROL:
                return opcode, data  # a control frame may come between fragments; the caller answers it
            if self._first is None:
                if opcode == CONT:
                    raise WsError("bad_continuation")
                self._first, self._parts = opcode, []
            elif opcode != CONT:
                raise WsError("bad_continuation")
            self._parts.append(data)
            if sum(map(len, self._parts)) > max_size:
                raise WsError("too_big", 1009)
            if final:
                first, parts = self._first, self._parts
                self._first, self._parts = None, []
                return first, b"".join(parts)


def client_handshake(sendall: Callable[[bytes], None], reader: Reader, *, host: str, path: str,
                     protocol: str | None = None, headers: dict | None = None,
                     deadline: float | None = None) -> str:
    """Upgrade a stream to a WebSocket as its client: the answer's head (101 and a matching accept key), or WsError."""
    key = base64.b64encode(secrets.token_bytes(16)).decode("ascii")
    lines = [f"GET {path} HTTP/1.1", f"Host: {host}", "Upgrade: websocket", "Connection: Upgrade",
             f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Version: 13"]
    if protocol:
        lines.append(f"Sec-WebSocket-Protocol: {protocol}")
    lines += [f"{k}: {v}" for k, v in (headers or {}).items()]
    sendall(("\r\n".join(lines) + "\r\n\r\n").encode("latin-1"))
    head = reader.until(b"\r\n\r\n", deadline).decode("latin-1")
    first = head.split("\r\n", 1)[0].split(" ")
    if len(first) < 2 or first[1] != "101":
        raise WsError("refused:" + (first[1] if len(first) > 1 and first[1].isdigit() else "?"))
    if f"sec-websocket-accept: {accept_key(key)}".lower() not in head.lower():
        raise WsError("bad_accept")
    return head


def server_answer(key: str, protocol: str | None = None) -> bytes:
    """The 101 answer to a client's handshake whose key `check_key` took."""
    lines = ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
             f"Sec-WebSocket-Accept: {accept_key(key)}"]
    if protocol:
        lines.append(f"Sec-WebSocket-Protocol: {protocol}")
    return ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1")


def text(value: dict) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")
