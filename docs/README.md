# Docs

The docs are sorted by kind of document, as in the platform repository's D-0012. A folder is made when its first file arrives.

| Folder | Holds | Edited? |
|---|---|---|
| [`PRD.md`](PRD.md) | What the app is for, and its swappable parts | Kept current |
| [`architecture.md`](architecture.md) | How the services and their data fit today, and how the platform runs them | Kept current |
| [`glossary.md`](glossary.md) | Words used here | Kept current |
| [`decisions/`](decisions/README.md) | Why something is the way it is, one numbered record each, indexed in its README | Records; superseded, not deleted |
| [`runbooks/`](runbooks/README.md) | How to do one job, step by step: build and test each service, [connect a front end to hub-mcp](runbooks/connect-harnesses-to-hub-mcp.md) | Kept current |
| [`specs/`](specs) | A change to build, its rules and the tests that prove them; the newest, [0021](specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md), is loop-engine's schema migration, receipt-to-facts emitter and control API, and hub-mcp's read-only loop tools | Records once built |
| [`standards/`](standards) | Rules every change follows: [parts](standards/components.md), [theme](standards/slate-theme.md) | Kept current |
| [`reference/`](reference) | Facts you look up: [the web app](reference/web-app.md); hub-mcp's are in [its README](../services/mcp/README.md), loop-engine's graph format in [its README](../services/loop-engine/README.md) | Kept current |

Specs 0001 to 0015 and decisions D-0001 to D-0008 were written when the web app sat at the repository root. Since [D-0009](decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md), the paths they name (`src/`, `tests/`, `catalog/`, `contract/`, `openapi/`, `Dockerfile`, `package.json`) are under `services/web/`.

Screenshots are not kept in the repository; a spec says how a look was checked in its text.
