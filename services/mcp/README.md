# hub-mcp

A read-only MCP server for agents: it searches and reads the agent notebook, reads c1, reads pull requests, issues and commits on GitHub, and reads the agents' bi-temporal fact graph. It changes nothing. MIT licence (`pyproject.toml`).

It speaks stdio by default, for a local agent, or streamable HTTP with `--transport streamable-http`. Over HTTP it refuses to start without a Keycloak issuer and audience, and every request but `/healthz` and the OAuth metadata needs a bearer token from that issuer with the audience and one allowed group. The one exception is `--allow-insecure-local`, which works only on a loopback address.

With sign-in on, it serves RFC 9728 protected resource metadata at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` (the issuer, never the JWKS URL or CA path), and each `401` or `403` names it in `WWW-Authenticate` as `resource_metadata`, so an MCP client can find the issuer and sign in with PKCE by itself. Its public origin is `HUB_MCP_PUBLIC_URL`, or else `X-Forwarded-Proto` and `Host` when they are a plain https host (http only on loopback). Contract: [spec 0018](../../docs/specs/0018-mcp-oauth-discovery-and-smoke-client.md).

## Smoke check

`uv run python -m hub_mcp.smoke --url https://mcp.<zone>` checks a running server, read-only and with the standard library only: `/healthz`, the OAuth metadata, that `/mcp` refuses a request without a token, and, with `--token-env NAME` (a variable holding a token; a token is never taken on the command line) or `--allow-unauth` on loopback, `initialize`, `tools/list`, `hub_orient` (version and 6,000-byte budget) and `graph_stats`. It prints a `PASS`/`FAIL`/`SKIP` receipt (`--json` for JSON) and exits 0, 1 on a failed check, or 2 on a usage error. Connecting front ends with it: [the runbook](../../docs/runbooks/connect-harnesses-to-hub-mcp.md).

## Tools

| Tool | Reads |
|---|---|
| `hub_orient` | Nothing of its own: a session's first call, with no arguments. One answer of at most 6,000 bytes (also as the indented JSON the SDK sends): the notebook checkout's `HEAD` (read from git's files, no process), the authoritative, frozen and searchable notebook folders, the graph's counts, entities per kind and 8 newest active facts spread over subjects (each subject's newest first), c1's Argo CD applications in in-cluster mode only (counts of all, synced and healthy; each one not `Synced` and `Healthy` and the hub's own in full, with sync, health and revision; every name; jumpbox mode is skipped, so no process is started), the working contract and when to use each tool. A part that is off or failing says `available: false` with a fixed reason code (never an error's text); the call itself never fails for it. Over the budget it drops application names, then facts, then kinds, then applications needing attention, and sets `trimmed`; c1's counts always stay. Contract: [spec 0017](../../docs/specs/0017-hub-mcp-orient-tool.md). |
| `notebook_search`, `notebook_read` | The notebook's clean folders only (research, handbook, projects, areas, atomic notes, repository link notes): `hub_orient`'s authoritative roots, kept equal by a test. Never tasks, worklogs, incidents, meta or archive. `notebook_search` ranks the query as a phrase in a note's title or file name first, then each word in its title, front matter `project`, file name, `tags`, `description` and folder, well above body text, where each word counts at most 3 times; ties go to the newer `updated`, then to a note with a `status`. A path outside these folders is refused with the list of folders, a missing one with `note not found`; no error names a host path. |
| `c1_read` | c1, through one of three modes in `HUB_MCP_C1_MODE`. `incluster`: the pod's ServiceAccount, `get` only, on the kinds in `c1.py` `INCLUSTER_RESOURCES`, as summaries. `jumpbox`: the agent box's read-only wrapper over SSH. `disabled`: nothing. Never Secrets. |
| `github_read` | The repositories in `HUB_MCP_GITHUB_REPOS`, through the `gh` CLI or GitHub's REST API. Redirects are not followed. |
| `graph_query`, `graph_stats` | The fact graph: a SQLite file in `HUB_MCP_GRAPH_DB`, opened read-only (`mode=ro`, `PRAGMA query_only = ON`) on each call, or a PostgreSQL 16 database in `HUB_MCP_GRAPH_DSN` (see below); both set is an error. `graph_query` filters by subject, predicate, world time `valid_at`, system time `recorded_at` (now when neither time is given) and `min_trust`, `limit` 1 to 200, and returns each fact with its evidence row; a fact whose evidence row is missing is never returned. `graph_stats` counts entities, evidence, facts and facts per trust grade. Both answer `available: false` when no graph is set. Contract: [the spec](https://github.com/jonhill90/central-hub/blob/main/docs/specs/2026-12-hub-mcp-bitemporal-graph-read.md) in `jonhill90/central-hub`; PostgreSQL: Track A of [the PostgreSQL spec](https://github.com/jonhill90/central-hub/blob/main/docs/specs/2026-12-c1-facts-graph-postgres-and-delivery.md). |

## Settings

Nothing private has a default here ([AGENTS.md](../../AGENTS.md) rule 3). Each value comes from the environment.

| Variable | What it is | Default |
|---|---|---|
| `HUB_MCP_NOTEBOOK_DIR` | The notebook checkout | none: the notebook tools refuse |
| `HUB_MCP_GRAPH_DB` | The fact graph's SQLite file | none: with no `HUB_MCP_GRAPH_DSN` either, the graph tools answer `available: false` |
| `HUB_MCP_GRAPH_DSN` | The fact graph's PostgreSQL database, a libpq connection string with no password, `options` or `connect_timeout` in it | none |
| `PGPASSFILE` | The libpq password file holding the reader role's password, for `HUB_MCP_GRAPH_DSN` | libpq's own default |
| `HUB_MCP_C1_MODE` | `incluster`, `jumpbox` or `disabled` | `jumpbox` |
| `HUB_MCP_JUMPBOX_HOST`, `HUB_MCP_SSH_KEY`, `HUB_MCP_KNOWN_HOSTS` | The jumpbox, its key and its known hosts file, for mode `jumpbox` | none: `c1_read` refuses |
| `HUB_MCP_GITHUB_REPOS` | Repositories `github_read` may read, comma-separated `owner/name` | `jonhill90/central-hub,jonhill90/central-hub-app` |
| `HUB_MCP_GITHUB_MODE` | `gh`, `http` or `auto` | `auto`: `gh` when it is on the path |
| `HUB_MCP_OIDC_ISSUER`, `HUB_MCP_OIDC_AUDIENCE` | The token issuer (https) and the audience | none: HTTP refuses to start |
| `HUB_MCP_OIDC_JWKS_URL` | Where the signing keys are: https, or plain http to a cluster Service (`*.svc`) | the issuer's certs endpoint |
| `HUB_MCP_ALLOWED_GROUPS` | Groups that may call it | `lab-admins,lab-viewers` |
| `HUB_MCP_PUBLIC_URL` | The public origin named in the OAuth metadata, `https://host[:port]` with no path; anything else stops the server | none: from `X-Forwarded-Proto` and `Host` |

## The PostgreSQL graph

`graph_pg.py`, the only module that imports psycopg, opens a new connection per call with `default_transaction_read_only=on` and `statement_timeout=5000` in its options and a 5-second `connect_timeout`, runs a one-statement schema check and the tool's one fixed statement in a `BEGIN READ ONLY` transaction, rolls it back and closes. Text compares and sorts with `COLLATE "C"`, so the answers are byte for byte the SQLite reader's. Errors are fixed messages that never carry the DSN, host, port, user, password file or the driver's text. The database role should be like the spec's `facts_reader`: `CONNECT`, `USAGE` on the schema and `SELECT` on the three tables only, with both settings on the role too. The DSN picks `sslmode`; use `verify-full` with `sslrootcert` outside a test.

`tests/test_graph_pg.py` runs its server tests only when `TEST_PG_DSN` names a superuser on a throwaway PostgreSQL 16 server (they create and drop a database, the roles `facts_reader` and `facts_probe`, and turn TLS on), and skips them otherwise. CI's job `hub-mcp` (workflow `ci`) runs them against a `postgres:16.10-bookworm` service container with `HUB_MCP_REQUIRE_PG=1`, which fails rather than skips them.

## On c1

The chart is `hosts/kubernetes/home/c1/apps/hub-mcp` in `jonhill90/central-hub`. It builds no image: an init container fetches the server's folder at the commit in `source.commit`, a second installs `requirements.txt` with `pip --require-hashes` on the stock Python image, and the server runs from there. It is off twice: the root value `hubMcpEnabled` makes the Application and the route `mcp.<zone>`, and the chart's `auth.confirmed` renders the workloads. Set `auth.confirmed` only after the realm has a client whose tokens carry audience `hub-mcp`. The chart fetches `services/mcp` of this repository; `jonhill90/central-hub` keeps no copy of the server since [central-hub#1071](https://github.com/jonhill90/central-hub/pull/1071) ([D-0009](../../docs/decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md)).

## Change it

- Code: edit `src/`, add a test in `tests/`, run `uv run pytest` (every local check, with the PostgreSQL 16 tests: [the runbook](../../docs/runbooks/run-and-test-mcp.md)). CI runs the same tests in job `hub-mcp` of workflow `ci`, with `HUB_MCP_REQUIRE_PG=1` against PostgreSQL 16.
- A dependency: edit `pyproject.toml`, move `exclude-newer` in its `[tool.uv]` table forward to a time at least 14 days ago ([AGENTS.md](../../AGENTS.md) rule 6), run `uv lock`, then `uv export --frozen --no-dev --no-emit-project --no-header --format requirements-txt -o requirements.txt`, and add any new package to the `hub-mcp` Python packages row of [the component register](../../docs/standards/components.md). CI fails when `uv.lock` no longer matches `pyproject.toml` or `requirements.txt` differs from the lock's export. The pytest CI installs is exported from the lock's `dev` group at run time.
- A new kind for `c1_read`: add it to `INCLUSTER_RESOURCES` in `c1.py` here, and, in a pull request to `jonhill90/central-hub`, to the chart's ClusterRole and to the allowlist in `.github/hosts-check/run.sh`. That check no longer imports `c1.py`: it compares the rendered ClusterRole with its own allowlist (get and list only, never Secrets, ConfigMaps or ServiceAccounts), so a kind added only here is refused on c1 and is not caught by either repository's CI.
- A new version on c1: set `source.commit` in the chart's values to a commit of main.
