import asyncio
import json
import os
import sys
from pathlib import Path

import pytest

from hub_mcp import notebook, remote


def _note(path: Path, title: str, body: str, note_id: str = "2026113000000001") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f'---\nid: {note_id}\ntitle: "{title}"\nstatus: active\nupdated: 2026-11-30\ntags: [x]\n---\n\n# {title}\n\n{body}\n',
        encoding="utf-8",
    )


@pytest.fixture
def nb(tmp_path, monkeypatch):
    root = tmp_path / "nb"
    _note(root / "01-notes/01r-research/r1.md", "Research One", "zebra research body", "1001")
    _note(root / "01-notes/01h-handbook/h1.md", "Handbook", "zebra handbook body", "1002")
    _note(root / "03-areas/a1.md", "Area", "zebra area body", "1003")
    _note(root / "01-notes/01a-atomic/at1.md", "Atomic", "zebra atomic body", "1004")
    _note(root / "04-resources/04r-repos/repo1.md", "Repo Link", "zebra repo link", "1005")
    for frozen in (
        "01-notes/01t-tasks", "01-notes/01w-worklogs", "01-notes/01i-incidents",
        "99-meta", "05-archive", "00-inbox/00d-dashboards",
    ):
        _note(root / frozen / "frozen.md", "Frozen", "zebra frozen body", "9999")
    (root / "secret.md").write_text("zebra outside", encoding="utf-8")
    monkeypatch.setenv("HUB_MCP_NOTEBOOK_DIR", str(root))
    return root


# ---------- frontmatter ----------

def test_parse_frontmatter_basic():
    fields, body = notebook.parse_frontmatter('---\nid: 1\ntitle: "T: x"\nstatus:\n---\nbody\n')
    assert fields == {"id": "1", "title": "T: x", "status": ""}
    assert body == 5


def test_parse_frontmatter_missing_or_unclosed():
    assert notebook.parse_frontmatter("no fm") == ({}, 0)
    assert notebook.parse_frontmatter("---\nid: 1\n") == ({}, 0)


# ---------- notebook_search ----------

def test_search_excludes_frozen_folders(nb):
    hits = notebook.search("zebra", limit=25)
    paths = {h["path"] for h in hits}
    assert len(hits) == 5
    assert all("frozen" not in p for p in paths)
    assert "secret.md" not in paths
    for bad in ("01t-tasks", "01w-worklogs", "01i-incidents", "99-meta", "05-archive", "00d-dashboards"):
        assert not any(bad in p for p in paths)


def test_search_hit_shape_and_source_kind(nb):
    hits = {h["path"]: h for h in notebook.search("zebra", limit=25)}
    repo = hits["04-resources/04r-repos/repo1.md"]
    assert repo["source_kind"] == "link-note-only"
    assert repo["id"] == "1005" and repo["title"] == "Repo Link"
    assert repo["status"] == "active" and repo["updated"] == "2026-11-30"
    assert "zebra" in repo["snippet"]
    for path, hit in hits.items():
        assert set(hit) >= {"path", "title", "id", "updated", "status", "source_kind", "snippet"}
        if not path.startswith("04-resources/"):
            assert hit["source_kind"] == "authoritative-note"


def test_search_limit_capped(nb):
    for i in range(40):
        _note(nb / f"03-areas/many/n{i}.md", f"N{i}", "kiwi")
    assert len(notebook.search("kiwi", limit=1000)) == 25
    assert len(notebook.search("kiwi", limit=3)) == 3


def test_search_folder_filter(nb):
    hits = notebook.search("zebra", folder="03-areas")
    assert [h["path"] for h in hits] == ["03-areas/a1.md"]


@pytest.mark.parametrize("folder", ["99-meta", "05-archive", "01-notes/01t-tasks", "../", "/etc", "03-areas/../99-meta"])
def test_search_folder_rejects_disallowed(nb, folder):
    with pytest.raises(ValueError):
        notebook.search("zebra", folder=folder)


def test_search_skips_escaping_symlink(nb):
    (nb / "03-areas/link.md").symlink_to(nb / "99-meta/frozen.md")
    paths = {h["path"] for h in notebook.search("frozen", limit=25)}
    assert "03-areas/link.md" not in paths


def test_search_skips_symlinked_subtree_root(tmp_path, monkeypatch):
    # Allowed subtree dirs that are themselves symlinks to frozen/external dirs.
    root = tmp_path / "nb2"
    external = tmp_path / "external"
    _note(root / "99-meta/frozen.md", "Frozen", "walrus frozen")
    _note(external / "ext.md", "External", "walrus external")
    _note(root / "01-notes/01r-research/ok.md", "Ok", "walrus ok")
    (root / "03-areas").symlink_to(root / "99-meta")
    (root / "01-notes/01a-atomic").symlink_to(external)
    (root / "04-resources").mkdir()
    (root / "04-resources/04r-repos").symlink_to(root / "99-meta")
    monkeypatch.setenv("HUB_MCP_NOTEBOOK_DIR", str(root))

    assert [h["path"] for h in notebook.search("walrus", limit=25)] == ["01-notes/01r-research/ok.md"]
    for folder in ("03-areas", "01-notes/01a-atomic", "04-resources/04r-repos"):
        with pytest.raises(ValueError):
            notebook.search("walrus", folder=folder)
    for rel in ("03-areas/frozen.md", "01-notes/01a-atomic/ext.md", "04-resources/04r-repos/frozen.md"):
        with pytest.raises(ValueError):
            notebook.read(rel)


def test_search_skips_symlinked_intermediate_dir(tmp_path, monkeypatch):
    # 01-notes itself symlinked elsewhere: its "allowed" children must not be served.
    root = tmp_path / "nb3"
    external = tmp_path / "ext-notes"
    _note(external / "01r-research/leak.md", "Leak", "walrus leak")
    _note(root / "03-areas/a.md", "A", "walrus area")
    (root / "01-notes").symlink_to(external)
    monkeypatch.setenv("HUB_MCP_NOTEBOOK_DIR", str(root))

    assert [h["path"] for h in notebook.search("walrus", limit=25)] == ["03-areas/a.md"]
    with pytest.raises(ValueError):
        notebook.read("01-notes/01r-research/leak.md")


def test_search_skips_symlinked_nested_dir(nb):
    (nb / "03-areas/nested").symlink_to(nb / "99-meta", target_is_directory=True)
    paths = {h["path"] for h in notebook.search("frozen", limit=25)}
    assert not any(p.startswith("03-areas/nested") for p in paths)
    with pytest.raises(ValueError):
        notebook.read("03-areas/nested/frozen.md")


def test_search_empty_query_rejected(nb):
    with pytest.raises(ValueError):
        notebook.search("   ")


def test_searchable_subtrees_equal_hub_orients_authoritative_roots():
    from hub_mcp import orient

    assert sorted(s + "/" for s in notebook.ALLOWED_SUBTREES) == sorted(orient.AUTHORITATIVE_ROOTS)
    frozen = {r.rstrip("/") for r in orient.FROZEN_ROOTS} | {"99-meta", "05-archive"}
    assert not frozen & set(notebook.ALLOWED_SUBTREES)


def test_projects_are_searchable_and_readable(nb):
    _note(nb / "02-projects/central-hub/README.md", "Central Hub", "zebra project body", "1006")
    hits = {h["path"]: h for h in notebook.search("zebra", limit=25)}
    assert hits["02-projects/central-hub/README.md"]["source_kind"] == "authoritative-note"
    assert len(hits) == 6
    assert notebook.read("02-projects/central-hub/README.md")["title"] == "Central Hub"
    assert [h["path"] for h in notebook.search("zebra", folder="02-projects")] == ["02-projects/central-hub/README.md"]


@pytest.mark.parametrize("rel", ["99-meta/frozen.md", "01-notes/01t-tasks/frozen.md", "secret.md", "02-projectsx/a.md"])
def test_read_outside_names_the_allowed_subtrees_only(nb, rel):
    with pytest.raises(ValueError) as exc:
        notebook.read(rel)
    assert str(exc.value) == f"path is outside the allowed subtrees: {sorted(notebook.ALLOWED_SUBTREES)}"


@pytest.mark.parametrize("rel", ["02-projects/missing.md", "03-areas/nope/x.md", "03-areas"])
def test_read_missing_note_is_not_found_and_names_no_host_path(nb, rel):
    (nb / "02-projects").mkdir(exist_ok=True)
    with pytest.raises(ValueError, match="^note not found$") as exc:
        notebook.read(rel)
    assert str(nb) not in str(exc.value) and "/" not in str(exc.value)


def test_search_missing_or_escaping_folder_names_no_host_path(nb):
    with pytest.raises(ValueError, match="^folder not found$"):
        notebook.search("zebra", folder="02-projects/nope")
    (nb / "03-areas/out").symlink_to(nb / "99-meta", target_is_directory=True)
    with pytest.raises(ValueError, match="^path is outside the allowed subtrees") as exc:
        notebook.search("zebra", folder="03-areas/out")
    assert str(nb) not in str(exc.value)


def test_symlink_loop_names_no_host_path(nb):
    (nb / "03-areas/loop-a.md").symlink_to(nb / "03-areas/loop-b.md")
    (nb / "03-areas/loop-b.md").symlink_to(nb / "03-areas/loop-a.md")
    (nb / "03-areas/loopdir").symlink_to(nb / "03-areas/loopdir", target_is_directory=True)
    for rel in ("03-areas/loop-a.md", "03-areas/loopdir/x.md"):
        with pytest.raises(ValueError) as exc:
            notebook.read(rel)
        assert str(nb) not in str(exc.value) and str(exc.value).startswith(("path is outside", "note not found"))
    with pytest.raises(ValueError) as exc:
        notebook.search("zebra", folder="03-areas/loopdir")
    assert str(nb) not in str(exc.value)
    assert "03-areas/a1.md" in {h["path"] for h in notebook.search("zebra", limit=25)}


def test_resolve_failure_of_the_root_is_refused_not_leaked(nb, monkeypatch):
    def loop(self, strict=False):
        raise RuntimeError(f"Symlink loop from {self}")
    monkeypatch.setattr(Path, "resolve", loop)
    for call in (lambda: notebook.read("03-areas/a1.md"), lambda: notebook.search("zebra")):
        with pytest.raises(ValueError, match="^the notebook cannot be opened$"):
            call()


def test_resolve_failure_inside_is_refused_not_leaked(nb, monkeypatch):
    real_resolve = Path.resolve

    def loop_inside(self, strict=False):
        if self.name in ("a1.md", "03-areas"):
            raise OSError(40, "Too many levels of symbolic links", str(self))
        return real_resolve(self, strict)
    monkeypatch.setattr(Path, "resolve", loop_inside)
    with pytest.raises(ValueError) as exc:
        notebook.read("03-areas/a1.md")
    assert str(exc.value).startswith("path is outside") and str(nb) not in str(exc.value)
    with pytest.raises(ValueError, match="^path is outside"):
        notebook.search("zebra", folder="03-areas")
    assert "03-areas/a1.md" not in {h["path"] for h in notebook.search("zebra", limit=25)}


def test_read_unreadable_note_names_no_host_path(nb, monkeypatch):
    def refuse(self, *a, **k):
        raise PermissionError(13, "Permission denied", str(self))
    monkeypatch.setattr(Path, "read_text", refuse)
    with pytest.raises(ValueError, match="^note could not be read$"):
        notebook.read("03-areas/a1.md")


# ---------- notebook_search ranking ----------

def _fm_note(path: Path, front: str, body: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"---\n{front}\n---\n\n{body}\n", encoding="utf-8")


def test_project_note_outranks_a_long_skill_list(nb):
    skills = "\n".join(f"- skill {i}: central hub helper for hub central tasks" for i in range(20))
    _fm_note(nb / "03-areas/skills/all-skills.md", "title: Skill list\nupdated: 2026-12-02", skills + "\n" * 1000)
    _fm_note(nb / "02-projects/central-hub/README.md",
             "title: Central Hub\nproject: central-hub\nstatus: active\nupdated: 2026-11-20",
             "The platform's home. It links its specs.")
    hits = notebook.search("central hub", limit=25)
    assert [h["path"] for h in hits] == ["02-projects/central-hub/README.md", "03-areas/skills/all-skills.md"]
    # The old flat count would have ranked the list first: 40 body hits against one title.
    assert hits[0]["title"] == "Central Hub"


def test_body_counts_are_capped_and_fields_outweigh_them():
    rel = notebook.PurePosixPath("03-areas/x.md")
    assert notebook.score(["hub"], rel, {}, "hub " * 1000) == notebook.BODY_TERM_CAP
    assert notebook.score(["hub"], rel, {"tags": "[hub, c1]"}, "") == notebook.FIELD_WEIGHTS["tags"]
    assert notebook.score(["hub"], rel, {"description": "the hub's app"}, "") == notebook.FIELD_WEIGHTS["description"]
    assert notebook.score(["hub"], rel, {"title": "GitHub notes"}, "") == 0  # words, not substrings
    stem = notebook.PurePosixPath("02-projects/central-hub.md")
    assert notebook.score(["central", "hub"], stem, {}, "") == (
        notebook.PHRASE_WEIGHT + 2 * (notebook.FIELD_WEIGHTS["stem"]))


def test_ties_go_to_the_newer_updated_then_to_a_status(nb):
    for name, front in (("a-old", "updated: 2026-01-01\nstatus: active"), ("b-new", "updated: 2026-11-01"),
                        ("c-bad-date", "updated: 2026-13-45\nstatus: active"), ("d-none", "status: active"),
                        ("e-none", "")):
        _fm_note(nb / f"03-areas/ties/{name}.md", front, "kumquat")
    assert [h["path"].rsplit("/", 1)[1] for h in notebook.search("kumquat")] == [
        "b-new.md", "a-old.md", "c-bad-date.md", "d-none.md", "e-none.md"]


def test_search_is_deterministic(nb):
    assert notebook.search("zebra", limit=25) == notebook.search("zebra", limit=25)


def test_canonical_subtrees_outrank_newer_research_and_repos_without_hiding_research(nb):
    _fm_note(nb / "01-notes/01r-research/r-new.md", "title: Quasar Notes\nupdated: 2026-12-09\nstatus: active", "quasar details")
    _fm_note(nb / "04-resources/04r-repos/repo-new.md", "title: Quasar Notes\nupdated: 2026-12-09\nstatus: active", "quasar details")
    _fm_note(nb / "01-notes/01h-handbook/h-old.md", "title: Quasar Notes\nupdated: 2026-11-01\nstatus: active", "quasar details")
    _fm_note(nb / "02-projects/p-old.md", "title: Quasar Notes\nupdated: 2026-11-01\nstatus: active", "quasar details")
    _fm_note(nb / "03-areas/a-old.md", "title: Quasar Notes\nupdated: 2026-11-01\nstatus: active", "quasar details")
    _fm_note(nb / "01-notes/01a-atomic/at-old.md", "title: Quasar Notes\nupdated: 2026-11-01\nstatus: active", "quasar details")
    paths = [h["path"] for h in notebook.search("quasar", limit=25)]
    canonical = {
        "01-notes/01h-handbook/h-old.md", "02-projects/p-old.md",
        "03-areas/a-old.md", "01-notes/01a-atomic/at-old.md",
    }
    assert set(paths[:4]) == canonical
    assert paths[4] == "01-notes/01r-research/r-new.md"
    assert paths[5] == "04-resources/04r-repos/repo-new.md"

    # Research is never hidden: a direct title match in research outranks a single body mention in a canonical area.
    _fm_note(nb / "01-notes/01r-research/titanium.md", "title: Titanium\nupdated: 2026-11-01\nstatus: active", "titanium study")
    _fm_note(nb / "03-areas/misc.md", "title: Misc\nupdated: 2026-12-09\nstatus: active", "mentions titanium once")
    assert [h["path"] for h in notebook.search("titanium", limit=10)] == [
        "01-notes/01r-research/titanium.md", "03-areas/misc.md",
    ]


def test_hyphenated_ids_and_word_boundary_body_matching(nb):
    _fm_note(nb / "01-notes/01h-handbook/d0046.md", "title: Decision D-0046\nupdated: 2026-12-01",
             "Applies STD-0006 and D-0046 on host.")
    _fm_note(nb / "03-areas/distractor.md", "title: Appendix D 0046\nupdated: 2026-12-09",
             "Section D lists 0046 items and github repos.")
    _fm_note(nb / "03-areas/hub-note.md", "title: Central Hub\nupdated: 2026-12-01",
             "The hub runs central-hub services, not github.")
    assert [h["path"] for h in notebook.search("D-0046")] == ["01-notes/01h-handbook/d0046.md"]
    assert [h["path"] for h in notebook.search("STD-0006")] == ["01-notes/01h-handbook/d0046.md"]
    assert notebook.score(["d-0046"], notebook.PurePosixPath("03-areas/distractor.md"),
                          {"title": "Appendix D 0046"}, "Section D lists 0046 items") == 0
    assert notebook.score(["hub"], notebook.PurePosixPath("03-areas/distractor.md"),
                          {}, "github hosts git repos") == 0
    assert [h["path"] for h in notebook.search("hub")] == ["03-areas/hub-note.md"]


# ---------- notebook_read ----------

def test_read_returns_meta_and_numbered_lines(nb):
    r = notebook.read("01-notes/01r-research/r1.md", 1, 3)
    assert r["id"] == "1001" and r["title"] == "Research One"
    assert r["source_kind"] == "authoritative-note"
    assert r["lines"].splitlines()[0] == "1: ---"
    assert r["end_line"] == 3


def test_read_caps_lines(nb):
    p = nb / "03-areas/long.md"
    p.write_text("\n".join(f"line{i}" for i in range(1000)), encoding="utf-8")
    r = notebook.read("03-areas/long.md", 1, 1000)
    assert len(r["lines"].splitlines()) == 250


@pytest.mark.parametrize("rel", [
    "../secret.md",
    "03-areas/../secret.md",
    "03-areas/../../etc/passwd",
    "/etc/passwd",
    "~/x.md",
    "secret.md",
    "99-meta/frozen.md",
    "05-archive/frozen.md",
    "01-notes/01t-tasks/frozen.md",
    "01-notes/01w-worklogs/frozen.md",
    "01-notes/01i-incidents/frozen.md",
    "00-inbox/00d-dashboards/frozen.md",
    "",
])
def test_read_rejects_traversal_and_frozen(nb, rel):
    with pytest.raises(ValueError):
        notebook.read(rel)


def test_read_rejects_absolute_path_into_allowed_tree(nb):
    with pytest.raises(ValueError):
        notebook.read(str(nb / "03-areas/a1.md"))


def test_read_rejects_escaping_symlink(nb):
    (nb / "03-areas/link.md").symlink_to(nb / "99-meta/frozen.md")
    with pytest.raises(ValueError):
        notebook.read("03-areas/link.md")
    (nb / "03-areas/out.md").symlink_to(nb / "secret.md")
    with pytest.raises(ValueError):
        notebook.read("03-areas/out.md")


# ---------- c1_read ----------

@pytest.fixture
def fake_run(monkeypatch):
    calls = []

    class P:
        returncode = 0
        stdout = '[]'
        stderr = ""

    def run(argv, **kw):
        calls.append((argv, kw))
        return P()

    monkeypatch.setattr(remote.subprocess, "run", run)
    # Made-up jumpbox settings (TEST-NET-1); nothing private is a default in the code.
    monkeypatch.setenv("HUB_MCP_JUMPBOX_HOST", "192.0.2.31")
    monkeypatch.setenv("HUB_MCP_SSH_KEY", "/k/key")
    monkeypatch.setenv("HUB_MCP_KNOWN_HOSTS", "/k/kh")
    return calls


@pytest.mark.parametrize("verb", ["delete", "apply", "exec", "logs", "patch", "edit", "secrets", "secret", "GET", "create"])
def test_c1_rejects_non_read_verbs(fake_run, verb):
    with pytest.raises(ValueError):
        remote.c1_read(verb, "pods")
    assert fake_run == []


@pytest.mark.parametrize("res", ["secret", "secrets", "Secrets", "secrets/foo", "secret.v1", "secrets.v1.core"])
def test_c1_rejects_secrets(fake_run, res):
    with pytest.raises(ValueError):
        remote.c1_read("get", res)
    assert fake_run == []


@pytest.mark.parametrize("field", ["resource", "namespace", "name"])
@pytest.mark.parametrize("bad", ["pods;rm -rf /", "pods|cat", "$(id)", "`id`", "a b", "a&b", "a>b", "-oyaml", "", "x" * 129])
def test_c1_rejects_shell_metacharacters(fake_run, field, bad):
    args = {"verb": "get", "resource": "pods", "namespace": "default", "name": "web"}
    args[field] = bad
    with pytest.raises(ValueError):
        remote.c1_read(**args)
    assert fake_run == []


def test_c1_argv_shape(fake_run, monkeypatch):
    out = remote.c1_read("get", "pods", "default")
    argv, kw = fake_run[0]
    assert kw["shell"] is False
    assert argv == [
        "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-i", "/k/key",
        "-o", "UserKnownHostsFile=/k/kh", "-o", "StrictHostKeyChecking=yes",
        "admin@192.0.2.31", "sudo", "-n", "-u", "keys",
        "/usr/local/libexec/agent-box/c1-read.sh", "get", "pods", "-n", "default",
    ]
    assert out["exit_code"] == 0


@pytest.mark.parametrize("var", ["HUB_MCP_JUMPBOX_HOST", "HUB_MCP_SSH_KEY", "HUB_MCP_KNOWN_HOSTS"])
def test_c1_jumpbox_needs_its_env(fake_run, monkeypatch, var):
    monkeypatch.delenv(var)
    with pytest.raises(ValueError, match=var):
        remote.c1_read("get", "pods", "default")
    assert fake_run == []


def test_notebook_needs_its_env(monkeypatch):
    monkeypatch.delenv("HUB_MCP_NOTEBOOK_DIR", raising=False)
    with pytest.raises(ValueError, match="HUB_MCP_NOTEBOOK_DIR"):
        notebook.search("zebra")


def test_c1_namespace_all_and_omitted(fake_run):
    assert remote.build_c1_argv("get", "pods")[-1] == "-A"
    assert remote.build_c1_argv("get", "pods", "all")[-1] == "-A"
    assert remote.build_c1_argv("top", "nodes")[-1] == "nodes"
    assert remote.build_c1_argv("describe", "pod", "kube-system", "coredns")[-4:] == ["pod", "coredns", "-n", "kube-system"]


# ---------- github_read ----------

@pytest.mark.parametrize("repo", ["jonhill90/private-notes", "other/central-hub", "central-hub", "jonhill90/central-hub;id", ""])
def test_github_rejects_non_allowlisted_repo(fake_run, repo):
    with pytest.raises(ValueError):
        remote.github_read(repo)
    assert fake_run == []


def test_github_rejects_bad_kind_and_state(fake_run):
    with pytest.raises(ValueError):
        remote.github_read("jonhill90/central-hub", kind="releases")
    with pytest.raises(ValueError):
        remote.github_read("jonhill90/central-hub", kind="issues", state="merged")
    assert fake_run == []


def test_github_argv_and_limit_cap(fake_run, monkeypatch):
    # The gh backend on purpose: "auto" picks http on a host with no gh, and fake_run would see no call.
    monkeypatch.setenv("HUB_MCP_GITHUB_MODE", "gh")
    remote.github_read("jonhill90/central-hub", "prs", "open", 500)
    argv, kw = fake_run[0]
    assert kw["shell"] is False
    assert argv[:3] == ["gh", "pr", "list"] and argv[argv.index("--limit") + 1] == "20"
    assert remote.build_github_argv("jonhill90/central-hub-app", "commits", limit=99)[-1] == "per_page=20"
    assert remote.build_github_argv("jonhill90/central-hub-app", "issues")[:3] == ["gh", "issue", "list"]


def test_github_repos_default_and_env(monkeypatch):
    monkeypatch.delenv("HUB_MCP_GITHUB_REPOS", raising=False)
    assert remote.github_repos() == {"jonhill90/central-hub", "jonhill90/central-hub-app"}
    monkeypatch.setenv("HUB_MCP_GITHUB_REPOS", " example-org/notes , example-org/app ,")
    assert remote.github_repos() == {"example-org/notes", "example-org/app"}
    monkeypatch.setenv("HUB_MCP_GITHUB_REPOS", "   ")
    assert remote.github_repos() == {"jonhill90/central-hub", "jonhill90/central-hub-app"}


@pytest.mark.parametrize("bad", ["notarepo", "a/b/c", "a/..", "a/b;id", "-x/y/z", "a /b"])
def test_github_repos_env_rejects_bad_entries(monkeypatch, bad):
    monkeypatch.setenv("HUB_MCP_GITHUB_REPOS", bad)
    with pytest.raises(ValueError):
        remote.github_read("jonhill90/central-hub")


# ---------- real MCP stdio protocol smoke test ----------

def _attr(obj, *names):
    # mcp 2.x uses snake_case result fields; 1.x uses camelCase.
    for n in names:
        if hasattr(obj, n):
            return getattr(obj, n)
    raise AttributeError(names)


def _is_error(res):
    return _attr(res, "is_error", "isError")


def test_mcp_stdio_initialize_list_call(nb):
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    env = dict(os.environ, HUB_MCP_NOTEBOOK_DIR=str(nb))
    params = StdioServerParameters(command=sys.executable, args=["-m", "hub_mcp"], env=env)

    async def run():
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as session:
                init = await session.initialize()
                assert _attr(init, "server_info", "serverInfo").name == "hub-mcp"
                tools = {t.name for t in (await session.list_tools()).tools}
                assert tools == {"hub_orient", "notebook_search", "notebook_read", "c1_read", "github_read", "graph_query", "graph_stats",
                         "loop_runs", "loop_run_detail", "loop_graphs", "loop_start", "loop_steer", "loop_approve", "loop_resume",
                             "work_list", "work_get", "work_create", "work_claim", "work_update", "work_handoff",
                             "work_release", "work_comment",
                             "ontology_read", "facts_neighbors", "facts_path", "facts_blast_radius", "facts_contradictions",
                             "rag_search", "facts_assert", "chat_list_threads", "chat_read_thread", "chat_send",
                             "approval_list", "approval_decide", "gateway_policy_status",  # spec 0078
                             "gateway_list_tools", "gateway_invoke",  # spec 0080
                             "hub_capability_list", "hub_capability_query"}  # ASK-25

                res = await session.call_tool("notebook_search", {"query": "zebra", "limit": 25})
                assert not _is_error(res)
                text = "".join(c.text for c in res.content if c.type == "text")
                assert "04-resources/04r-repos/repo1.md" in text
                assert "link-note-only" in text
                assert "frozen" not in text

                res = await session.call_tool("notebook_read", {"rel_path": "03-areas/a1.md"})
                assert not _is_error(res)
                data = json.loads(res.content[0].text)
                assert data["id"] == "1003"

                res = await session.call_tool("notebook_read", {"rel_path": "../secret.md"})
                assert _is_error(res)

                res = await session.call_tool("c1_read", {"verb": "delete", "resource": "pods"})
                assert _is_error(res)

    asyncio.run(asyncio.wait_for(run(), timeout=60))
