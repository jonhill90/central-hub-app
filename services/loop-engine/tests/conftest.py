import copy
import json
from pathlib import Path

SERVICE = Path(__file__).resolve().parents[1]
GRAPHS = sorted((SERVICE / "graphs").glob("*.json"))
STARTER = {p.stem: p for p in GRAPHS}


def starter(name: str) -> dict:
    return json.loads(STARTER[name].read_text(encoding="utf-8"))


def mutate(name: str, change) -> dict:
    """A deep copy of a starter graph with `change(data)` applied."""
    data = copy.deepcopy(starter(name))
    change(data)
    return data


def node(data: dict, node_id: str) -> dict:
    return next(n for n in data["nodes"] if n["id"] == node_id)


def edge(data: dict, source: str, on=None, target=None) -> dict:
    return next(
        e for e in data["edges"] if e["from"] == source and e.get("on") == on and (target is None or e["to"] == target)
    )


def minimal(nodes: list, edges: list, entry: str = "w", panels: list | None = None) -> dict:
    """A small graph with one declared connection, for cases a starter graph cannot show cleanly."""
    data = {
        "format": "loop-engine-graph/v1",
        "graph": "test/v1",
        "entry": entry,
        "connections": {"omniroute": {"adapter": "openai-compatible"}},
        "nodes": nodes,
        "edges": edges,
    }
    if panels is not None:
        data["panels"] = panels
    return data


def worker(node_id: str, model: str = "builder") -> dict:
    return {"id": node_id, "kind": "worker", "runner": {"connection": "omniroute", "model": model}}


# --- Runtime tests (spec 0019): no test reaches beyond loopback -------------------------------------------------------

import ipaddress  # noqa: E402
import socket  # noqa: E402

import pytest  # noqa: E402

_real_connect = socket.socket.connect


def _loopback_only(self, address):
    if self.family in (socket.AF_INET, socket.AF_INET6):
        host = address[0]
        try:
            loopback = ipaddress.ip_address(host).is_loopback
        except ValueError:
            loopback = host == "localhost"
        if not loopback:
            raise AssertionError("a test tried to reach a non-loopback address")
    return _real_connect(self, address)


@pytest.fixture(autouse=True)
def _no_external_network(monkeypatch):
    """Every test runs offline: a connection to anything but loopback fails the test (no live model call)."""
    monkeypatch.setattr(socket.socket, "connect", _loopback_only)
