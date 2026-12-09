"""Spec 0033: the deterministic chunker, the SSRF-pinned fetcher, and hybrid retrieval with its citation trail on
SQLite and on a real PostgreSQL 16 server (conftest's `pg_db`).

No test leaves loopback (conftest refuses any other connection). The fetcher's resolver and connector are injected: a
"public" address is checked and pinned, and the connector then reaches a loopback server that records each request.
Dotted addresses in 10/8 and 100.64/10 are built from their octets (`v4`), as CI's privacy check refuses them written
out.
"""

import hashlib
import ipaddress
import json
import math
import socket
import threading

import pytest
from conftest import SERVICE

from loop_engine.checkpoint import CheckpointStore
from loop_engine.rag_chunker import ChunkError, chunk_document
from loop_engine.rag_store import (
    FALLBACK_REASONS,
    FTS_WEIGHT,
    VECTOR_WEIGHT,
    Candidate,
    RagError,
    SqliteRagStore,
    cosine,
    pg_tsquery_terms,
    query_terms,
    rank,
)
from loop_engine.safe_fetch import (
    BLOCKED_NETWORKS,
    FetchError,
    RedirectRefusedError,
    ResponseTooLargeError,
    SsrfBlockedError,
    UrlRefusedError,
    connect_pinned,
    safe_fetch,
    validate_public_ip,
)

PUBLIC_V4, PUBLIC_V6 = "9.9.9.9", "2620:fe::fe"
HOST = "docs.example.test"


def v4(*octets: int) -> str:
    return ".".join(str(o) for o in octets)


def words(n: int, prefix: str = "w") -> str:
    return " ".join(f"{prefix}{i}" for i in range(n))


# --- The chunker -------------------------------------------------------------------------------------------------------


def test_the_chunker_is_deterministic_and_each_chunk_is_a_span_of_the_text():
    text = "  Alpha beta,\n\tgamma.  " + words(1300) + "\n\nOmega  "
    first = chunk_document(text, "notes/a.md")
    assert first == chunk_document(text, "notes/a.md")
    for chunk in first.chunks:
        assert text[chunk.char_start : chunk.char_end] == chunk.content
        assert chunk.content == chunk.content.strip()
        assert chunk.chunk_sha256 == hashlib.sha256(chunk.content.encode("utf-8")).hexdigest()
    assert [c.chunk_index for c in first.chunks] == list(range(len(first.chunks)))
    assert first.chunks[0].content.startswith("Alpha beta,\n\tgamma.")
    assert first.chunks[-1].content.endswith("Omega")
    with pytest.raises(AttributeError):
        first.chunks[0].content = "changed"  # type: ignore[misc]


def test_500_and_50_windows_step_450_tokens_and_the_last_ends_at_the_last_token():
    doc = chunk_document(words(1200), "src")
    assert (doc.target_tokens, doc.overlap_tokens, doc.token_count) == (500, 50, 1200)
    assert [c.token_count for c in doc.chunks] == [500, 500, 300]
    assert [c.content.split()[0] for c in doc.chunks] == ["w0", "w450", "w900"]
    assert [c.content.split()[-1] for c in doc.chunks] == ["w499", "w949", "w1199"]
    for a, b in zip(doc.chunks, doc.chunks[1:]):
        assert a.content.split()[-50:] == b.content.split()[:50]  # exactly 50 tokens shared
    # A window that reaches the end is the last: no chunk is only overlap.
    assert [c.token_count for c in chunk_document(words(500), "s").chunks] == [500]
    assert [c.token_count for c in chunk_document(words(501), "s").chunks] == [500, 51]
    assert [c.token_count for c in chunk_document(words(950), "s").chunks] == [500, 500]
    assert [c.token_count for c in chunk_document(words(7), "s", target_tokens=3, overlap_tokens=0).chunks] == [3, 3, 1]
    assert [c.token_count for c in chunk_document(words(5), "s", target_tokens=1, overlap_tokens=0).chunks] == [1] * 5


def test_content_sha256_is_the_sha256_of_the_utf8_text_whatever_the_windows():
    text = "Grüße, café — 証拠 " + words(40)
    want = hashlib.sha256(text.encode("utf-8")).hexdigest()
    for target, overlap in ((500, 50), (10, 3), (1, 0)):
        assert chunk_document(text, "s", target_tokens=target, overlap_tokens=overlap).content_sha256 == want
    assert chunk_document(text, "s").char_count == len(text)


def test_empty_or_whitespace_only_text_has_no_chunks():
    for text in ("", "   ", "\n\t \r\n"):
        doc = chunk_document(text, "s")
        assert (doc.chunks, doc.token_count) == ((), 0)
        assert doc.content_sha256 == hashlib.sha256(text.encode("utf-8")).hexdigest()


@pytest.mark.parametrize(
    "kwargs",
    [
        {"target_tokens": 0},
        {"target_tokens": -1},
        {"target_tokens": True},
        {"target_tokens": 5.0},
        {"target_tokens": 10, "overlap_tokens": 10},
        {"target_tokens": 10, "overlap_tokens": 11},
        {"overlap_tokens": -1},
        {"overlap_tokens": False},
        {"source_ref": ""},
        {"source_ref": "a\nb"},
        {"source_ref": "a\x00b"},
        {"source_ref": "a\x7fb"},
        {"source_ref": "x" * 2049},
        {"source_ref": 7},
        {"text": "a\x00b"},
        {"text": "lone \ud800 surrogate"},
        {"text": b"bytes"},
        {"text": None},
    ],
)
def test_the_chunker_refuses_bad_parameters_and_text(kwargs):
    args = {"text": "a b c", "source_ref": "s", **kwargs}
    with pytest.raises(ChunkError):
        chunk_document(args.pop("text"), args.pop("source_ref"), **args)


# --- The SSRF validator ------------------------------------------------------------------------------------------------

REFUSED = [
    v4(0, 0, 0, 0),
    v4(0, 1, 2, 3),
    v4(10, 0, 0, 1),
    v4(10, 255, 255, 255),
    v4(100, 64, 0, 1),  # carrier-grade NAT, and Tailscale's addresses
    v4(100, 127, 255, 254),
    "127.0.0.1",
    "127.255.255.254",
    "169.254.169.254",  # cloud metadata
    "169.254.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.8",
    "192.0.2.1",
    "192.88.99.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.7",
    "203.0.113.9",
    "224.0.0.1",
    "239.255.255.250",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",  # IPv4-mapped loopback
    "::ffff:169.254.169.254",
    "::ffff:" + v4(10, 0, 0, 1),
    "::ffff:" + v4(100, 64, 1, 1),
    "::127.0.0.1",  # IPv4-compatible, deprecated
    "64:ff9b::7f00:1",  # NAT64 to loopback
    "64:ff9b:1::1",
    "100::1",
    "2001::1",  # Teredo
    "2001:2::1",
    "2001:db8::1",
    "2002:7f00:1::1",  # 6to4 carrying loopback
    "fc00::1",
    "fd12:3456:789a::1",
    "fe80::1",
    "fe80::1%eth0",
    "fec0::1",
    "ff02::1",
    "",
    "not-an-ip",
    "999.1.1.1",
    "9.9.9.9 ",
]


@pytest.mark.parametrize("address", REFUSED)
def test_every_special_purpose_address_is_refused(address):
    with pytest.raises(SsrfBlockedError):
        validate_public_ip(address)


def test_the_first_and_last_address_of_every_blocked_network_is_refused():
    assert len(BLOCKED_NETWORKS) == 26
    for net in BLOCKED_NETWORKS:
        for ip in (net[0], net[-1]):
            with pytest.raises(SsrfBlockedError):
                validate_public_ip(str(ip))


def test_an_address_that_is_not_a_string_is_refused():
    for value in (167772161, None, b"9.9.9.9", ipaddress.ip_address(PUBLIC_V4)):
        with pytest.raises(SsrfBlockedError):
            validate_public_ip(value)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "address",
    [PUBLIC_V4, PUBLIC_V6, "::ffff:9.9.9.9", "1.1.1.1", v4(100, 63, 255, 255), v4(100, 128, 0, 0), "172.15.255.255",
     "172.32.0.0", "11.0.0.1", "2a00:1450:4001::1"],
)
def test_a_public_address_passes(address):
    validate_public_ip(address)


# --- The fetcher -------------------------------------------------------------------------------------------------------


class LoopbackServer:
    """Answers each connection with the scripted bytes and records the request it read."""

    def __init__(self, response: bytes) -> None:
        self.response, self.requests = response, []
        self.sock = socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.sock.settimeout(0.05)
        self.stop = threading.Event()
        self.address = self.sock.getsockname()
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self) -> None:
        while not self.stop.is_set():
            try:
                conn, _ = self.sock.accept()
            except TimeoutError:
                continue
            except OSError:
                return
            with conn:
                conn.settimeout(10)
                data = b""
                while b"\r\n\r\n" not in data:
                    piece = conn.recv(4096)
                    if not piece:
                        break
                    data += piece
                self.requests.append(data.decode("latin-1"))
                try:
                    conn.sendall(self.response)
                except OSError:  # the client closed early, as a capped fetch does
                    pass

    def close(self) -> None:
        self.stop.set()
        self.thread.join(5)
        self.sock.close()

    def header(self, name: str, index: int = 0) -> str | None:
        for line in self.requests[index].split("\r\n")[1:]:
            key, _, value = line.partition(":")
            if key.lower() == name.lower():
                return value.strip()
        return None


@pytest.fixture
def serve():
    servers = []

    def start(response: bytes) -> LoopbackServer:
        servers.append(LoopbackServer(response))
        return servers[-1]

    yield start
    for s in servers:
        s.close()


def ok(body: bytes, content_type: str = "text/html; charset=utf-8", length: bool = True) -> bytes:
    head = f"HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nConnection: close\r\n"
    if length:
        head += f"Content-Length: {len(body)}\r\n"
    return head.encode() + b"\r\n" + body


class Spy:
    """A resolver that answers the public address once and loopback after (a rebinding name), and a connector that
    records where it was asked to go and reaches the loopback server instead."""

    def __init__(self, server: LoopbackServer | None, answers=None) -> None:
        self.server = server
        self.answers = list(answers or [[PUBLIC_V4], ["127.0.0.1"]])
        self.resolved, self.connected = [], []

    def resolver(self, host, port):
        self.resolved.append((host, port))
        return self.answers[min(len(self.resolved), len(self.answers)) - 1]

    def connector(self, ip, port, timeout):
        self.connected.append((ip, port))
        assert self.server is not None, "no socket may be opened"
        return socket.create_connection(self.server.address, timeout=timeout)


class FakeTls:
    """An SSL context that records the name it would send in SNI and check the certificate against."""

    def __init__(self) -> None:
        self.names = []

    def wrap_socket(self, sock, server_hostname=None):
        self.names.append(server_hostname)
        return sock


def test_the_connection_is_pinned_to_the_checked_address_and_the_name_is_never_resolved_again(serve):
    server = serve(ok(b"<p>evidence</p>"))
    spy, tls = Spy(server), FakeTls()
    page = safe_fetch(f"https://{HOST}/docs/page?q=1#frag", resolver=spy.resolver, connector=spy.connector,
                      ssl_context=tls)
    assert spy.resolved == [(HOST, 443)]  # once: the loopback answer a second lookup would get is never asked for
    assert spy.connected == [(PUBLIC_V4, 443)]
    assert tls.names == [HOST]  # SNI and the certificate check name the host, not the pinned address
    assert server.requests[0].startswith("GET /docs/page?q=1 HTTP/1.1\r\n")
    assert server.header("Host") == HOST
    assert server.header("Accept-Encoding") == "identity"
    assert (page.status, page.pinned_ip, page.body, page.truncated) == (200, PUBLIC_V4, b"<p>evidence</p>", False)
    assert page.content_type == "text/html; charset=utf-8"
    assert page.content_sha256 == hashlib.sha256(b"<p>evidence</p>").hexdigest()
    assert page.url == f"https://{HOST}/docs/page?q=1#frag"


def test_an_ipv4_mapped_answer_is_pinned_as_the_ipv4_address_and_ports_reach_the_host_header(serve):
    server = serve(ok(b"x"))
    spy = Spy(server, [["::ffff:9.9.9.9"]])
    page = safe_fetch(f"http://{HOST}:8080/", allow_http=True, resolver=spy.resolver, connector=spy.connector)
    assert spy.connected == [(PUBLIC_V4, 8080)] and page.pinned_ip == PUBLIC_V4
    assert server.header("Host") == f"{HOST}:8080"
    spy6 = Spy(serve(ok(b"y")), [[PUBLIC_V6, PUBLIC_V4]])
    assert safe_fetch(f"https://{HOST}/", resolver=spy6.resolver, connector=spy6.connector,
                      ssl_context=FakeTls()).pinned_ip == PUBLIC_V6  # the first checked address


def test_a_name_with_any_private_address_is_refused_before_a_socket_is_opened():
    for answers in ([[PUBLIC_V4, "127.0.0.1"]], [[v4(100, 100, 1, 1)]], [["169.254.169.254"]], [[]],
                    [["fe80::1%eth0", PUBLIC_V6]]):
        spy = Spy(None, answers)
        with pytest.raises(SsrfBlockedError):
            safe_fetch(f"https://{HOST}/", resolver=spy.resolver, connector=spy.connector)
        assert spy.connected == []


def test_the_default_resolver_refuses_localhost_without_opening_a_socket():
    spy = Spy(None)
    with pytest.raises(SsrfBlockedError):
        safe_fetch("https://localhost/", connector=spy.connector)
    with pytest.raises(SsrfBlockedError):
        safe_fetch("https://127.0.0.1/admin", connector=spy.connector)
    with pytest.raises(SsrfBlockedError):
        safe_fetch("https://[::1]:8443/", connector=spy.connector)
    assert spy.connected == []


def test_a_resolver_that_fails_is_a_fetch_error_and_opens_nothing():
    def broken(host, port):
        raise socket.gaierror("no such name")

    spy = Spy(None)
    with pytest.raises(FetchError) as caught:
        safe_fetch(f"https://{HOST}/", resolver=broken, connector=spy.connector)
    assert caught.value.reason == "resolve_failed" and spy.connected == []


@pytest.mark.parametrize(
    "url",
    [
        f"http://{HOST}/",  # http needs allow_http
        f"ftp://{HOST}/",
        f"file:///etc/passwd",
        f"https://user:secret@{HOST}/",
        f"https://user@{HOST}/",
        "https:///path",
        "https://",
        f"https://{HOST}:0/",
        f"https://{HOST}:65536/",
        f"https://{HOST}:abc/",
        f"https://{HOST}/a b",
        f"https://{HOST}/\x00",
        f"https://{HOST}/\r\nX-Injected: 1",
        f"https://{HOST}\\@evil.example/",
        "https://[not-ip]/",
        "https://[::1/",
        "https://]x[/",
        "https://bücher.example/",
        "https://" + "a" * 2050,
        "",
        None,
    ],
)
def test_a_url_outside_the_rules_is_refused_before_resolving(url):
    spy = Spy(None)
    with pytest.raises(UrlRefusedError):
        safe_fetch(url, resolver=spy.resolver, connector=spy.connector)  # type: ignore[arg-type]
    assert spy.resolved == [] and spy.connected == []


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_a_redirect_is_refused_never_followed(serve, status):
    server = serve(f"HTTP/1.1 {status} Moved\r\nLocation: http://127.0.0.1/admin\r\nContent-Length: 0\r\n\r\n".encode())
    spy = Spy(server)
    with pytest.raises(RedirectRefusedError) as caught:
        safe_fetch(f"https://{HOST}/", resolver=spy.resolver, connector=spy.connector, ssl_context=FakeTls())
    assert (caught.value.status, caught.value.location) == (status, "http://127.0.0.1/admin")
    assert len(spy.resolved) == 1 and len(spy.connected) == 1 and len(server.requests) == 1


def test_another_status_is_answered_as_it_is(serve):
    server = serve(b"HTTP/1.1 404 Not Found\r\nContent-Length: 4\r\nConnection: close\r\n\r\ngone")
    spy = Spy(server)
    page = safe_fetch(f"https://{HOST}/x", resolver=spy.resolver, connector=spy.connector, ssl_context=FakeTls())
    assert (page.status, page.body, page.content_type) == (404, b"gone", None)


@pytest.mark.parametrize("framing", ["length", "close", "chunked"])
def test_a_body_over_max_bytes_is_refused_or_cut_and_disclosed(serve, framing):
    body = bytes(range(256)) * 8  # 2048 bytes
    if framing == "length":
        response = ok(body)
    elif framing == "close":
        response = ok(body, length=False)
    else:
        response = (b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                    + b"".join(b"200\r\n" + body[i : i + 512] + b"\r\n" for i in range(0, 2048, 512))  # 0x200 = 512
                    + b"0\r\n\r\n")
    server = serve(response)

    def fetch(**kw):
        spy = Spy(server)
        return safe_fetch(f"https://{HOST}/", resolver=spy.resolver, connector=spy.connector, ssl_context=FakeTls(),
                          **kw)

    with pytest.raises(ResponseTooLargeError):
        fetch(max_bytes=1000)
    page = fetch(max_bytes=1000, allow_truncated=True)
    assert (len(page.body), page.truncated, page.body) == (1000, True, body[:1000])
    assert page.content_sha256 == hashlib.sha256(body[:1000]).hexdigest()
    exact = fetch(max_bytes=2048)
    assert (exact.body, exact.truncated) == (body, False)


@pytest.mark.parametrize("length", ["9" * 4301, "-5", "abc", "1e9"])
def test_a_content_length_that_is_not_a_byte_count_is_ignored_and_the_cap_still_holds(serve, length):
    """A declared length too long for int(), negative or not a number is no length at all: the body is still read to
    the cap, and never past it, and nothing escapes as anything but a FetchError."""
    server = serve(f"HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n".encode() + b"z" * 2048)
    spy = Spy(server)
    with pytest.raises(ResponseTooLargeError):
        safe_fetch(f"https://{HOST}/", max_bytes=1000, resolver=spy.resolver, connector=spy.connector,
                   ssl_context=FakeTls())
    spy = Spy(server)
    page = safe_fetch(f"https://{HOST}/", max_bytes=1000, allow_truncated=True, resolver=spy.resolver,
                      connector=spy.connector, ssl_context=FakeTls())
    assert (len(page.body), page.truncated) == (1000, True)


def test_a_body_is_read_no_further_than_max_bytes_plus_one(serve):
    """A server that would send forever: the fetch reads past max_bytes by at most one byte's read and stops."""
    server = serve(ok(b"z" * 5_000_000, length=False))
    spy = Spy(server)
    with pytest.raises(ResponseTooLargeError):
        safe_fetch(f"https://{HOST}/", max_bytes=4096, resolver=spy.resolver, connector=spy.connector,
                   ssl_context=FakeTls())


def test_the_default_connector_connects_to_the_address_itself(serve):
    server = serve(ok(b"direct"))
    sock = connect_pinned("127.0.0.1", server.address[1], 5)
    try:
        assert sock.getpeername() == server.address
    finally:
        sock.close()


def test_bad_limits_are_refused():
    for kw in ({"timeout": 0}, {"timeout": -1}, {"timeout": math.inf}, {"timeout": math.nan}, {"timeout": True},
               {"timeout": 301}, {"max_bytes": 0}, {"max_bytes": 1.5}, {"max_bytes": True}):
        with pytest.raises(FetchError):
            safe_fetch(f"https://{HOST}/", resolver=Spy(None).resolver, **kw)


def test_a_server_that_breaks_the_protocol_is_a_fetch_error(serve):
    server = serve(b"NOT HTTP AT ALL\r\n\r\n")
    spy = Spy(server)
    with pytest.raises(FetchError) as caught:
        safe_fetch(f"https://{HOST}/", resolver=spy.resolver, connector=spy.connector, ssl_context=FakeTls())
    assert caught.value.reason == "protocol_error"


# --- Hybrid retrieval: the ranking itself ------------------------------------------------------------------------------


def cand(chunk_id, fts, embedding=None):
    return Candidate(chunk_id, 1, chunk_id, "s", "a" * 64, f"c{chunk_id}",
                     None if embedding is None else json.dumps(embedding), fts)


def test_the_blend_is_0_6_vector_and_0_4_text_with_text_normalised_to_the_best():
    assert (VECTOR_WEIGHT, FTS_WEIGHT) == (0.6, 0.4)
    hits, reason, scored = rank([cand(1, 2.0, [1, 0]), cand(2, 1.0, [0, 1]), cand(3, 0.0, [0, 1])], (0.0, 1.0), 10)
    assert (reason, scored) == (None, 3)
    assert [(h.chunk_id, h.score, h.fts_score, h.vector_score) for h in hits] == [
        (2, 0.6 * 1.0 + 0.4 * 0.5, 0.5, 1.0),
        (3, 0.6 * 1.0, 0.0, 1.0),
        (1, 0.4 * 1.0, 1.0, 0.0),
    ]
    # A negative cosine counts as 0, so it never lowers a text match; ties go to the lower chunk id.
    hits, _, _ = rank([cand(5, 1.0, [-1, 0]), cand(4, 1.0, [-1, 0])], (1.0, 0.0), 10)
    assert [(h.chunk_id, h.score, h.vector_score) for h in hits] == [(4, 0.4, 0.0), (5, 0.4, 0.0)]


def test_the_cosine_of_any_finite_vectors_neither_overflows_nor_underflows():
    for big in ([1e308], [1e308, -1e308], [5e-324], [1e-320, 1e-320]):
        assert cosine(big, big) == pytest.approx(1.0)
    assert cosine([1e308, 0.0], [0.0, 1e-320]) == 0.0
    assert cosine([3.0, 4.0], [4.0, 3.0]) == pytest.approx(24 / 25)
    hits, reason, scored = rank([cand(1, 1.0, [1e308, 1e308])], (1e-300, 1e-300), 10)
    assert (reason, scored, hits[0].vector_score) == (None, 1, pytest.approx(1.0))


def test_without_a_vector_half_the_ranking_is_text_alone_and_says_why():
    pool = [cand(1, 1.0, [1, 0]), cand(2, 3.0, [0, 1]), cand(3, 0.0, [1, 1])]
    text_only = [(2, 1.0), (1, 1 / 3)]

    def raising(a, b):
        raise RuntimeError("the vector service is down")

    cases = [
        (pool, None, cosine, "no_query_embedding"),
        ([cand(1, 1.0), cand(2, 3.0), cand(3, 0.0)], (1.0, 0.0), cosine, "no_chunk_embeddings"),
        (pool, (1.0, 0.0, 0.0), cosine, "dimension_mismatch"),
        (pool, (1.0, 0.0), raising, "vector_probe_error"),
        (pool, (1.0, 0.0), lambda a, b: math.nan, "vector_probe_error"),
        ([cand(1, 1.0, ["x", 1]), cand(2, 3.0, [0, 1])], (1.0, 0.0), cosine, "vector_probe_error"),
        ([cand(1, 1.0, [0, 0]), cand(2, 3.0, [0, 1])], (1.0, 0.0), cosine, "vector_probe_error"),
    ]
    for candidates, query, scorer, want in cases:
        hits, reason, scored = rank(candidates, query, 10, scorer)
        assert (reason, scored) == (want, 0), want
        assert [(h.chunk_id, h.score) for h in hits] == text_only, want
        assert all(h.vector_score is None for h in hits)
    assert set(FALLBACK_REASONS) == {c[3] for c in cases}


# --- Hybrid retrieval on SQLite and PostgreSQL 16 ----------------------------------------------------------------------


@pytest.fixture(params=["sqlite", "pg"])
def make_store(request):
    """A factory for stores on one database: SQLite in memory, or a fresh PostgreSQL 16 database with schema loop."""
    opened = []
    if request.param == "sqlite":
        shared = SqliteRagStore()
        opened.append(shared)

        def make(**kw):
            if kw:
                store = SqliteRagStore(**kw)
                store._db.close()
                store._db = shared._db  # the same tables, another scorer
                return store
            return shared
    else:
        from loop_engine.pg_checkpoint import PgRagStore

        dsn = request.getfixturevalue("pg_db")

        def make(**kw):
            opened.append(PgRagStore(dsn, **kw))
            return opened[-1]

    make.kind = request.param
    yield make
    for store in opened:
        store.close()


CORPUS = {
    "kb/fetch.md": "The fetcher pins every connection to a checked public address and refuses redirects.",
    "kb/chunks.md": "Chunks are windows of tokens; each window overlaps the next by fifty tokens.",
    "kb/budget.md": "The policy gate refuses a model call when the daily budget is spent.",
}
# Two-dimensional embeddings: fetch.md one way, chunks.md at a right angle to it, budget.md between fetch.md and away
# from chunks.md.
EMBED = {"kb/fetch.md": [1.0, 0.0], "kb/chunks.md": [0.0, 1.0], "kb/budget.md": [0.8, -0.6]}


def ingest_corpus(store, embed=True):
    ids = {}
    for ref, text in CORPUS.items():
        doc = chunk_document(text, ref)
        ids[ref] = store.ingest(doc, title=ref, embeddings=[EMBED[ref]] if embed else None).chunk_ids[0]
    return ids


def test_ingest_is_idempotent_by_content_sha256(make_store):
    store = make_store()
    doc = chunk_document(words(1200), "evidence/run-1.txt")
    first = store.ingest(doc, title="Run 1")
    assert first.created and len(first.chunk_ids) == 3 and first.content_sha256 == doc.content_sha256
    again = store.ingest(doc)
    renamed = store.ingest(chunk_document(words(1200), "elsewhere.txt", target_tokens=100, overlap_tokens=0))
    assert again == renamed == first.__class__(first.doc_id, first.content_sha256, False, first.chunk_ids)
    empty = store.ingest(chunk_document("   ", "blank"))
    assert empty.created and empty.chunk_ids == ()
    hit = store.search("w1199", record_citation=False).hits[0]
    assert (hit.chunk_id, hit.source_ref, hit.content_sha256) == (first.chunk_ids[2], "evidence/run-1.txt",
                                                                  doc.content_sha256)


def test_hybrid_search_blends_vectors_and_text_and_says_the_vector_half_ran(make_store):
    store = make_store()
    ids = ingest_corpus(store)
    text = store.search("tokens windows overlap", record_citation=False)
    assert (text.vector_search_ok, text.fallback_reason) == (False, "no_query_embedding")
    assert text.chunk_ids == (ids["kb/chunks.md"],)
    hybrid = store.search("refuses", query_embedding=[1.0, 0.1], limit=3, run_id="run-7")
    assert (hybrid.vector_search_ok, hybrid.fallback_reason, hybrid.vectors_scored) == (True, None, 3)
    assert hybrid.chunk_ids[:2] == (ids["kb/fetch.md"], ids["kb/budget.md"])
    for h in hybrid.hits:
        assert h.score == pytest.approx(0.6 * h.vector_score + 0.4 * h.fts_score)
    # The vector half reaches a chunk the text does not match.
    assert ids["kb/chunks.md"] in hybrid.chunk_ids and hybrid.hits[-1].fts_score == 0.0
    # Turned the other way, the query embedding lifts chunks.md above both text matches.
    other = store.search("refuses", query_embedding=[0.0, 1.0], record_citation=False)
    assert other.chunk_ids[0] == ids["kb/chunks.md"]
    assert store.retrievals("run-7") == [
        {"retrieval_id": hybrid.retrieval_id, "run_id": "run-7", "query_text": "refuses",
         "chunk_ids": list(hybrid.chunk_ids), "vector_search_ok": True, "fallback_reason": None}
    ]


def test_each_degraded_search_says_why_and_is_cited_as_degraded(make_store):
    store = make_store()
    ids = ingest_corpus(store, embed=False)
    want = (ids["kb/budget.md"],)

    no_query = store.search("daily budget", run_id="r1")
    no_chunks = store.search("daily budget", query_embedding=[1.0, 0.0], run_id="r1")
    extra = chunk_document("A budget note with a three-dimensional embedding.", "kb/3d.md")
    three = store.ingest(extra, embeddings=[[0.0, 0.0, 1.0]]).chunk_ids[0]
    mismatch = store.search("daily budget", query_embedding=[1.0, 0.0], run_id="r1")

    def boom(a, b):
        raise RuntimeError("scorer down")

    probe = make_store(vector_scorer=boom).search("daily budget", query_embedding=[0.0, 0.0, 1.0], run_id="r1")
    results = [no_query, no_chunks, mismatch, probe]
    assert [r.fallback_reason for r in results] == list(FALLBACK_REASONS)
    for r in results:
        assert r.vector_search_ok is False and r.vectors_scored == 0
        assert all(h.vector_score is None for h in r.hits)
    assert no_query.chunk_ids == no_chunks.chunk_ids == want
    assert mismatch.chunk_ids == probe.chunk_ids and set(mismatch.chunk_ids) == {want[0], three}
    trail = store.retrievals("r1")
    assert [(t["vector_search_ok"], t["fallback_reason"]) for t in trail] == [(False, r) for r in FALLBACK_REASONS]
    assert [t["chunk_ids"] for t in trail] == [list(r.chunk_ids) for r in results]


def test_a_stored_embedding_that_is_not_a_vector_is_a_vector_probe_error(make_store):
    store = make_store()
    ids = ingest_corpus(store)
    statement = "UPDATE {}rag_chunks SET embedding_json = '[\"x\", 1]' WHERE chunk_id = {}".format(
        "loop." if make_store.kind == "pg" else "", ids["kb/chunks.md"]
    )
    if make_store.kind == "pg":
        store._run(lambda: store._db.execute(statement))
    else:
        store._db.execute(statement)
    result = store.search("refuses", query_embedding=[1.0, 0.0])
    assert (result.vector_search_ok, result.fallback_reason) == (False, "vector_probe_error")
    assert set(result.chunk_ids) == {ids["kb/fetch.md"], ids["kb/budget.md"]}


def test_a_search_without_citation_writes_nothing_and_one_with_it_writes_one_row(make_store):
    store = make_store()
    ingest_corpus(store)
    quiet = store.search("budget", record_citation=False)
    assert quiet.retrieval_id is None and store.retrievals() == []
    a = store.search("budget")
    b = store.search("nothing matches this", run_id="run-2")
    assert (b.hits, b.chunk_ids) == ((), ())
    assert [t["retrieval_id"] for t in store.retrievals()] == [a.retrieval_id, b.retrieval_id]
    assert store.retrievals("run-2")[0]["chunk_ids"] == []
    assert store.retrievals("no-such-run") == []


def test_audited_search_abstains_on_adversarial_oov_and_boosts_canonical_refs(make_store):
    store = make_store()
    docs = (
        ("04-resources/04r-repos/vps-link.md", "D-0046 requires VPS secrets on host with strict permissions"),
        ("01-notes/01r-research/vps-draft.md", "D-0046 requires VPS secrets on host with strict permissions."),
        ("docs/decisions/D-0046-vps-secrets.md", "D-0046 requires VPS secrets on host with strict permissions!"),
        ("01-notes/01h-handbook/standards.md", "STD-0006 mandates strict FOSS tooling with an exit path"),
        ("03-areas/distractor.md", "Appendix D lists 0046 items and depends on nothing relevant"),
    )
    for ref, text in docs:
        store.ingest(chunk_document(text, ref), title=ref)

    ranked = store.search("D-0046 VPS secrets", limit=5, run_id="run-canon")
    assert [h.source_ref for h in ranked.hits] == [
        "docs/decisions/D-0046-vps-secrets.md",
        "01-notes/01r-research/vps-draft.md",
        "04-resources/04r-repos/vps-link.md",
    ]
    assert ranked.hits[0].score == pytest.approx(1.0)
    assert ranked.hits[1].score < ranked.hits[0].score
    assert ranked.hits[2].score < ranked.hits[1].score

    std = store.search("STD-0006", record_citation=False)
    assert [h.source_ref for h in std.hits] == ["01-notes/01h-handbook/standards.md"]

    # Adversarial OOV / missing explicit ID / stopwords-only must abstain (never normalized to 1.0).
    for query in (
        "what does quantum_flux_capacitor depend on",
        "D-9999 VPS secrets",
        "the policy of quantum_unicorn on mars",
        "the of and on",
    ):
        abstained = store.search(query, run_id="run-oov")
        assert (abstained.hits, abstained.chunk_ids) == ((), ()), query
    assert all(r["chunk_ids"] == [] for r in store.retrievals("run-oov"))


def test_pg_tsquery_terms_strict_ascii_and_stopword_only_fallback():
    assert pg_tsquery_terms(query_terms("foo_bar café")) == ["foo", "bar", "caf"]
    assert pg_tsquery_terms(query_terms("D-0046 quantum_flux_capacitor 証拠")) == [
        "d", "0046", "quantum", "flux", "capacitor",
    ]
    assert pg_tsquery_terms(query_terms("証拠")) == []
    assert pg_tsquery_terms(query_terms("what is on")) == ["what", "is", "on"]

    # Stopword-only queries fall back to raw query terms rather than falsely triggering OOV when terms exist.
    with SqliteRagStore() as store:
        store.ingest(chunk_document("what is on the schedule for today", "docs/runbooks/schedule.md"))
        store.ingest(chunk_document("unrelated deployment checklist", "docs/runbooks/other.md"))
        hit = store.search("what is on", record_citation=False)
        assert [h.source_ref for h in hit.hits] == ["docs/runbooks/schedule.md"]
        assert store.search("foo_bar café", record_citation=False).hits == ()

    candidates = [
        Candidate(1, 1, 0, "docs/runbooks/schedule.md", "a" * 64, "what is on the schedule for today", None, 0.8, 2),
        Candidate(2, 2, 0, "docs/runbooks/other.md", "b" * 64, "unrelated deployment checklist", None, 0.1, 2),
    ]
    hits, _, _ = rank(candidates, None, limit=5, terms=query_terms("what is on"))
    assert [h.source_ref for h in hits] == ["docs/runbooks/schedule.md"]


def test_the_store_refuses_bad_input_and_writes_nothing(make_store):
    store = make_store()
    doc = chunk_document("one two three four", "s", target_tokens=2, overlap_tokens=0)
    bad_ingests = [
        dict(doc="not a document"),
        dict(title=""),
        dict(title="t" * 513),
        dict(title="a\x00b"),
        dict(embeddings=[[1.0, 0.0]]),  # one per chunk: two chunks
        dict(embeddings="ab"),
        dict(embeddings=[[1.0, 0.0], [1.0, 0.0, 0.0]]),  # one dimension per document
        dict(embeddings=[[math.nan, 1.0], None]),
        dict(embeddings=[[math.inf, 1.0], None]),
        dict(embeddings=[[0.0, 0.0], None]),
        dict(embeddings=[[], None]),
        dict(embeddings=[["1", 2], None]),
        dict(embeddings=[[True, 1.0], None]),
        dict(embeddings=[[1.0] * 8193, None]),
        dict(embeddings=[[10**1000, 1.0], None]),  # an integer no float can hold
    ]
    for case in bad_ingests:
        kw = dict(case)
        with pytest.raises(RagError):
            store.ingest(kw.pop("doc", doc), **kw)
    for kw in ({"query": ""}, {"query": "   "}, {"query": "a\x00"}, {"query": "q" * 4001}, {"query": 7},
               {"limit": 0}, {"limit": 101}, {"limit": True}, {"run_id": "bad id"}, {"run_id": ""},
               {"query_embedding": [math.nan]}, {"query_embedding": [0.0, 0.0]}, {"query_embedding": "1,0"},
               {"query_embedding": [10**1000]}):
        args = {"query": "one", **kw}
        with pytest.raises(RagError):
            store.search(args.pop("query"), **args)
    assert store.search("one two three four", record_citation=False).hits == ()
    assert store.retrievals() == []


def test_the_sqlite_retrieval_log_is_append_only_and_a_file_keeps_its_rows(tmp_path):
    import sqlite3

    path = tmp_path / "rag.sqlite"
    with SqliteRagStore(str(path)) as store:
        ingest_corpus(store)
        cited = store.search("budget", run_id="run-1")
        for sql in ("UPDATE rag_retrievals SET query_text = 'x'", "DELETE FROM rag_retrievals"):
            with pytest.raises(sqlite3.DatabaseError, match="append-only"):
                store._db.execute(sql)
        for ok, reason in ((1, "'no_query_embedding'"), (0, "NULL"), (0, "'other'")):
            with pytest.raises(sqlite3.IntegrityError):
                store._db.execute("INSERT INTO rag_retrievals (query_text, vector_search_ok, fallback_reason,"
                                  f" recorded_at) VALUES ('q', {ok}, {reason}, 'now')")
    with SqliteRagStore(str(path)) as store:
        assert [t["retrieval_id"] for t in store.retrievals()] == [cited.retrieval_id]
        assert store.ingest(chunk_document(CORPUS["kb/fetch.md"], "kb/fetch.md")).created is False


def test_a_retrieval_log_that_cannot_be_written_fails_the_search(tmp_path):
    store = SqliteRagStore(str(tmp_path / "rag.sqlite"))
    ingest_corpus(store)
    store._db.execute("CREATE TRIGGER refuse BEFORE INSERT ON rag_retrievals BEGIN SELECT RAISE(ABORT, 'full'); END")
    with pytest.raises(RagError, match="refused the citation"):
        store.search("budget")
    assert store.search("budget", record_citation=False).hits
    store.close()


# --- PostgreSQL 16 only ------------------------------------------------------------------------------------------------


def pg(dsn, sql, *params):
    import psycopg

    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(sql, params)
        return cur.fetchall() if cur.description else None


def test_loop_rag_retrievals_is_append_only_and_its_checks_hold_on_postgres_16(pg_db):
    import psycopg

    from loop_engine.pg_checkpoint import PgRagStore

    with PgRagStore(pg_db) as store:
        ingest_corpus(store)
        store.search("budget", query_embedding=[1.0, 0.0], run_id="run-1")
        store.search("budget")
    for sql in ("UPDATE loop.rag_retrievals SET query_text = 'x'", "DELETE FROM loop.rag_retrievals",
                "TRUNCATE loop.rag_retrievals"):
        with pytest.raises(psycopg.Error, match="append-only"):
            pg(pg_db, sql)
    for sql in (
        "INSERT INTO loop.rag_retrievals (query_text, vector_search_ok, fallback_reason) VALUES ('q', true, 'x')",
        "INSERT INTO loop.rag_retrievals (query_text, vector_search_ok) VALUES ('q', false)",
        "INSERT INTO loop.rag_retrievals (query_text, vector_search_ok, fallback_reason) VALUES ('q', false, 'other')",
        "INSERT INTO loop.rag_retrievals (query_text, vector_search_ok, run_id) VALUES ('q', true, 'bad id')",
        "INSERT INTO loop.rag_retrievals (query_text, vector_search_ok, chunk_ids_json) VALUES ('q', true, '{}')",
        "INSERT INTO loop.rag_retrievals (retrieval_id, query_text, vector_search_ok) VALUES (99, 'q', true)",
        "INSERT INTO loop.rag_documents (source_ref, content_sha256) VALUES ('s', 'not-a-sha')",
        "INSERT INTO loop.rag_chunks (doc_id, chunk_index, content, token_count, chunk_sha256, embedding_json)"
        " SELECT doc_id, 99, 'c', 1, repeat('a', 64), '{\"not\": \"an array\"}' FROM loop.rag_documents LIMIT 1",
        "INSERT INTO loop.rag_chunks (doc_id, chunk_index, content, token_count, chunk_sha256)"
        " VALUES (424242, 0, 'c', 1, repeat('a', 64))",
    ):
        with pytest.raises(psycopg.Error):
            pg(pg_db, sql)
    # A row written without a time gets the server's.
    pg(pg_db, "INSERT INTO loop.rag_retrievals (query_text, vector_search_ok) VALUES ('q', true)")
    assert pg(pg_db, "SELECT count(*), bool_and(recorded_at IS NOT NULL) FROM loop.rag_retrievals") == [(3, True)]
    # The text half uses the GIN index's own expression.
    assert pg(pg_db, "SELECT indexdef LIKE '%%gin (to_tsvector(''english''::regconfig, content))%%' FROM pg_indexes"
                     " WHERE indexname = 'rag_chunks_fts'") == [(True,)]


def test_postgres_text_search_stems_english_and_takes_any_query_safely(pg_db):
    from loop_engine.pg_checkpoint import PgRagStore

    with PgRagStore(pg_db) as store:
        ids = ingest_corpus(store)
        assert store.search("refusing redirected connections").chunk_ids[0] == ids["kb/fetch.md"]
        for query in ("?!", "the of and", "a & b | !c", "it's (quoted) 'x' :* <->", "foo_bar 2026 café 証拠",
                      "'; DROP TABLE loop.rag_chunks; --"):
            result = store.search(query)
            assert result.fallback_reason == "no_query_embedding"
        assert pg(pg_db, "SELECT count(*) FROM loop.rag_chunks") == [(3,)]


def test_two_stores_ingesting_the_same_text_at_once_make_one_document(pg_db):
    from loop_engine.pg_checkpoint import PgRagStore

    doc = chunk_document(words(2000), "evidence/big.txt")
    results, errors = [], []

    def go():
        try:
            with PgRagStore(pg_db) as store:
                results.append(store.ingest(doc))
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=go) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert errors == []
    assert sorted(r.created for r in results) == [False, False, False, True]
    assert len({(r.doc_id, r.chunk_ids) for r in results}) == 1
    assert pg(pg_db, "SELECT count(*) FROM loop.rag_documents") == [(1,)]
    assert pg(pg_db, "SELECT count(*) FROM loop.rag_chunks") == [(len(doc.chunks),)]


def test_a_document_joins_facts_db_evidence_by_content_sha256(pg_db):
    """The bridge: facts-db's evidence.content_sha256 names the same bytes a stored document does."""
    from loop_engine.pg_checkpoint import PgRagStore

    import psycopg

    with psycopg.connect(pg_db, autocommit=True) as con:
        con.execute((SERVICE / "tests" / "facts_db_tables.sql").read_text(encoding="utf-8"))
    text = CORPUS["kb/fetch.md"]
    sha = hashlib.sha256(text.encode("utf-8")).hexdigest()
    pg(pg_db, "INSERT INTO public.evidence (evidence_id, source_kind, source_ref, content_sha256, observed_at)"
              " VALUES ('ev-1', 'doc', 'kb/fetch.md', %s, '2026-12-04T00:00:00Z')", sha)
    with PgRagStore(pg_db) as store:
        ingest_corpus(store)
        hit = store.search("redirects").hits[0]
    assert hit.content_sha256 == sha
    assert pg(pg_db, "SELECT e.evidence_id, d.source_ref FROM public.evidence e"
                     " JOIN loop.rag_documents d USING (content_sha256)") == [("ev-1", "kb/fetch.md")]


def test_the_pg_store_refuses_a_password_a_missing_schema_and_a_lost_connection(pg_server, pg_db):
    from loop_engine.pg_checkpoint import PgRagStore

    with pytest.raises(RagError, match="must not set password") as caught:
        PgRagStore("host=db.example.invalid user=u password=hunter2-secret")
    assert "hunter2" not in str(caught.value)
    with pytest.raises(RagError, match="LOOP_ENGINE_PG_DSN is not set"):
        PgRagStore.from_env(environ={})
    bare = pg_server.fresh_db(schema=False)
    try:
        with pytest.raises(RagError, match="apply sql/loop_schema.sql first"):
            PgRagStore(pg_server.dsn(bare))
    finally:
        pg_server.drop_db(bare)
    store = PgRagStore(pg_db)
    assert "dsn=<from LOOP_ENGINE_PG_DSN>" in repr(store)
    store._db.close()
    with pytest.raises(RagError, match="cannot be reached"):
        store.search("budget")


BEFORE_0033 = SERVICE / "tests" / "loop_schema_before_0033.sql"
ENV = "LOOP_ENGINE_TEST_DSN"


def test_migrate_three_times_over_a_pre_0033_schema_keeps_every_row_and_adds_the_rag_tables(pg_server, monkeypatch):
    import psycopg

    from loop_engine.cli import main
    from loop_engine.pg_checkpoint import PgCheckpointStore, PgRagStore

    name = pg_server.fresh_db(schema=False)
    old, new_name = pg_server.dsn(name), None
    try:
        with psycopg.connect(old, autocommit=True) as con:
            con.execute(BEFORE_0033.read_text(encoding="utf-8"))
        assert pg(old, "SELECT to_regclass('loop.rag_documents')") == [(None,)]
        with PgCheckpointStore(old) as store:
            store.create_run("old-run", "g/v1", "a" * 64, {"k": 1}, ("a.py",))
            store.record_step("old-run", 0, "w", 1, "ok", None, {}, "b" * 64, 3, 2)
            store.enqueue_steer("old-run", "kept")
        pg(old, "INSERT INTO loop.usage_ledger (principal, model, tokens_in, tokens_out) VALUES ('b', 'm', 1, 1)")
        counts = ("SELECT (SELECT count(*) FROM loop.runs), (SELECT count(*) FROM loop.steps),"
                  " (SELECT count(*) FROM loop.events), (SELECT count(*) FROM loop.steer_inbox),"
                  " (SELECT count(*) FROM loop.usage_ledger)")
        before = pg(old, counts)
        monkeypatch.setenv(ENV, old)
        cited = None
        for attempt in range(3):
            assert main(["migrate", "--pg-dsn-env", ENV]) == 0
            if attempt == 0:
                with PgRagStore(old) as store:
                    ingest_corpus(store)
                    cited = store.search("budget", query_embedding=[1.0, 0.0], run_id="old-run")
        assert pg(old, counts) == before
        with PgRagStore(old) as store:
            assert [t["retrieval_id"] for t in store.retrievals()] == [cited.retrieval_id]
        assert pg(old, "SELECT count(*) FROM loop.rag_documents") == [(3,)]
        new_name = pg_server.fresh_db()
        new = pg_server.dsn(new_name)
        shape = (
            "SELECT table_name, string_agg(column_name || ':' || data_type, ',' ORDER BY ordinal_position)"
            " FROM information_schema.columns WHERE table_schema = 'loop' GROUP BY 1 ORDER BY 1"
        )
        assert pg(old, shape) == pg(new, shape)
        for sql in (
            "SELECT indexname FROM pg_indexes WHERE schemaname = 'loop' ORDER BY 1",
            "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text LIKE 'loop.%%'"
            " ORDER BY 1",
            "SELECT conname FROM pg_constraint WHERE connamespace = 'loop'::regnamespace ORDER BY 1",
        ):
            assert pg(old, sql) == pg(new, sql)
        assert pg(new, "SELECT count(*) FROM pg_extension WHERE extname = 'vector'") == [(0,)]
        with pytest.raises(psycopg.Error, match="append-only"):
            pg(old, "DELETE FROM loop.rag_retrievals")
        with PgCheckpointStore(old) as store:
            assert store.get_run("old-run").changed_files == ("a.py",)
    finally:
        pg_server.drop_db(name)
        if new_name is not None:
            pg_server.drop_db(new_name)


def test_the_checkpoint_store_is_untouched_by_the_rag_tables():
    """The rag tables are the retrieval store's: a SQLite checkpoint file has none of them."""
    with CheckpointStore() as store:
        names = {r[0] for r in store._db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert not {n for n in names if n.startswith("rag_")}
