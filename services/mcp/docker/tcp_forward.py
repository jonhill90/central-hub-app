"""Tiny TCP forwarder (standard library only): tcp_forward.py LISTEN_HOST:PORT TARGET_HOST:PORT."""

import socket
import socketserver
import sys
import threading


def _addr(text: str) -> tuple[str, int]:
    host, _, port = text.rpartition(":")
    return host, int(port)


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

    class Handler(socketserver.BaseRequestHandler):
        def handle(self) -> None:
            try:
                upstream = socket.create_connection(target, timeout=10)
            except OSError:
                return
            with upstream:
                upstream.settimeout(None)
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
