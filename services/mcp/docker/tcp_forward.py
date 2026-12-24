"""Tiny authenticating TCP forwarder (standard library only): tcp_forward.py LISTEN_HOST:PORT TARGET_HOST:PORT.

The target treats every request as a trusted local caller, so a connection is forwarded only when its first request
carries `Authorization: Bearer $HUB_MCP_TOKEN`; later requests on it come from that same, proven client. Without
the token, `GET /healthz` is answered by a request this process writes itself, and everything else gets a 401.
"""

import hmac
import os
import socket
import socketserver
import sys
import threading

HEAD_MAX = 65536
HEAD_TIMEOUT = 10
UNAUTHORIZED = (b"HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer\r\n"
                b"Content-Length: 0\r\nConnection: close\r\n\r\n")


def _addr(text: str) -> tuple[str, int]:
    host, _, port = text.rpartition(":")
    return host, int(port)


def _read_head(sock: socket.socket) -> bytes:
    """The bytes received up to and including the first blank line (maybe more), or b"" if none arrives."""
    data = b""
    sock.settimeout(HEAD_TIMEOUT)
    try:
        while b"\r\n\r\n" not in data:
            chunk = sock.recv(4096)
            if not chunk or len(data) + len(chunk) > HEAD_MAX:
                return b""
            data += chunk
    except OSError:
        return b""
    sock.settimeout(None)
    return data


def _authorized(head: bytes, token: bytes) -> bool:
    lines = head.partition(b"\r\n\r\n")[0].split(b"\r\n")[1:]
    values = [v.strip() for n, _, v in (line.partition(b":") for line in lines) if n.strip().lower() == b"authorization"]
    return len(values) == 1 and hmac.compare_digest(values[0], b"Bearer " + token)


def _pump(src: socket.socket, dst: socket.socket) -> None:
    try:
        while data := src.recv(65536):
            dst.sendall(data)
    except OSError:
        pass
    finally:
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def main() -> None:
    listen, target = _addr(sys.argv[1]), _addr(sys.argv[2])
    token = os.environ.get("HUB_MCP_TOKEN", "").encode()
    if not token:
        sys.exit("HUB_MCP_TOKEN must be set")

    class Handler(socketserver.BaseRequestHandler):
        def handle(self) -> None:
            head = _read_head(self.request)
            if not head:
                return
            authorized = _authorized(head, token)
            if not authorized:
                if not head.startswith(b"GET /healthz HTTP/1."):
                    self.request.sendall(UNAUTHORIZED)
                    return
                # None of the client's bytes go upstream, so nothing can ride along behind the health request.
                head = f"GET /healthz HTTP/1.1\r\nHost: {sys.argv[2]}\r\nConnection: close\r\n\r\n".encode()
            try:
                upstream = socket.create_connection(target, timeout=10)
            except OSError:
                return
            with upstream:
                upstream.settimeout(None)
                upstream.sendall(head)
                if not authorized:
                    _pump(upstream, self.request)
                    return
                t = threading.Thread(target=_pump, args=(self.request, upstream), daemon=True)
                t.start()
                _pump(upstream, self.request)
                t.join()

    class Server(socketserver.ThreadingTCPServer):
        allow_reuse_address = True
        daemon_threads = True

    with Server(listen, Handler) as srv:
        srv.serve_forever()


if __name__ == "__main__":
    main()
