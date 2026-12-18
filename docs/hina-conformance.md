# Akiba and Hina: conformance report

Akiba is a Hina module (`hina.module.json`, id `akiba`) and still runs on its own, from the same code: own login, own
database, `createApp` untouched (`apps/api/src/server.ts`). Branch `feat/hina-module`. Nothing here is pushed or merged.

## What was added

| Part | Where |
|---|---|
| Workspace-ready schema and backfill | `prisma/migrations/20261218000000_workspace_ready` |
| Entry point `createModule(ctx)` | `apps/api/src/hina.ts`, `apps/api/src/hina/module.ts` |
| Host identity, mirror user row | `apps/api/src/hina/auth.ts`, `user.ts` |
| Jobs on `ctx.jobs` (per workspace) | `apps/api/src/hina/module.ts` |
| 10 tools (propose, confirm, undo) | `apps/api/src/hina/tools.ts`, declared in `hina.module.json` |
| Web plugin: `nav`, `routes`, `createApiClient` | `web/index.tsx` -> `apps/web/src/hina/index.tsx`, `apps/web/src/lib/router.tsx` |
| Fixture for the kit | `hina.conformance.json` |
| One-time move of an existing account into Hina | `apps/api/src/hina/importUser.ts`, `importCli.ts` (`pnpm hina:import`) |

### Schema
- `workspace_id uuid not null` plus an index starting with it on: `user`, `library_entry`, `viewing_run`, `event`, `notification`,
  `import_job`, `import_item`, `share_link`, `ai_consent`, `ai_usage`, `ai_recommendation_cache`, `ai_dismissal`, `ai_conversation`,
  `ai_message`, `ai_action`, `oauth_account`, `refresh_token`, `one_time_token`.
- Shared catalog (no `workspace_id`, listed in `database.sharedTables`): `title`, `title_external_id`, `title_relation`, `franchise`,
  `studio`, `title_studio`, `genre`, `title_genre`, `character`, `voice_actor`, `character_voice_actor`, `title_character`,
  `episode_info`, `airing_episode`, `mapping_conflict`, `mapping_dataset_entry`, `mapping_override`.
- Backfill: each existing `user` gets its own personal workspace (`user.workspace_id`, a new uuid); every row below takes its
  owner's workspace. A trigger (`akiba_pin_workspace`) fills `workspace_id` on insert from the owner and refuses a different one,
  so the standalone code did not need a single change to its inserts. `event` is append-only: the backfill uses a third documented
  maintenance mode of its guard (`akiba.event_maintenance = 'workspace'`, allowed only for rows still on the nil workspace with every
  other column unchanged).
- Tested on a copy of the real dev database (34 users, 178 entries, 891 events): applied with `prisma migrate deploy`; 34 users with 34
  distinct workspaces; no row left on the nil workspace; no row whose workspace differs from its owner's; `prisma migrate diff` reports
  no difference against `schema.prisma`; the SQL re-run twice in a row changes nothing (C15, run by hand because the kit skips it).

## Conformance

Command, from the Hina repo, against a scratch Postgres (nothing in `E:\Hina` was edited):

```
corepack pnpm --filter @hina/conformance check E:/Akiba-hina
```

Output:

```
C1   PASS ok
C2   PASS ok
C3   PASS ok
C4   PASS ok
C5   PASS ok
C6   SKIP lint rule, added with the module CI template
C7   PASS role sees only its own schema
C8   SKIP lint rule, added with the module CI template
C9   SKIP manual review
C10  SKIP host leak report, S2
C11  PASS ok
C12  PASS ok
C13  PASS alice tool/route 1/1, bob tool/route 0/0
C14  PASS rows visible to the other workspace after forged writes: 0
C15  SKIP needs a copy of real data, S3
C16  PASS disabled route 404, disabled tool 404, rows 1 -> 1
C17  PASS ok
C18  PASS ok
C19  PASS propose wrote 0 rows, description string
C20  PASS rows 0 -> 1, replayed=true
C21  PASS rows after undo 0, expected 0
C22  SKIP manual review
C23  SKIP manual review
C24  PASS ok
C25  SKIP MCP server generation, S4
C26  PASS error 404 application/problem+json; charset=utf-8; unauth 401
C27  PASS health 200, module ok=true
C28  PASS served under /m/<id>; standalone (/) is proven in S3 by the standalone shell
C29  SKIP standalone shell, S3
C30  SKIP standalone auth, S3
C31  SKIP frontend, S2
C32  SKIP frontend, S2
20 passed, 0 failed, 12 skipped (manual or later sprints)
```

Manual items (C9, C22, C23, C31, C32), one line each:

- **C9** Akiba's router adds no helmet, CORS, global rate limit or body parser, and opens no pool of its own: it adapts the host's
  pool (`ctx.db.createPool(pg.Pool)`). Two exceptions, both below: the raw-body import routes, and per-route rate-limiter objects
  that are kept but given a store that never refuses (the host limits).
- **C22** Titles and names that come from AniList are listed under `untrusted` in `search_titles`, `recommend_titles`,
  `suggest_next`, `recent_activity` and `list_library`. The write tools only echo names inside code-built descriptions.
- **C23** `remove_from_library` is `secure` (a delete, not undoable); the four other writes are `confirm`; no write is `auto`.
- **C31** Partly met. `web/index.tsx` exports `nav`, `routes`, `createApiClient`; it imports nothing from the shell; every link is
  built from `basePath` (`lib/router.tsx`), tested in `apps/web/src/hina.test.tsx`. **Not met:** the app's CSS is global (Tailwind
  preflight, `html`/`body`/`:root` rules). See Questions 8 and 9.
- **C32** Not checked here (no shell loader for an external repo yet). The plugin registers no global listeners of its own beyond the
  ones the standalone app already removes on unmount.

## Tests

- Standalone, unchanged and green: web 547 tests, API 1318 tests (two hit the known TRUNCATE deadlock flake in the first run and passed on rerun), api-client 61.
- Through `createModule` with a fake `ctx`: `apps/api/src/hina/module.test.ts` (8), `importUser.test.ts` (6),
  `apps/web/src/hina.test.tsx` (6).

## Moving an existing account into Hina

One person at a time, never touching the source (it is opened read-only):

```
SOURCE_DATABASE_URL=<standalone Akiba database> TARGET_DATABASE_URL=<Hina database, role allowed to write schema akiba> \
  pnpm hina:import --email <their address in Akiba> --hina-user <uuid Hina knows them by> --workspace <their workspace uuid>
```

Without `--apply` the whole move runs in one transaction, is checked, and is rolled back. With `--apply` it is kept. It copies the shared
catalog (skip with `--catalog none`), the person's settings, shelf, viewing runs, events (in the order they happened), notifications,
assistant history and imports, under Hina's user id and workspace. Left behind on purpose, and listed at the end of every run: share
links, sign-in tokens, the recommendation cache. Running it twice adds nothing.

Rehearsed on a copy of the real dev data (the person with the most entries: 31 entries, 31 runs, 149 events) into an empty `akiba`
schema built from the migrations: dry run wrote nothing; `--apply` wrote everything; a fingerprint of the shelf and of the event order
is identical on both sides; the second `--apply` added 0 rows. It has not been run on anybody's real data.

## What changed for standalone

Nothing a user can see. In code: `AuthContext` gains `workspaceId`; `getProfile` and the account router depend on narrower types; the
assistant's step logic moved to `modules/ai/assistant/stepRunner.ts` (same behaviour, now shared with the Hina tools); the API client
gets an `externalAuth` option (off by default); the web app imports `Link`/`useNavigate`/... from `lib/router.tsx`, which is a
pass-through standalone. The one database change is the migration above.

## Workarounds

- Akiba's own `HttpError` is turned into a problem document by a small error middleware at the end of the module router
  (`typedErrors`, `hina/module.ts`), because the host's handler only formats its own error class.
- A confirmed step's result is returned in `jsonb` key order (`inJsonbOrder`, `hina/tools.ts`) so a replayed confirm is byte-identical (C20).
- The contract types are copied into `apps/api/src/hina/contract.ts` (the package is not published).
- The mirror `user` row: Hina has no profile fields, so a person gets `hina-<id>@hina.invalid`, a verified flag and default settings the
  first time they use Akiba; Akiba's foreign keys keep working.
- The kit needs a title to write about: `CONFORMANCE_PROBE_TITLE=true` (set only by the fixture) adds one probe title.
- The `account-cleanup` job and Akiba's sign-in, password and account-deletion routes are standalone-only. In Hina, deleting the account
  answers 409 `MANAGED_BY_HINA`.

## Questions for Hina

1. **Typed errors.** The host's error handler formats only its `HttpProblem` and 400/413 (`apps/host/src/problem.ts`), so anything else a
   module throws becomes a 500. Could `@hina/contract` export an error class, or the host honour `{status, code, detail}`?
   Affects `typedErrors` in `apps/api/src/hina/module.ts`.
2. **Replayed confirm.** The step result is stored as `jsonb`, so a replay returns reordered keys. Store `json`, or promise canonical
   order? Affects `inJsonbOrder` in `apps/api/src/hina/tools.ts`.
3. **`citext`.** The first migration runs `CREATE EXTENSION IF NOT EXISTS citext`; under the host's `search_path` it lands inside the
   module schema and works. Is that the intended way, and will it work where the migration role cannot create extensions?
   Affects `prisma/migrations/20261116000000_init`.
4. **Uniques per workspace.** The guide asks for `unique (workspace_id, ...)`. Akiba keeps them per user, which is the same thing while
   one user belongs to one workspace (the pin trigger enforces it). Is user:workspace 1:1 in Hina v1? If not, the keys need
   `workspace_id`. Affects `prisma/schema.prisma` and the migration.
5. **Profile.** `getAuth` gives no name, language or time zone; Akiba needs a time zone (airing times) and a title language.
   Could the host pass them, or should Akiba ask the person? Affects `apps/api/src/hina/user.ts`.
6. **Raw-body routes.** `POST /m/akiba/me/import` and `POST /m/akiba/me/import/preview` read the request raw (an uploaded list, up to the import size
   limit) with `express.raw` inside the router (`apps/api/src/modules/libraryImport/import.routes.ts`). The host's JSON parser leaves
   non-JSON bodies alone, so it works, but the body limit is Akiba's, not the host's.
7. **Public routes.** `GET /m/akiba/shared/:token` is a public read-only view of a shelf, protected by an unguessable token. Can a module
   declare public routes, or should shares move out of the module? Affects `apps/api/src/modules/account/account.routes.ts`.
8. **Loading screens from another repo.** The shell finds plugins under `modules-dev/*/web/index.tsx`. Akiba's lives in its own repo
   (`web/index.tsx`, re-exporting `apps/web/src/hina/index.tsx`), needs the monorepo's React, Tailwind and fonts, and must resolve a
   single copy of `react` (`resolve.dedupe`). How should an external module be linked in?
9. **Global CSS.** The app's stylesheet resets the whole page and styles `html`, `body` and `:root`. Scoping it under a wrapper
   (Tailwind `important` selector, or a shadow root) is possible, but the shell should say which.
10. **AI.** `requires` lists only `jobs`. Akiba calls its model provider directly (keys through `ctx.config`) and has its own consent,
    quota and assistant. Should it move to the shared AI service, and when?
11. **`process.env` default.** `loadEnv(source = process.env)` and `loadAiConfig(source = process.env)` read the environment only when
    called without a source; the Hina path always passes one. A strict C8 lint rule would flag the default.
12. **Job cadence.** Cron has minute resolution; Akiba's list-import lookup ran every 30 s standalone and runs every minute in Hina.
