# Agent rules for this repository

*(`CLAUDE.md` is a symlink to this file.)*

This repository holds the Central Hub's own services: the web app in `services/web/`, the MCP server `hub-mcp` in `services/mcp/` (D-0009; 39 tools: 25 read-only, including the ASK-25 grounded capability registry tools `hub_capability_list` and `hub_capability_query`, and 14 admin-gated write tools, 13 that call loop-engine's API only when loop control is on and `gateway_invoke`, which calls an external MCP server's tool only when the gateway policy allows it and its pinned schema still matches; spec 0078 added /chat's threads, the approval queue and the MCP gateway's default-deny policy, spec 0080 the gateway's forwarding and /studio's server-side dashboards), `loop-engine`, the agents' declarative loop graphs, their validator and their runner, in `services/loop-engine/` (specs 0016, 0019), and the agent-box image and its watch sidecar in `services/agent-box/` (spec 0058). How they fit: `docs/architecture.md`. It follows the rules of the Central Hub platform repository (`jonhill90/central-hub`): its pillars, and above all that every part can be swapped.

## Docs or notebook?

Before saving, ask: is it about this app, saying why it is so, what it is, or how to run or change it?

- **Yes:** documentation. It goes here by pull request, in the kind folder under `docs/` (`decisions`, `specs`, `standards`, `reference`, `runbooks`; see `docs/README.md`), or in a service's `README.md`. Screenshots are not committed.
- **No, or still working material** (research, measurements, notes): it goes in the agent notebook, `jonhill90/agent-notebook`, which is private. Nothing here links into it.

## Rules

1. Branch and pull request; never push to `main`. Branch `<type>/<short-description>`; PR title `<type>: <summary>`; types `feat fix docs chore refactor ci test revert`. PR body has `Author-Lane: <lane name>`.
2. Merge only green, independently verified pull requests by direct squash-merge (`gh pr merge --squash --delete-branch`), never by enabling GitHub `--auto` auto-merge or `--admin`.
3. This repository is public: no secrets, hostnames, private network names or personal details.
4. Build every piece so it can be replaced. Under central-hub's owner decision of 2026-12-07 (rejecting D-0008), each repository keeps its own `docs/decisions/` register validated by `scripts/check_docs.py`; platform-wide decisions live in `jonhill90/central-hub` `docs/decisions/`, app-specific decisions live here in `docs/decisions/`, and every decision record names its exit path.
5. Only `services/web/src/lib/catalog.ts` reads the catalog; components never touch files or databases (spec 0001 line 4, proved by `services/web/tests/seam.test.ts`).
6. Free and open-source parts only, each listed in `docs/standards/0001-components.md`, versions pinned and at least 14 days old. Each Python service's are pinned in its `uv.lock` (hub-mcp, loop-engine); `requirements.txt` is the lock's export.
7. A spec's acceptance line names the test that proves it.
8. A change that alters how to run or change something updates its doc in the same pull request.
9. Each service builds and tests from its own folder and has its own CI job; no service reads another's files. A new service gets `services/<name>/`, a job and a build-and-test runbook in `docs/runbooks/`.
