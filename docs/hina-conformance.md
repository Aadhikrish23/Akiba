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
| Web plugin: `nav`, `routes`, `createApiClient`, built as `web/dist/plugin.js` + `plugin.css` | `apps/web/src/hina/` (`index.tsx`, `plugin-entry.ts`), `apps/web/vite.plugin.config.ts` (`pnpm --filter @akiba/web build:hina`), `apps/web/src/lib/router.tsx` |
| First-use question for time zone and title language | `apps/web/src/components/ProfileSetup.tsx` |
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

Command, from the Hina repo, against a scratch Postgres (nothing in `E:\Hina` was edited). Build the API first (`pnpm --filter @akiba/api build`):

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
C25  PASS 10 tools offered, write via MCP wrote 0 rows
C26  PASS error 404 application/problem+json; charset=utf-8; unauth 401
C27  PASS health 200, module ok=true
C28  PASS served under /m/<id>; standalone (/) is proven in S3 by the standalone shell
C29  SKIP standalone shell, S3
C30  SKIP standalone auth, S3
C31  SKIP frontend, S2
C32  SKIP frontend, S2
21 passed, 0 failed, 11 skipped (manual or later sprints)
```

Manual items (C9, C22, C23, C31, C32), one line each:

- **C9** Akiba's router adds no helmet, CORS, global rate limit or body parser, and opens no pool of its own: it adapts the host's
  pool (`ctx.db.createPool(pg.Pool)`). Two exceptions, both below: the raw-body import routes, and per-route rate-limiter objects
  that are kept but given a store that never refuses (the host limits).
- **C22** Titles and names that come from AniList are listed under `untrusted` in `search_titles`, `recommend_titles`,
  `suggest_next`, `recent_activity` and `list_library`. The write tools only echo names inside code-built descriptions.
- **C23** `remove_from_library` is `secure` (a delete, not undoable); the four other writes are `confirm`; no write is `auto`.
- **C31** Met. `window.__hinaPlugins.akiba = { nav, routes, createApiClient }` from `web/dist/plugin.js` (a classic script; React, ReactDOM,
  `react/jsx-runtime` and the router come from `window.HinaShared`); it imports nothing from the shell; every link is built from
  `basePath` (`lib/router.tsx`), tested in `apps/web/src/hina.test.tsx`. Checked by eye in a page that copies the shell's own markup and
  `styles.css` (not the real shell): Akiba's screens render with real data, the shell's rail and its styles are unchanged.
- **C32** Everything the plugin ships is inside `<div id="akiba-root">`: the stylesheet has no `html`, `body`, `:root` or unscoped rule and no
  cascade layers (a PostCSS step in `vite.plugin.config.ts` prefixes every selector with `#akiba-root` and unwraps `@layer`, so an
  unlayered shell rule cannot beat an Akiba rule). Dialogs and the search box are mounted inside `#akiba-root` too (`lib/portal.ts`).
  Not scoped, because CSS cannot: `@keyframes` and `@property` names (Tailwind's `--tw-*`). The plugin adds no global listeners that
  outlive its screens.

## Tests

- Standalone, unchanged and green: API 1331 tests (71 files, 6 skipped; the test database reset now retries once on PostgreSQL's deadlock error, a flake that had become more frequent with the new insert trigger), web 554 tests (one auto-load test is flaky when the machine is busy and passes alone), api-client 61. Kit rerun after round 3: 21 passed, 0 failed, 11 skipped.
- Through `createModule` with a fake `ctx`: `apps/api/src/hina/module.test.ts` (10: includes the field errors), `importUser.test.ts` (6),
  `apps/web/src/hina.test.tsx` (9: includes the `#akiba-root` wrapper and the first-use question).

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

## Sign in with Hina (standalone, guide A8)

An optional second button on Akiba's own login page; the password login is untouched. Off unless `HINA_URL`, `HINA_CLIENT_ID` and
`HINA_REDIRECT_URI` are all set (`apps/api/.env.example`); the web app asks `GET /v1/auth/hina/status` and shows the button only when it
is on. The Hina owner has to register the redirect URI (`HINA_OAUTH_CLIENTS`).

- `GET /v1/auth/hina/start` makes a PKCE pair and a state, keeps `<state>.<verifier>` in an httpOnly cookie scoped to `/v1/auth/hina`
  (10 minutes), and sends the browser to Hina.
- `GET /v1/auth/hina/callback` checks the state against the cookie, swaps the code for tokens, verifies the access token offline against
  Hina's keys, then finds or creates the Akiba account and starts Akiba's own refresh session (same cookie and rotation as a password
  login). Hina's refresh token is revoked straight away: Akiba keeps its own session, so logout, refresh and every other route are as before.
  Any failure sends the browser back to `<WEB_BASE_URL>/login?hina=failed` (or `cancelled`) with no session and no detail.
- First sign-in creates a user with the placeholder address `hina-<hina user id>@hina.invalid` (Hina sends no email), marked verified,
  no password, and an `oauth_account` row with the new provider value `hina` (migration `20261219000000_oauth_provider_hina`, alone in its
  own migration because a new enum value cannot be used in the transaction that adds it). Later sign-ins find that row.
- Not done: linking a Hina identity to an existing password account (two accounts result), and a refresh of Hina's access token
  (it is only used once, to learn who signed in). `hinaAuth.ts` is the helper from `E:\Hina\packages\standalone-auth`, copied.
- Tested with a fake Hina that signs real EdDSA tokens (`modules/auth/hinaSignIn.http.test.ts`, 8 tests), the settings
  (`config/env.test.ts`), and the button (`apps/web/src/hinaSignIn.test.tsx`, 4 tests). Not tried against the real Hina host.

## What changed for standalone

Nothing a user can see unless Sign in with Hina is switched on. In code: `AuthContext` gains `workspaceId`; `getProfile` and the account router depend on narrower types; the
assistant's step logic moved to `modules/ai/assistant/stepRunner.ts` (same behaviour, now shared with the Hina tools); the API client
gets an `externalAuth` option (off by default); the web app imports `Link`/`useNavigate`/... from `lib/router.tsx`, which is a
pass-through standalone. The one database change is the migration above.

## Workarounds

- Akiba's own `HttpError` (404, 409...) is turned into the contract's `ProblemError` by a small error middleware at the end of the module
  router (`asProblems`, `hina/module.ts`). Status, code, title, detail and the extra members (the per-field `errors` list) reach the browser.
- The contract types, including `ProblemError`, are copied into `apps/api/src/hina/contract.ts` (the package is not published).
- The mirror `user` row: Hina has no profile fields, so a person gets `hina-<id>@hina.invalid`, a verified flag and default settings (UTC,
  romaji) the first time they use Akiba; Akiba's foreign keys keep working. The first screen then asks for the time zone and title
  language once, with the browser's answers filled in (`ProfileSetup.tsx`; "Not now" is an answer; Settings has both afterwards).
- The kit needs a title to write about: `CONFORMANCE_PROBE_TITLE=true` (set only by the fixture) adds one probe title.
- The `account-cleanup` job and Akiba's sign-in, password and account-deletion routes are standalone-only. In Hina, deleting the account
  answers 409 `MANAGED_BY_HINA`.
- `GET /m/akiba/shared/:token` (the public shelf page) answers 404 under Hina; standalone keeps it.
- Tailwind v4 has no selector form of `important`, so the scoping to `#akiba-root` is done by the PostCSS step above rather than by
  `important: '#akiba-root'`; the result is the same (every rule needs the root element).
- `process.env` is read in one place, `apps/api/src/config/readEnv.ts`, called only by the standalone entries (`server.ts`,
  `jobs/cli.ts`); `loadEnv` and `loadAiConfig` now require a source. Other `process.env` reads are in command-line tools that never load
  under Hina (`db/seedCli.ts`, `mapping/cli.ts`, `hina/importCli.ts`) and in `server.ts`'s error reporter.
- In the embedded build Akiba's top bar is `position: sticky` instead of fixed, so it stays in Akiba's column rather than covering the
  shell's rail (`data-embedded` on the header).

## Questions for Hina

Answered in `docs/akiba-reply.md` and done: typed errors (`ProblemError`), replayed confirm (byte-identical, `inJsonbOrder` removed), `citext`,
per-user uniques, profile (asked in Akiba), raw-body routes, public routes (404 under Hina), loading screens (`plugin.js`), global CSS (scoped),
AI (own provider for now), `process.env` (`readEnv()`), job cadence. Still open, all small:

1. **Full width and field errors: done** (`"web": { "layout": "full" }` in the manifest; `ProblemError` extensions carry Akiba's `errors`
   list, entries are `{ path, message }`, which is what Akiba's API client already reads; Hina's example uses `field`, so say if the shell
   expects that name instead).
2. **Sign in with Hina: needs a registered client.** Akiba needs `HINA_OAUTH_CLIENTS` to contain a client with the redirect URI of its API
   callback (see above) before the button can work against a real host.
3. **Fixed-position elements.** The Ask button, the assistant panel and the search box are positioned against the viewport, so they float
   over the shell (the top bar is already contained). Fine, or should the shell offer a container for them?
4. **`window.HinaShared.ReactRouterDOM` versions.** Akiba is built against react-router 8; the shell ships react-router-dom 7. Every name
   Akiba imports (`BrowserRouter`, `Routes`, `Route`, `Link`, `NavLink`, `Navigate`, `Outlet`, `useNavigate`, `useLocation`, `useParams`,
   `useSearchParams`, `useNavigationType`, `useOutletContext`, `NavigationType`) exists in both, but a future shell upgrade should keep them.
5. **Serving.** `web/dist` is not committed. Who builds it before the host mounts Akiba (`pnpm --filter @akiba/web build:hina`), the host's
   module installer or Akiba's CI?
