# Decision log: one home, in the platform repository

**Every architectural decision for Central Hub, this repository's included, lives in one register: [`jonhill90/central-hub` `docs/decisions/`](https://github.com/jonhill90/central-hub/tree/main/docs/decisions)** ([its index](https://github.com/jonhill90/central-hub/blob/main/docs/decisions/README.md)). That covers the platform, the three services here, and the choices behind this repository's specs 0039 to 0050. No decision record is written here. This folder keeps this README only, and `scripts/check_docs.py` fails CI's `docs` job on any other file under `docs/decisions/` (rule `decision-outside-register`, spec [0061](../specs/0061-wave7b-svgs-docs-mermaid-and-adr-guard.md)).

The direction is the owner's, of 2026-12-06. The platform's **D-0008** (proposed) records it: one decision-record standard across both repositories, every record in the platform's register, and only the owner accepts a record. An agent drafts a record there as `proposed` and never accepts one.

## Proposed records for this repository's specs

Drafted in the platform repository in `central-hub#1129` (commit `ab62723d`). None is accepted; each waits on the owner.

| Platform record | Covers | This repository's specs |
|---|---|---|
| D-0008 | One decision-record register, accepted by the owner only | all |
| D-0009 | Subscription harness jobs through `acpx` on the agent box, pulled over a path-restricted worker route; narrows D-0046 rule 8 | 0044 |
| D-0010 | `/connect` keys in a write-only vault backed by one Kubernetes Secret until an OpenBao backend replaces it | 0038, 0045 |
| D-0014 | Live boxes as Jobs in their own restricted namespace `hub-agents` | 0042, 0046, 0050, 0058 |
| D-0068 | One task board in schema `loop`, written only through loop-engine | 0039, 0043 |
| D-0069 | Live runs behind loop-engine's live switch, an opt-in scheduler and the hub's own operational loops | 0040, 0047, 0048 |
| D-0070 | Runtime facts append-only in schema `loop`, checked against one versioned `ontology.json` | 0041, 0045 |
| D-0071 | Skills from a pinned catalog, connectors that run read actions only until an approval queue exists | 0042, 0046, 0049 |
| D-0072 | Each provider's lane measured live, and an open-weight lane through OmniRoute, which c1 cannot reach while `vpsEgressEnabled` is false | 0047 |
| D-0073 | hub-mcp's admin-gated write tools call loop-engine with its token and never write a database; changes D-0046 rule 21 | 0024, 0039, 0041 |
| D-0074 | A spec's `done` here means built and merged, not live on c1; live proof is recorded in the platform repository | 0039 to 0050 |

The platform's [OWNER-REVIEW-DRAFTS.md](https://github.com/jonhill90/central-hub/blob/main/docs/decisions/OWNER-REVIEW-DRAFTS.md) holds the migration map (part "C18 to C21 and C31") and the other choices these records wait on.

## Retired records

This repository's own records, `central-hub-app D-0001` to `D-0009`, were removed from this folder by spec 0061. Their text is kept unchanged at commit `893ac73`, linked below, and git history keeps the rest. A bare D-number in this repository's older specs and runbooks means one of these; write it `central-hub-app D-000N` from now on, since the platform's records reuse the same numbers. What becomes of each (imported, folded or retired) is the owner's choice in the migration map above; nothing here moves it.

| ID | Title | Status when retired | Last text |
|---|---|---|---|
| central-hub-app D-0001 | Start from a new repository, with the catalog behind one module | proposed | [0001](https://github.com/jonhill90/central-hub-app/blob/893ac73d87400310d69e87da0bcd2a7a7a582a3e/docs/decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md) |
| central-hub-app D-0002 | Show agent sheets from files, read-only, and reject secrets | proposed | [0002](https://github.com/jonhill90/central-hub-app/blob/893ac73d87400310d69e87da0bcd2a7a7a582a3e/docs/decisions/0002-show-agent-sheets-from-files-and-reject-secrets.md) |
| central-hub-app D-0003 | Put an OpenAPI contract between the pages and the data | proposed | [0003](https://github.com/jonhill90/central-hub-app/blob/893ac73d87400310d69e87da0bcd2a7a7a582a3e/docs/decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md) |
| central-hub-app D-0004 | Where the app image is stored (open; no registry chosen) | proposed | [0004](https://github.com/jonhill90/central-hub-app/blob/893ac73d87400310d69e87da0bcd2a7a7a582a3e/docs/decisions/0004-where-the-app-image-is-stored.md) |
| central-hub-app D-0005 | Sign in with OpenID Connect on node:crypto, no auth library | accepted by agents | [0005](https://github.com/jonhill90/central-hub-app/blob/893ac73d87400310d69e87da0bcd2a7a7a582a3e/docs/decisions/0005-sign-in-without-an-auth-library.md) |
| central-hub-app D-0006 | Look like the owner's earlier app, on the slate palette | accepted by agents | [0006](https://github.com/jonhill90/central-hub-app/blob/893ac73d87400310d69e87da0bcd2a7a7a582a3e/docs/decisions/0006-look-like-the-owners-earlier-app.md) |
| central-hub-app D-0007 | Read the notebook from a folder of files, in the app | accepted by agents | [0007](https://github.com/jonhill90/central-hub-app/blob/893ac73d87400310d69e87da0bcd2a7a7a582a3e/docs/decisions/0007-read-the-notebook-from-files-in-the-app.md) |
| central-hub-app D-0008 | Run the pickup loop in the app | proposed | [0008](https://github.com/jonhill90/central-hub-app/blob/893ac73d87400310d69e87da0bcd2a7a7a582a3e/docs/decisions/0008-run-the-pickup-loop-in-the-app.md) |
| central-hub-app D-0009 | Lay the repository out as several services, host hub-mcp here, and keep no screenshots | accepted | [0009](https://github.com/jonhill90/central-hub-app/blob/893ac73d87400310d69e87da0bcd2a7a7a582a3e/docs/decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md) |

Under the platform's D-0001 and D-0008 rule 3 an agent never accepts a record, so D-0005 to D-0007 carry no acceptance into the platform's register; the owner decides each.

## Corrections

- 2026-12-01: all nine records moved to the front matter and MADR sections; `revisit-when` and `accepted-evidence` added.
- 2026-12-01: D-0009 point 2 says that central-hub#1071 removed the platform's copy, `hosts/hub-mcp/`.
- 2026-12-03: the index was generated by `scripts/check_docs.py --write-index` from each record's front matter.
- 2026-12-06 (spec 0061): the nine records were retired from this folder, the generated index was replaced by the tables above, and the single-home guard was added to `scripts/check_docs.py`.
