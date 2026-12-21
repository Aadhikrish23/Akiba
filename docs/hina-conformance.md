# Akiba and Hina: conformance report

**Report of 2026-12-20** (first written 2026-12-19). Akiba is a Hina module (`hina.module.json`, id `akiba`) and still runs on its own, from the
same code: own login, own database, `createApp` untouched (`apps/api/src/server.ts`). Branch `feat/hina-module`. The whole branch was pushed on
2026-12-21 at the owner's request. Nothing is merged. Launch plan L5 (package, importer entry, launcher) is in its
own section below.

**Summary.** All eight tasks of the Akiba guide (Part B) are done, and so is everything Hina asked for in rounds 2 and 3 (`ProblemError`,
`plugin.js` and scoped `plugin.css`, public share route 404, first-use profile question, `readEnv()`, `"layout": "full"`, field errors as
`ProblemError` extensions, the standalone Sign in with Hina button). The guide itself had no new Akiba task on 2026-12-19: its last change is
2026-12-18, and the 2026-12-19 Hina commit only touched the launch plan, the contract note and the RoninArc guide. Kit result: **21 passed,
0 failed, 11 skipped**. What is not verified is listed in its own section below; the local-launch answers (nothing built) follow it.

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

## Not verified

- **The real host and shell, after round 3.** Hina opened Akiba in the real shell after round 2 (`akiba-reply.md`). Round 3 (`layout: full`,
  field errors, Sign in with Hina) was tested only with fakes: a stand-in host error handler, and a fake Hina that signs real EdDSA tokens.
- **Sign in with Hina against the real host.** Needs Akiba's callback registered in `HINA_OAUTH_CLIENTS`; the consent screen and the
  redirect back were never run with Akiba.
- **The importer on anybody's real library.** Rehearsed only on a copy of the dev data (biggest person: 31 entries, 149 events).
- **Standalone end to end in a browser.** Unit, API and web tests pass on the branch (API 1331, web 554, api-client 61); the Playwright
  suites were not rerun on the branch. The plugin was never opened at phone width inside the real shell.
- **The phone app (Expo)** under Hina: nothing was tried (see "Local launch").
- **Jobs while Hina sleeps and wakes** (see "Local launch"), and the AI assistant under Hina with a live model.
- **The 11 skipped kit checks:** C6, C8 (lint rules), C9, C22, C23 (manual, answered above), C10 (host leak report), C15 (needs real data),
  C29, C30 (standalone shell and standalone auth; C30 is now built but only Hina's S3 checks it), C31, C32 (manual, answered above).
- **Node:** the repo's `engines` says Node 22; everything here ran on Node 24 with the engine check off.

## Launch plan L5: package, importer entry, launcher (2026-12-20)

Done on the same branch. Standalone is unchanged: `server.ts` and `createApp` are not touched, and `pnpm start` and the CI smoke
job still run `dist/server.js`.

| Part | Where |
|---|---|
| Package build: bundles the server and the importer into two JavaScript files, stages migrations, screens and the one native dependency as real files, zips with Hina's own `module pack` | `scripts/build-hina-package.mjs` (`pnpm hina:package`; `HINA_REPO` points at Hina's repo, default `../Hina`) |
| Manifest: `import.entry`, `clients` (`akiba-standalone`, three exact redirect addresses) | `hina.module.json` |
| Importer entry `importData` (wraps `importUser`) | `apps/api/src/hina/importEntry.ts` |
| Launcher: `resolveMode`, then standalone or Hina | `apps/api/src/launch.ts`, `apps/api/src/launch/` (`pnpm --filter @akiba/api launch`) |
| `resolveMode` copied unchanged from Hina | `apps/api/src/launch/resolveMode.ts` |
| Sign-in link to Hina, first-move question | `apps/api/src/launch/hinaLink.ts`, `firstMove.ts` |

### The package
`akiba-0.1.0.hinapkg` is **17,252,264 bytes (16.5 MiB)**; unpacked 25 MB. Of that, 16 MB are 975 font files in `web/dist/assets` (every
subset of the app's fonts; shipping only the Latin subsets would cut most of it, not done), the server is 6.7 MB (4.6 MB of it the Prisma
query compiler as base64), the password hasher 0.7 MB, migrations 0.1 MB. Built on Node 24.18, target `node24`, Windows x64 only (the hasher's
binding is `win32-x64-msvc`). No links in the package (Hina's packer checks).

`hina module install` (into a clean scratch data folder, Hina's runtime started from source with `tsx`, not the installer build):
```
installed akiba 0.1.0. It loads at the next start.
akiba  0.1.0  Akiba                                  (hina module list)
module provisioned   module=akiba migrations=19      (host log, first start)
module mounted       module=akiba version=0.1.0
```
`/m/akiba/_web/plugin.js` and `plugin.css` answer 200 (394 KB and 574 KB).

### Import dry run against a copy of real data
Source: a copy (`CREATE DATABASE … TEMPLATE`) of the dev database (34 users, 178 entries, 891 events, 1,579 titles), the account with the
biggest library. Target: a throwaway Hina account in a scratch Hina. `hina module import akiba --source <text file holding the address>
--user <hina email> --account <old email>`, answered "n" at the question, so only the dry run ran:
```
dry run: everything copied and checked, then rolled back
left behind: refresh_token (32 rows), sign-in belongs to Hina
left behind: one_time_token (1 rows), sign-in belongs to Hina
  franchise 257 · studio 201 · genre 21 · character 1749 · voice_actor 867 · title 1579 · title_external_id 2626 · title_relation 1601
  title_genre 2863 · title_studio 618 · title_character 2405 · character_voice_actor 1782 · episode_info 29 · airing_episode 70
  mapping_conflict 1 · library_entry 31 · viewing_run 31 · event 149
nothing was changed
```
About 7 s end to end including starting Postgres and the host. Without `--account` it stops with "say which Akiba account to move". The real
import was **not** run, on this copy or on real data. The importer never prints an address or password; the source can be a text file so the
password stays off the command line (`--source` is a command-line argument and other programs can read it).

### Launcher: what was run live
Against a scratch installed-style Hina (its own data folder), with `AKIBA_OPEN_BROWSER=off` so no window opened:

| Case | Result |
|---|---|
| No Hina data folder | silent; standalone server starts as today |
| Hina installed, asleep (cold) | the launcher started Hina but it took longer than `resolveMode`'s 30 s (dev runtime, first start): `Hina unavailable, using the local library. (unreachable)` and the standalone server started. Hina was up a little later |
| Hina running, not signed in | printed Hina's sign-in address, waited on `127.0.0.1:47183`; headless Chrome signed in and pressed "Sign in to Akiba"; the browser came back, the link was stored, the launcher printed `Akiba is open in Hina: …/app/akiba` and exited with nothing on port 3000 |
| Next run | refreshed the link silently, 0.6 s, same result |
| Hina running, empty, an old library exists, not a terminal | said so, `Using the local library.`, standalone server started (it complained about the dev database being on the old schema, which is expected: the copy has no workspace columns) |

The servers and browsers I started were stopped. `launch.ts` falls back to the standalone server if the launcher itself fails.

Behaviour in short: `AKIBA_USE_HINA=off` skips everything. In Hina mode with a library already in Hina, or no old library, Akiba opens
at `<hina>/app/akiba` and no server starts. If Hina is empty and an old library exists, a person at a terminal is asked once (the answer is
kept in `%LOCALAPPDATA%\Akiba\launch.json`); "yes" prints the `hina module import` steps, "no" or no answer keeps the local library. Until Hina
holds a library, Akiba stays on its own, so the two libraries are never merged.

### Tests
API 73 files, **1,347 passed** (16 new: 8 for the importer entry on two real databases, 8 for the launcher with a fake Hina: first sign-in,
silent renewal, a refused stored link, a wrong state, a timeout, the library check, the saved answer, the old-library check). Web 554
(see the end of this section). Hina's kit: **21 passed, 0 failed, 11 skipped**, unchanged; run against my own scratch Postgres through
`HINA_TEST_DATABASE_URL`, `E:\Hina` unchanged by it.

### Other changes this needed
- `apps/api/src/config/constants.ts` had one stray non-UTF-8 byte (a Windows ellipsis in a comment); the bundler refuses such source. It
  is now written as three dots. No behaviour change.
- Root `package.json` `engines.node` is now `>=22 <25` (it excluded Node 24, which Hina ships). CI still uses `.nvmrc` (22).
- New scripts: `pnpm hina:package`, `pnpm --filter @akiba/api launch`.

### Not verified (L5)
- The installer build of Hina (`HinaSetup`): I used the runtime from source. A clean-PC install and a reboot were not tried.
- The browser opening (`cmd /c start`) and the terminal question (`y/N`) were not tried by hand; sign-in was driven by a headless browser.
- The "Hina already holds a library" check was seen to answer "empty" from the real route; the positive case is only tested against a fake.
- "No second server" was checked by looking at the listening ports (nothing on 3000), not with a full process list.
- Hina's own sign-in client for the standalone web app (`akiba-web` in the 2026-12-19 reply) was not needed: the launcher uses `akiba-standalone`.
- DevDeck still starts `dist/server.js`; to get Hina mode its start command must become `node --env-file-if-exists=.env dist/launch.js`
  (`pnpm --filter @akiba/api launch`). I did not change DevDeck.
- A product still cannot start the import itself: the person runs `hina module import` with Hina stopped, while `resolveMode` has just woken
  Hina. A launcher-run import (`POST /hina/imports/akiba`) would remove that step.

### Questions for Hina (L5)
1. `module-package.md` section 4 says the import result lists `{ table, rows }`; the runner and `launch-integration.md` read `{ name, rows }`.
   Akiba returns `name`. Please fix the document.
2. Cold start can pass `resolveMode`'s 30 s (14 to 40 s measured in your notes; more from source). Should the default be 60 s, or should the
   product be told "Hina is starting" instead of silently falling back?
3. The launcher keeps a Hina refresh token in `%LOCALAPPDATA%\Akiba\hina-link.json` so it can renew without a browser. Is a stored token
   acceptable, or does Hina want a handshake that stores nothing?
4. `clients` ports are exact: `3000` for the API callback and `47183` for the launcher. If a person runs the API elsewhere, sign-in
   fails. Is a fixed pair the intended answer, or can a client register a port range?
5. `--source` is a command-line argument; the address holds a password. The runner could read it from an environment variable or a file.
   Akiba accepts a file path as a workaround.
6. The package is mostly font files (16 of 17 MB). Not a Hina problem; noted so it is not mistaken for one.

### After Hina's check (2026-12-21)

- The launcher now waits 90 s: `resolveMode.ts` is Hina's copy again, and is left out of Prettier so it stays identical.
- `getAuth().displayName` is in the contract types and fills an empty name on the person's row (never overwrites one, cut to 50 characters).
- Tests: API 74 files, 1,369 passed (one suite timed out once in the full run and passed alone). Kit: 21 passed, 0 failed, 11 skipped.
- The package was rebuilt (16.5 MiB). It was not reinstalled into Hina.

## Local launch plan: what Akiba would need (answers of 2026-12-19, written before L5 was built)

Answers to the four questions in `docs/local-launch-plan.md` (written 2026-12-19). Nothing in `packages/local-launch` exists, so nothing
was written for it.

### 1. What starts the backend today, and where the Hina check goes

- **`apps/api/src/server.ts`** (built to `apps/api/dist/server.js`; `pnpm --filter @akiba/api start`). It reads the environment through
  `readEnv()`, builds the database client, the three modules and the job scheduler, and calls `app.listen`. DevDeck starts it as
  `node --env-file-if-exists=.env dist/server.js` on port 3000, with the web app (Vite, 5174, proxying `/v1`) and the Postgres cluster
  (5455) as separate parts. Akiba has no Electron main process, so the "launcher" is this entry plus DevDeck's start command.
- **Where the check would go:** a new thin entry, `apps/api/src/launch.ts`, that is the `start` target. It calls `resolveMode()` first;
  in `standalone` mode it imports `server.js` (today's behaviour, byte for byte); in `hina` mode it does not boot an API at all and only
  reports where to open Akiba (`<hinaBaseUrl>/app/akiba`). Nothing inside `createModule` or `createApp` would ask "am I inside Hina?".
  DevDeck's web part would be skipped in `hina` mode too. The import offer (section 4) belongs in this launcher as well.

### 2. What the frontend needs for `/m/<id>`

- **Already done and tested:** every link and navigation is built from a base path (`lib/router.tsx`); `createApiClient(baseUrl)` takes the
  base (`/m/akiba` in Hina) and `externalAuth` (no own tokens, no renewal); the screens ship as `web/dist/plugin.js` + `plugin.css`
  (`pnpm --filter @akiba/web build:hina`), loaded by the shell at `/app/akiba`.
- **Not done: Akiba's own web app (Vite, 5174) in `hina` mode.** Its login and session are Akiba's cookie session. Pointing it at
  `<hina>/m/akiba` would also need a Hina bearer token source in the web client (the `externalAuth` switch only turns Akiba's own tokens
  off). The simplest rule is the one the plan implies: in `hina` mode the person uses the shell's page and the standalone web app is not
  started. If you want the standalone web app to keep working against Hina, say so and it is a separate task.
- **The phone app** (`apps/mobile`, Expo): see below.

### 3. What only works with Akiba's own server

- **Background jobs.** Under Hina they run on `ctx.jobs` (per workspace): airing sync every 15 min, inbox fan-out every 5, metadata refresh
  every 6 h, import resolve every minute, AI retention daily. They only run while Hina is awake. The airing alerts catch up after a sleep, but
  only for **3 days** (`FANOUT_MAX_AGE_MS` in `jobs/inboxFanout.ts`): an episode that aired longer ago is marked handled without telling
  anyone, so a laptop asleep for more than 3 days loses those alerts. A scheduled wake (plan decision 3) fixes this. `account-cleanup`
  (erasing accounts after the 14-day grace period) is standalone only; Hina owns account deletion.
- **Phone sync.** There is no sync engine: the Expo app is an ordinary client of the API (`EXPO_PUBLIC_API_URL`, inlined at build time,
  default `http://localhost:3000/v1`) with its own login and a refresh token in the request body. Under Hina it would have to sign in with
  Hina and call the host over the network. Two blockers: the API URL is fixed at build time (it needs a setting the person can change),
  and Hina's OAuth clients accept only `https` or loopback `http` redirect URIs, which an Expo app cannot use (see question 8).
- **Sockets:** none (no WebSocket or server-sent events in the API, web or mobile code). **Desktop features:** none.
- **Public share page** (`GET /shared/:token`): 404 under Hina until the contract has public routes. **Sign in with Hina's callback**,
  password login, password reset, email verification and account deletion routes are standalone only.
- **AI assistant:** works under Hina on Akiba's own provider key (`ctx.config`); email: the console sender only, in both modes.

### 4. Importing an existing user's library once

- **Source:** the standalone Akiba Postgres (`SOURCE_DATABASE_URL`, opened read-only). **Tool:** `pnpm hina:import`, whole run in one
  transaction, checked, rolled back unless `--apply`; a second `--apply` adds nothing. It needs the person's Akiba email, the Hina user id
  and the workspace id; a launcher could read the last two from the verified sign-in token (`sub`, `wid`).
- **Size:** the whole dev database is 34 accounts, 178 shelf entries, 891 events and 1,579 catalog titles; the biggest account is 31 entries
  and 149 events (the rehearsal was not timed). The catalog (shared titles, characters, studios and so on) is most of the volume and is
  copied once (skip with `--catalog none` when the host already has it). A heavy real library should still be small.
- **Risks:** (1) never run on real data yet; (2) the source should already be migrated (`workspace_ready` and `oauth_provider_hina`),
  because the rehearsal used a migrated copy; (3) share links, sign-in tokens and the recommendation cache are left behind on purpose
  (printed at the end of every run), so an old public share link stops working; (4) event order is kept but the global event counter
  (`seq`) is reassigned; (5) **two copies drift** if the person keeps using the old server (the plan's decision 2); the old data stays on
  disk, as the plan says; (6) a person who signed in on standalone with Sign in with Hina has a second, placeholder account
  (`hina-<id>@hina.invalid`) with no shelf: the import must be run for the password account, by its email; (7) the import copies AI
  assistant history, which can contain what the person told the assistant.

## Questions for Hina

**Answered by Hina on 2026-12-19 (round 3, `E:\Hina\docs\akiba-reply.md`).** Nothing below needs Hina any more except where marked.

- **Field errors:** keep `{ path, message }`; the shell does not read a module's `errors`, Akiba's own client does. Done.
- **Sign in with Hina client:** for a test, add a client with id `akiba-web` and Akiba's API callback, exactly as written, to `HINA_OAUTH_CLIENTS`
  (Hina has no registry screen; in the installed app it is part of the module installer, planned). **Waiting for Hina's owner to register it.**
- **Fixed-position elements:** acceptable; no container offered. Keep them inside `#akiba-root` (they are) and check they do not cover the
  shell's navigation (**not yet checked in the real shell**).
- **Router versions:** the shell keeps the names Akiba imports; dropping one is a contract change. **Serving `web/dist`:** Akiba builds it; a module is
  delivered as a package holding manifest, server code, dependencies and `web/dist` (installer and package format planned).
- **Launcher:** `apps/api/src/launch.ts` as the `start` target is the right shape; wait for `packages/local-launch` (phase L4) before building it.
- **Standalone web app in Hina mode:** the shell page `/app/akiba` is enough; Akiba's Vite app need not work against `/m/akiba`.
- **Phone sign-in:** only `https` and loopback redirects today; custom app schemes for public clients with PKCE are planned (L6). Build nothing yet.
- **Jobs after sleep:** a schedule that falls due while Hina is stopped is lost today; on wake each missed schedule will run once (L2, planned).
  Hina suggests raising Akiba's 3-day alert limit (`FANOUT_MAX_AGE_MS`) to 14 days. **Not changed: it also changes standalone, so it needs the
  owner's decision.**
- **Import:** Hina runs it (it holds the database credentials and knows the signed-in user and workspace), not the launcher; Akiba's importer stays
  the engine. Refusing a second run or a non-empty target is right. A person who only used Sign in with Hina has a placeholder account with no
  shelf, so the import must pick the password account by its email and ask the person which one.
- **Also built in Hina:** module screens may load images from `s4.anilist.co` and `cdn.myanimelist.net`.

Questions as asked on 2026-12-19, kept for the record:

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

Local launch (from `docs/local-launch-plan.md`):

6. **Akiba's launcher.** Akiba has no Electron main. Is a new `apps/api/src/launch.ts` (the `start` target, which either imports `server.js`
   or reports the Hina address) and a change to DevDeck's start command the right shape?
7. **Standalone web app in `hina` mode.** Is it enough that the person uses the shell page `/app/akiba` (and Akiba's own Vite app is simply not
   started), or must the standalone web app also work against `/m/akiba` with a Hina token?
8. **Phone sign-in.** The Expo app cannot use an `https` or loopback redirect. Will Hina's client registry accept an app link or a custom
   scheme for public clients, or will the phone use another flow (device code, a pairing code from the shell)?
9. **Waking for jobs.** Akiba's inbox fan-out forgets episodes older than 3 days. Will Hina's scheduled wake run due jobs on wake (a
   catch-up), and is "once a day" enough? Akiba can raise the 3-day limit if the wake schedule is slower.
10. **Who calls the import, and with which ids.** Should the launcher run `pnpm hina:import` itself after the person agrees (it needs
    `--hina-user` and `--workspace` from the token), and should it be refused if Hina already holds shelf rows for that workspace?
