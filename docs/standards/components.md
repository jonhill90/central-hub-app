# Component register

Every part, its licence and its pin. Licences are the fields in each package's `package.json` as installed; confirm before release.

| Part | Version | Role | Exit path |
|---|---|---|---|
| next | 16.4.5 | Web framework | Any React renderer or a plain SPA behind the same catalog module |
| react, react-dom | 19.0.0 | UI | Same |
| lucide-react | 1.68.0 | Icons in the menu, tiles and cards (ISC; published 2026-11-04, 17 days before use; peer react ^19 holds; `npm audit --omit=dev` reports 0 vulnerabilities) | Inline SVG files; imported only in `src/components/` and the page files; swapping it touches those imports |
| marked | 18.1.3 | Turns a notebook note's markdown into HTML (MIT; published 2026-11-02, 21 days before use; no dependencies; `npm audit --omit=dev` reports 0 vulnerabilities). Raw HTML is escaped by the app's renderer, not trusted to the library | Any markdown parser behind `src/lib/notebook-render.ts` |
| yaml | 2.9.1 | Reads catalog files | Any YAML parser |
| pg | 8.23.1 | The facts view's PostgreSQL 16 reader, imported only by `src/lib/facts-pg.ts` (spec 0015; MIT, npm and GitHub `brianc/node-postgres`; published 2026-09-30, 62 days before use). It installs 13 dependencies, each MIT or ISC and published at least 14 days before use: `pg-cloudflare` 1.4.1 (optional), `pg-connection-string` 2.14.1, `pg-int8` 1.0.1 (ISC), `pg-pool` 3.14.0, `pg-protocol` 1.16.1, `pg-types` 2.2.0, `pgpass` 1.0.5, `postgres-array` 2.0.0, `postgres-bytea` 1.0.1, `postgres-date` 1.0.7, `postgres-interval` 1.2.0, `split2` 4.2.0 (ISC), `xtend` 4.0.2. `pg-native` is an optional peer and is not installed. `npm audit --omit=dev` reports 0 vulnerabilities | Another PostgreSQL client or a `hub-mcp` client behind `src/lib/facts-pg.ts`; removing it: delete the module and `pg`, and unset `HUB_FACTS_DSN` (spec 0014's SQLite reader stays) |
| typescript | 5.9.3 | Types and `lint` | None needed |
| vitest | 3.2.7 | Tests | Any test runner |
| fast-uri (via ajv, dev only) | 3.1.9 | URI parsing for the validator (BSD-3-Clause; the other ajv dependencies, fast-deep-equal 3.1.3, require-from-string 2.0.2 and json-schema-traverse 1.0.0, are MIT) | Goes with ajv |
| node (container base image) | 22.21.1-alpine, sha256:0340fa682d72068edf603c305bfbc10e23219fb0e40df58d9ea4d6f33a9798bf | Runs the built app in the image (MIT) | Any Node 22 image |
| ajv | 8.20.0 | JSON Schema validator for the contract tests, dev only (MIT; published 2026-04-24) | Any JSON Schema validator; the contract is plain OpenAPI |
| @types/node, @types/react, @types/react-dom | 25.2.3, 19.2.14, 19.2.3 | Type definitions only, dev | Drop with TypeScript. `@types/react` is newer than `react` 19.0.0 and the type check passes; align when react is bumped |
| @types/pg | 8.23.1 | Type definitions for `pg`, dev only (MIT; published 2026-08-17, 106 days before use; its dependencies `pg-protocol` and `pg-types` are the ones `pg` installs) | Goes with `pg` |
| postgres (CI service image) | 16.10-bookworm, sha256:38471f330eb885e04de130b768d6db4e10469e2311879c7e5c699f6d2d8a1c74 | A throwaway PostgreSQL 16 server for the reader's server tests in the CI `app` job only, never in the app's image (PostgreSQL licence). The same digest the platform pins for its PostgreSQL 16; the tag was last pushed 2025-11-04 (Docker Hub tag API, read 2026-12-01) and still resolves to this digest | Any PostgreSQL 16 image, pinned by digest |

Next 16.3.0 was replaced by 16.4.5 on 2026-11-20 after `npm audit --omit=dev` reported a critical advisory on 16.3.0 (GHSA-2464-fhr4-w9xw). 16.4.5 was published 2026-11-03, so it meets the 14-day pin rule; `npm audit --omit=dev` on it reports 0 vulnerabilities.

The base image's digest was read from the registry on 2026-11-20 by tag, and the tag `22.21.1-alpine` was last pushed 2025-12-18 (Docker Hub tag API), so the digest is well over 14 days old.

Sign-in (spec 0007, decision 0005) adds no part: it uses `node:crypto` from the node runtime already listed.
