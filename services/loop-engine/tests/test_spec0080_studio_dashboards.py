"""Spec 0080: /studio's dashboards kept on the server (studio_dashboards.py; loop.studio_dashboards or the workbench
file's studio_dashboards) and serve's /workbench/studio/dashboards routes: create, replace, read, list and delete, the
256 KiB cap, the refusal of anything shaped like a key, and X-Central-Hub-Actor kept as updated_by. Each test runs on
SQLite and on a real PostgreSQL 16 (conftest's pg_db)."""

import datetime
import json

import pytest
from test_workbench import TOKEN, serve  # noqa: F401 - serve is a fixture

from loop_engine.api import _logged_route
from loop_engine.studio_dashboards import (CARDS_MAX, DASHBOARDS_MAX, PAGES_MAX, PAYLOAD_MAX, StudioDashboards,
                                           check_payload)
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid, WorkbenchNotFound

T0 = datetime.datetime(2026, 12, 8, 9, 0, tzinfo=datetime.timezone.utc)
ACTOR = {"X-Central-Hub-Actor": "web:jon"}


class Clock:
    def __init__(self):
        self.now = T0

    def __call__(self):
        return self.now

    def tick(self, minutes=1):
        self.now += datetime.timedelta(minutes=minutes)


def workspace(name="Ops", cards=2, prompt="Watch the night shift"):
    """A workspace as /studio's studio.ts saves it: version 2, the open page, pages of cards."""
    return {"version": 2, "active": "page-1", "pages": [{
        "version": 1, "id": "page-1", "name": name, "preset": "blank",
        "slicer": {"window": "all", "status": "all", "grade": "all", "agent": "all"},
        "cards": [{"id": f"prompt-{i}", "widget": "prompt", "w": 6, "h": "md", "title": f"Card {i}", "prompt": prompt}
                  for i in range(cards)]}]}


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    clock = Clock()
    if request.param == "sqlite":
        path = str(tmp_path / "wb.sqlite")
        make = lambda: SqliteWorkbenchStore(path, clock=clock)  # noqa: E731
    else:
        from loop_engine.pg_checkpoint import PgWorkbenchStore

        dsn = request.getfixturevalue("pg_db")
        make = lambda: PgWorkbenchStore(dsn, clock=clock)  # noqa: E731
    make.clock = clock
    return make


# --- the store ------------------------------------------------------------------------------------------------------------


def test_put_creates_then_replaces_whole_and_keeps_who_saved_it(factory):
    dashboards = StudioDashboards()
    with factory() as store:
        made, created = dashboards.put(store, "work-mac", {"name": "Ops", "payload": workspace()}, actor="web:jon")
        assert created is True and made["updated_by"] == "web:jon" and made["payload"] == workspace()
        assert made["created_at"] == made["updated_at"] == "2026-12-08T09:00:00.000000+00:00"
        factory.clock.tick()
        again, created = dashboards.put(store, "work-mac", {"name": "Ops (phone)", "payload": workspace(cards=1)},
                                        actor="mcp:rex")
        assert created is False and again["name"] == "Ops (phone)" and len(again["payload"]["pages"][0]["cards"]) == 1
        assert again["updated_by"] == "mcp:rex" and again["created_at"] == made["created_at"]
        assert again["updated_at"] == "2026-12-08T09:01:00.000000+00:00"
        assert dashboards.put(store, "home", {"name": "Home", "payload": workspace()}, actor=None)[0]["updated_by"] == "api"
        listed = dashboards.listing(store)
        assert [d["id"] for d in listed["dashboards"]] == ["home", "work-mac"] and listed["count"] == 2
        assert "payload" not in listed["dashboards"][0] and listed["dashboards"][0]["payload_chars"] > 0
        assert dashboards.delete(store, "home") == {"deleted": True, "id": "home"}
        with pytest.raises(WorkbenchNotFound):
            dashboards.get(store, "home")
        with pytest.raises(WorkbenchNotFound):
            dashboards.delete(store, "home")


@pytest.mark.parametrize("body", [
    {"name": "x"}, {"payload": workspace()}, {"name": "x", "payload": workspace(), "extra": 1},
    {"id": "other", "name": "x", "payload": workspace()}, {"name": "  ", "payload": workspace()},
    {"name": "a\nb", "payload": workspace()}, {"name": "n" * 121, "payload": workspace()},
    {"name": "sk-" + "a" * 30, "payload": workspace()},
    {"name": "x", "payload": []}, {"name": "x", "payload": {"pages": []}},
    {"name": "x", "payload": {"pages": [{"cards": "no"}]}},
    {"name": "x", "payload": {"pages": [{"cards": [1]}]}},
    {"name": "x", "payload": {"pages": [{"cards": []}] * (PAGES_MAX + 1)}},
    {"name": "x", "payload": {"pages": [{"cards": [{}] * (CARDS_MAX + 1)}]}},
    {"name": "x", "payload": {**workspace(), "deep": [[[[[[[[["too deep"]]]]]]]]]}},
    {"name": "x", "payload": {**workspace(), "n": float("nan")}},
])
def test_a_bad_dashboard_is_refused_whole(factory, body):
    with factory() as store, pytest.raises(WorkbenchInvalid):
        StudioDashboards().put(store, "d1", body, actor="web:jon")
    with factory() as store:
        assert StudioDashboards().listing(store)["count"] == 0


@pytest.mark.parametrize("secret", [
    "ghp_" + "A" * 36, "sk-ant-" + "b" * 40, "Bearer abcdefghijklmnop", "0123456789abcdef" * 3,
    "xoxb-" + "1" * 12 + "-" + "x" * 24,
])
def test_anything_shaped_like_a_key_is_refused_in_a_value_or_a_key(factory, secret):
    in_prompt = workspace(prompt=f"deploy with {secret}")
    in_key = {**workspace(), "config": {secret: 1}}
    with factory() as store:
        for payload in (in_prompt, in_key):
            with pytest.raises(WorkbenchInvalid, match="no key"):
                StudioDashboards().put(store, "d1", {"name": "x", "payload": payload}, actor="web:jon")
        assert StudioDashboards().listing(store)["count"] == 0


def test_the_payload_is_capped_at_256_kib_as_utf8():
    under = workspace(cards=1, prompt="é " * 80_000)  # 240,000 bytes
    assert len(check_payload(under).encode()) <= PAYLOAD_MAX
    over = workspace(cards=1, prompt="é " * 90_000)  # 180,000 characters but 270,000 bytes: the cap is bytes
    with pytest.raises(WorkbenchInvalid, match=str(PAYLOAD_MAX)):
        check_payload(over)


def test_at_most_a_hundred_dashboards_are_kept(tmp_path):
    with SqliteWorkbenchStore(str(tmp_path / "wb.sqlite")) as store:
        dashboards = StudioDashboards()
        small = {"version": 2, "pages": [{"cards": []}]}
        for i in range(DASHBOARDS_MAX):
            dashboards.put(store, f"d{i}", {"name": "x", "payload": small}, actor=None)
        with pytest.raises(WorkbenchInvalid, match="at most"):
            dashboards.put(store, "one-more", {"name": "x", "payload": small}, actor=None)
        assert dashboards.put(store, "d0", {"name": "y", "payload": small}, actor=None)[1] is False  # replace still works


# --- the routes -----------------------------------------------------------------------------------------------------------


def test_the_routes_create_list_read_replace_and_delete(serve, factory):  # noqa: F811
    call = serve(factory)
    path = "/workbench/studio/dashboards"
    assert call("GET", path)[:2] == (200, {"dashboards": [], "count": 0})
    status, body, _ = call("PUT", path + "/work-mac", {"name": "Ops", "payload": workspace()}, headers=ACTOR)
    assert status == 201 and body["dashboard"]["updated_by"] == "web:jon" and body["dashboard"]["payload"] == workspace()
    status, body, _ = call("PUT", path + "/work-mac", {"name": "Ops 2", "payload": workspace(cards=3)},
                           headers={"X-Central-Hub-Actor": "web:phone-user"})
    assert status == 200 and body["dashboard"]["updated_by"] == "web:phone-user"
    status, body, _ = call("GET", path)
    assert status == 200 and [(d["id"], d["name"]) for d in body["dashboards"]] == [("work-mac", "Ops 2")]
    status, body, _ = call("GET", path + "/work-mac")
    assert status == 200 and len(body["dashboard"]["payload"]["pages"][0]["cards"]) == 3
    assert call("PUT", path + "/work-mac", {"name": "x", "payload": workspace()})[1]["dashboard"]["updated_by"] == "api"
    assert call("DELETE", path + "/work-mac", headers=ACTOR)[:2] == (200, {"deleted": True, "id": "work-mac"})
    assert call("GET", path + "/work-mac")[0] == 404
    assert call("DELETE", path + "/work-mac")[0] == 404


def test_the_routes_refuse_a_large_or_secret_payload_without_echoing_it(serve, factory):  # noqa: F811
    call = serve(factory)
    path = "/workbench/studio/dashboards/d1"
    secret = "ghp_" + "Z" * 36
    status, body, _ = call("PUT", path, {"name": "x", "payload": workspace(prompt=secret)}, headers=ACTOR)
    assert status == 400 and "no key" in body["error"] and secret not in json.dumps(body)
    big = workspace(cards=1, prompt="word " * (PAYLOAD_MAX // 5))
    status, body, _ = call("PUT", path, {"name": "x", "payload": big}, headers=ACTOR)
    assert status in (400, 413) and "word word" not in json.dumps(body)
    huge = json.dumps({"name": "x", "payload": workspace(cards=1, prompt="w" * (PAYLOAD_MAX + 8192))}).encode()
    assert call("PUT", path, raw=huge, headers=ACTOR)[0] == 413
    assert call("GET", "/workbench/studio/dashboards")[1]["count"] == 0


@pytest.mark.parametrize("method,path,status", [
    ("POST", "/workbench/studio/dashboards", 405), ("PUT", "/workbench/studio/dashboards", 405),
    ("PATCH", "/workbench/studio/dashboards/d1", 405), ("GET", "/workbench/studio/dashboards/a/b", 404),
    ("GET", "/workbench/studio/dashboards?limit=1", 400), ("GET", "/workbench/studio/dashboards/Bad%20Id", 400),
])
def test_the_routes_refuse_a_bad_method_path_or_query(serve, factory, method, path, status):  # noqa: F811
    assert serve(factory)(method, path)[0] == status


def test_a_bad_actor_is_refused_and_no_token_is_401(serve, factory):  # noqa: F811
    call = serve(factory)
    path = "/workbench/studio/dashboards/d1"
    assert call("PUT", path, {"name": "x", "payload": workspace()}, headers={"X-Central-Hub-Actor": "bad actor"})[0] == 400
    assert call("GET", "/workbench/studio/dashboards", headers={"Authorization": "Bearer nope"})[0] == 401


def test_without_a_workbench_store_the_routes_are_503(serve):  # noqa: F811
    assert serve(None)("GET", "/workbench/studio/dashboards")[0] == 503


def test_the_log_names_the_route_never_the_id():
    assert _logged_route("/workbench/studio/dashboards/jon-private?x=1") == "/workbench/studio/dashboards/*"
    assert _logged_route("/workbench/studio/dashboards") == "/workbench/studio/dashboards"
