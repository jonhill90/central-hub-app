---
id: SPEC-0128
kind: spec
title: Live operator profile page and four-harness rule sync
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Live operator profile page and four-harness rule sync

## Context

[SPEC-0125](0125-operator-rules-and-idea-conservation-ledger.md) stores operator
rules, but offers no page to change them and no way to put them into a coding
harness. The operator needs to see the active rules, edit them, try a reply
against the hard gates and install one short text in every harness.

The rows hold only collaboration rules, working-style preferences, five ordered
priorities and gate toggles. They never hold personal or medical facts or
credentials. No rule row is committed here: the repository has the built-in gate
expressions and their default wording, and every example is made up.

## Approach

`services/loop-engine/src/loop_engine/operator_profile.py` owns the gates, the
compiler, the reply check and the export command. No schema changes: rows stay in
`loop.operator_rules`, and SPEC-0125's own actions still work.

**Engine route.** `/workbench/operator-rules`, general API credential only:

- `GET ?view=profile` returns the caller's confirmed global rules in three groups
  (priorities, hard, soft), the compiled slice, its byte count, the ids left out
  and the built-in gates.
- `POST {"action":"save","directive","gate","priority"?,"id"?}` inserts and
  confirms a rule in one transaction. With `id` the new row supersedes that one;
  the text of a stored rule never changes.
- `POST {"action":"deactivate","id"}` sets a confirmed rule to `revoked`.
- `POST {"action":"test","reply"}` checks a reply of up to 12,000 characters
  and stores nothing.

**Locked priorities.** Gate `top5` with `priority` 1 to 5 fills a slot. Each slot
has one holder, comes first in the slice, and can be replaced but not removed,
moved or doubled. The `top5:` key prefix is refused on SPEC-0125's `propose`, and
its `supersede` cannot replace a slot with an ordinary rule.

**The slice** is Markdown of at most 2048 UTF-8 bytes. The compiler leaves out
a whole line rather than cut it, and lists its id. A save that would leave a rule
out is refused with 409 and rolled back.

**Stop gates.** `no_promises`, `max_table_rows` (six or more data rows) and
`evidence_required` (an "all live" style claim with no `[measured]`, `[source:`
or link on its line). These are text patterns: they do not judge whether
evidence is true, and a reworded claim can pass. Only these expressions run. A
row with any other pattern is listed as custom and reported as unchecked. With
no built-in gate on, the verdict is `UNCHECKED`, not `PASS`.

**Web.** `/api/v1/profile/rules` (GET, POST, and DELETE with `?id=`) requires the
app's origin and action header, then an admin session, on every method. The
actor comes from the session. `/profile` shows the result above the existing
session and display cards, and reads it again after each change. It stays in the
avatar menu as Preferences.

**Sync.** Run the command shown on `/profile`, once per harness, on the machine
that holds it. Set `ENGINE_URL` and `ENGINE_TOKEN_FILE` (mode 0600) first.

```sh
loop-engine export-profile --api-url "$ENGINE_URL" --token-file "$ENGINE_TOKEN_FILE" \
  --actor web:<user> --harness codex
```

| `--harness` | File |
|---|---|
| `antigravity` | `~/.gemini/GEMINI.md` |
| `codex` | `~/.codex/AGENTS.md` |
| `claude-code` | `~/.claude/CLAUDE.md` |
| `hermes` | `~/.hermes/SOUL.md` |

The command replaces only the text between its two markers and keeps everything
else. `--into FILE` does the same in any file. With neither, the slice goes to standard output; `--format json` prints the
whole profile. A failed read changes no file.

**Limits.** The sync is a command, not a watcher: a harness has the rules as of
its last export. Exporting gives a harness the text; it does not install a hook
that blocks replies there. Since [SPEC-0129](0129-categorized-packs-widgets-and-unified-profile.md),
the `get_active_rules` MCP tool reads the same rules saved on the page: `mcp:<user>`
and `web:<user>` share one owner.

**Roll back** by reverting the web and engine code. Rows stay readable through
SPEC-0125. Delete the marked block from each harness file.

## Acceptance criteria

- `services/loop-engine/tests/test_operator_profile.py`, over HTTP on SQLite and
  PostgreSQL 16: `test_auth_is_needed_and_actors_are_apart`,
  `test_save_supersede_and_deactivate`,
  `test_the_chain_is_append_only_on_postgres`, `test_top_five_is_locked`,
  `test_a_save_past_two_kib_is_refused_whole`, `test_the_built_in_gates`,
  `test_the_live_stop_gate`, `test_a_stored_pattern_is_never_run` and
  `test_the_export_cli`.
- `services/web/tests/operator-profile.test.ts` proves the origin, session and
  admin refusals on all three methods, the forwarded bodies and actor, and what
  the page shows for the byte count, locked slots, exports and verdicts.
