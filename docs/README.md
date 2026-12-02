# Docs

The docs are sorted by kind of document, as in the platform repository's D-0012. A folder is made when its first file arrives.

| Folder | Holds | Edited? |
|---|---|---|
| [`PRD.md`](PRD.md) | What the app is for, and its swappable parts | Kept current |
| [`glossary.md`](glossary.md) | Words used here | Kept current |
| [`decisions/`](decisions) | Why something is the way it is, one numbered record each | Records; superseded, not deleted |
| [`specs/`](specs) | A change to build, its rules and the tests that prove them | Records once built |
| [`standards/`](standards) | Rules every change follows: [parts](standards/components.md), [theme](standards/slate-theme.md) | Kept current |
| [`reference/`](reference) | Facts you look up: [the web app](reference/web-app.md); hub-mcp's are in [its README](../services/hub-mcp/README.md) | Kept current |

Specs 0001 to 0015 and decisions 0001 to 0008 were written when the web app sat at the repository root. Since [decision 0009](decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md), the paths they name (`src/`, `tests/`, `catalog/`, `contract/`, `openapi/`, `Dockerfile`, `package.json`) are under `services/web/`.

Screenshots are not kept in the repository; a spec says how a look was checked in its text.
