---
id: SPEC-0134
kind: spec
title: Knowledge Navigator taxonomy and actions
status: proposed
created: 2026-12-28
updated: 2026-12-28
supersedes: []
superseded-by:
---

# Knowledge Navigator taxonomy and actions

## Context

[SPEC-0010](0010-notebook-viewer.md) reads the notebook as folders, notes and a word search. Finding a note means knowing
its folder or its words, and a found note offers no next step.

## Approach

`/knowledge` is the Knowledge Navigator. `/knowledge/library` offers it as a second mode (`?mode=vault`) beside Hybrid RAG
Search, which stays the default and is unchanged.

- **Taxonomy.** `services/web/src/lib/knowledge-taxonomy.ts` puts each note in one category by its path alone:

  | Category | Paths under |
  |---|---|
  | Research & Evidence | `01-notes/01r-research/` |
  | Handbooks & Guides | `01-notes/01h-handbook/` |
  | Domains & Areas | `03-areas/` |
  | Atomic Concepts | `01-notes/01a-atomic/` |
  | Repository Notes | `04-resources/04r-repos/` |
  | Other Notes | everything else the notebook index holds |

- **Browse API.** `GET /api/v1/notebook/browse?category=&q=&tag=&limit=&offset=` reads through the data client and the
  notebook index, so sign-in and hidden-folder rules are those of SPEC-0010. `q` matches as notebook search does and is cut
  at 300 characters; `tag` is cut at 80. Tags are trimmed and lowercased before they are matched or counted (once per
  note; blank ones are ignored); without `q` notes are in path order; `limit` is 40 by default and at most 100. It answers `total`
  (all notes), `matched`, `counts` (per category, of the notes matching `q` and `tag`), `topTags` (15 commonest in the
  matching notes), `items` and `hasMore`. An unknown category is 400; no notebook is 503.
- **Page.** Category filters with counts, a debounced search, tag filters, Clear filters, Load more, and links to
  `/notebook`, `/facts`, `/knowledge/memories` and `/learn`. Each card links to the note, `/learn?topic=<title>` and
  `/chat?q=<prompt>`. A superseded request is aborted and its answer ignored.
- **Ask in Chat.** `/chat` puts the first 500 characters of `q` in the composer as plain text and never sends it. With no
  chat agent configured there is no composer, so the prompt is not shown.
- **No notebook.** The page says why and lists no note and no count.

Limits: titles, descriptions and tags come from the first 4,096 bytes of each note, and the index is kept for 5 minutes.
`/learn` is [SPEC-0133](0133-brain-training-visual-learning-studio.md).

## Acceptance criteria

- `services/web/tests/knowledge-navigator.test.ts` proves the six categories, the filters, counts, tags and paging, the
  route's answers and refusals, the page's filtering and action links, and the no-notebook state.
- `services/web/tests/chat-prefill.test.ts` proves `?q=` fills the composer, bounded, without sending.
- `services/web/tests/notebook.test.ts` and `services/web/tests/ia-v3-knowledge-overlay.test.ts` pass unchanged: notebook
  search and the library's Hybrid RAG Search.
