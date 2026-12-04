# Standards register

This register lists every standard in force here: the current rule, one row per standard. A decision record in [`../decisions/`](../decisions/README.md) says once why a rule was chosen and keeps that history. A standard here says what the rule is now.

Each standard is one file in this folder, named `NNNN-slug.md`, with the id `STD-NNNN` matching that number. [`scripts/check_docs.py`](../../scripts/check_docs.py) fails a standard with no number or another prefix. These numbers are this repository's own: a spec's `## Components (STD-0006)` heading and hub-mcp's working contract name the platform repository's free and open-source standard, which [STD-0001](0001-components.md) applies here.

## How a standard changes

- A change to a standard's rule goes in the same file, by pull request, and git keeps the history.
- A standard is never deleted, and its number is never reused. One that is no longer used becomes `deprecated` or `retired` and links to whatever replaced it.

## Status words

| Status | Meaning |
|---|---|
| `proposed` | Written, not in force. |
| `accepted` | In force. |
| `deprecated` | Still allowed, but don't use it for anything new. |
| `retired` | No longer allowed. Kept for history. |

## Fields in each standard's front matter

| Field | What it holds |
|---|---|
| `id` | `STD-NNNN`. Matches the file name number. |
| `kind` | `standard`. |
| `title` | What the standard is about. The topic goes here, never in the id. |
| `status` | One of the status words above. |
| `created`, `updated` | `YYYY-MM-DD`; `created` never changes. |

The body has the sections `Rule`, `Rationale` and `How it is checked` ([the doc-standards check](../README.md#the-doc-standards-check)).

## Register

| ID | Title | Status | Scope | Checked by |
|---|---|---|---|---|
| STD-0001 | [Component register](0001-components.md) | accepted | every part each service installs or runs, with its licence, pin and exit path | CI's `app`, `hub-mcp` and `loop-engine` jobs (locks, `npm audit`); review |
| STD-0002 | [The slate theme](0002-slate-theme.md) | accepted | the web app's colours, corners and status chips | `services/web/tests/slate.test.ts`, `services/web/tests/contrast.test.ts` |
