# Decision log

Each decision is one record in this folder, `NNNN-slug.md`, with the same front matter and MADR 4 sections as the platform repository's records (`jonhill90/central-hub`, D-0001): `Context and Problem Statement`, `Decision Drivers`, `Considered Options`, `Decision Outcome` (with `Consequences`, `Confirmation` and `Exit path`), `Pros and Cons of the Options` and `More Information`. Every record names its exit path ([AGENTS.md](../../AGENTS.md) rule 4). A record is superseded, not deleted.

**IDs.** `D-NNNN` here is this repository's own number, not the platform's record with the same number. From another repository, write it with the repository's name, for example `central-hub-app D-0009`, as the platform's D-0003 asks for labels outside its registry.

This index is kept by hand: a pull request that adds a record or changes a status changes its row.

| ID | Title | Status | Date |
|---|---|---|---|
| D-0001 | [Start from a new repository, with the catalog behind one module](0001-start-from-a-new-repository-with-a-catalog-seam.md) | proposed | 2026-11-19 |
| D-0002 | [Show agent sheets from files, read-only, and reject secrets](0002-show-agent-sheets-from-files-and-reject-secrets.md) | proposed | 2026-11-20 |
| D-0003 | [Put an OpenAPI contract between the pages and the data](0003-put-an-openapi-contract-between-the-pages-and-the-data.md) | proposed | 2026-11-20 |
| D-0004 | [Where the app image is stored (open; no registry chosen)](0004-where-the-app-image-is-stored.md) | proposed | 2026-11-20 |
| D-0005 | [Sign in with OpenID Connect on node:crypto, no auth library](0005-sign-in-without-an-auth-library.md) | accepted (by the agents) | 2026-11-21 |
| D-0006 | [Look like the owner's earlier app, on the slate palette](0006-look-like-the-owners-earlier-app.md) | accepted (by the agents) | 2026-11-21 |
| D-0007 | [Read the notebook from a folder of files, in the app](0007-read-the-notebook-from-files-in-the-app.md) | accepted (by the agents) | 2026-11-23 |
| D-0008 | [Run the pickup loop in the app](0008-run-the-pickup-loop-in-the-app.md) | proposed | 2026-11-29 |
| D-0009 | [Lay the repository out as several services, host hub-mcp here, and keep no screenshots](0009-adopt-several-services-layout-and-host-hub-mcp.md) | accepted | 2026-12-01 |

## Corrections

Changes to accepted records are made in place (as the platform's D-0006 allows) and listed here; git history keeps the rest.

- 2026-12-01: all nine records moved from a status line and bold paragraphs to the front matter and sections above. Every decision, date, status, decider, reason, option and exit path is kept. `revisit-when` for D-0004 to D-0009, which their first versions did not have, is taken from each record's own "Not proven", "Not decided" or exit path text. `accepted-evidence` records only what this repository holds (the commit that first put the record on `main`) and says "not recorded" for the rest.
- 2026-12-01: D-0009 point 2 and its cost now say that [central-hub#1071](https://github.com/jonhill90/central-hub/pull/1071) removed the platform's copy, `hosts/hub-mcp/`.
