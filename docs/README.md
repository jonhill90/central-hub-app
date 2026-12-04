# Docs

The docs are sorted by kind of document, as in the platform repository's D-0012. A folder is made when its first file arrives.

| Folder | Holds | Edited? |
|---|---|---|
| [`PRD.md`](PRD.md) | What the app is for, and its swappable parts | Kept current |
| [`architecture.md`](architecture.md) | How the services and their data fit today, and how the platform runs them | Kept current |
| [`glossary.md`](glossary.md) | Words used here | Kept current |
| [`decisions/`](decisions/README.md) | Why something is the way it is, one numbered record each, indexed in its README | Records; superseded, not deleted |
| [`runbooks/`](runbooks/README.md) | How to do one job, step by step: build and test each service, [connect a front end to hub-mcp](runbooks/connect-harnesses-to-hub-mcp.md) | Kept current |
| [`specs/`](specs) | A change to build, its rules and the tests that prove them; the newest, [0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md), gives `/facts` a knowledge graph with each predicate as a tag and a picked node's neighbours lit, evidence-grade cells with each fact's proof trail, and a grade, freshness and supersession strip, honouring `/profile`'s default view; gives each agent's page a character spec, a stat sheet with no level or score, an activity timeline and the raw sheet; and adds `/harness`, a searchable list of the loop graphs, the API's operations and seams, and the agents, areas and rooms; [0029](specs/0029-command-center-runs-cockpit-and-profile.md) turns the web app's home page into a Command Center of live numbers and waiting asks, gives `/runs` four views (a drawn graph from `GET /api/v1/runs/graphs/{name}`, a terminal tree, a night-shift grid, a verdict sorter) and each run a graph and timeline, makes the top bar's avatar an account menu and its bell a live list, and adds `/profile`; [0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md) adds a sixth loop graph (the supervised lane), `GET /graphs/<name>` for a graph's nodes and edges, and loop-engine's dispatch guards: a fail-closed pressure gate, a `changed_files` collision check, `UNKNOWN` with an evidence-only reclaim, nullable costs and a stall detector; [0027](specs/0027-cross-service-loop-mcp-facts-e2e-proof.md) runs hub-mcp, `loop-engine serve` and the fact graph together on PostgreSQL 16 with no mocks, in a CI job of its own, after [0026](specs/0026-loop-graph-catalog-and-discovery.md) added two loop graphs (five in all) and listed them through loop-engine's `GET /graphs`, hub-mcp's read-only `loop_graphs` and a graph picker on the web app's `/runs`, and [0025](specs/0025-web-loop-control-actions.md) gave those pages the opt-in, admin-only start, steer, answer and resume that [0024](specs/0024-hub-mcp-loop-control-tools.md) gave hub-mcp | Records once built |
| [`standards/`](standards/README.md) | Rules every change follows, numbered `STD-NNNN` and listed in [their register](standards/README.md): [STD-0001 parts](standards/0001-components.md), [STD-0002 theme](standards/0002-slate-theme.md) | Kept current |
| [`reference/`](reference) | Facts you look up: [the web app](reference/web-app.md); [the drawings](reference/images/README.md) and the script that draws them; hub-mcp's are in [its README](../services/mcp/README.md), loop-engine's graph format in [its README](../services/loop-engine/README.md) | Kept current |

Specs 0001 to 0015 and decisions D-0001 to D-0008 were written when the web app sat at the repository root. Since [D-0009](decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md), the paths they name (`src/`, `tests/`, `catalog/`, `contract/`, `openapi/`, `Dockerfile`, `package.json`) are under `services/web/`.

Screenshots are not kept in the repository; a spec says how a look was checked in its text.

## The doc-standards check

Every document above follows [`doc-standards`](https://github.com/jonhill90/skills/tree/f2c6b8ab9b8f33117630e45eb69e006648c9cf27/skills/doc-standards) from `jonhill90/skills`: a document's kind comes from its path, and it opens with front matter holding `id`, `kind`, `title`, `status`, `created` and `updated` (dates `YYYY-MM-DD`, `created` never changes), then the kind's required `##` sections. IDs here are `PRD`, `ARCH`, `GLOSSARY`, `D-NNNN` for decisions, `SPEC-NNNN` for specs, `RB-<name>` for runbooks, `REF-<name>` for reference pages and `STD-NNNN` for standards (files `standards/NNNN-<slug>.md`). Required sections: specs `Context`, `Approach` and `Acceptance criteria` (a list, each item naming its test); decisions `Context and Problem Statement`, `Considered Options` and `Decision Outcome` (of the MADR sections [their README](decisions/README.md) lists); runbooks `Prerequisites`, `Steps`, `If it fails` and `Cleanup`; standards `Rule`, `Rationale` and `How it is checked`; the PRD `Problem`, `Goals`, `Non-goals` and `Success criteria`; the architecture page `Overview`, `Components` and `Data flow`; the glossary `Terms`. A kind's own fields (a decision's `decision-makers`, a runbook's `mode` and `last-tested`) stay beside them.

[`scripts/check_docs.py`](../scripts/check_docs.py), a copy of that skill's checker with one local rule (a standard is numbered, `STD-NNNN`), checks all of it, and that relative links under `docs/` resolve; CI's `docs` job runs it. From the repository root:

```sh
python3 scripts/check_docs.py              # expect: "N documents checked, 0 violations", exit 0
python3 scripts/check_docs.py --write-index   # after adding a decision or changing its status: regenerates decisions/README.md's index
python3 -m unittest discover -s scripts -p 'test_*.py'   # the checker's own tests
python3 -I docs/reference/images/build.py --check   # the drawings match build.py (reference/images/README.md)
```
