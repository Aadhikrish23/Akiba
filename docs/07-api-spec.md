# API Specification (v1)

**Version:** 1.0 · **Date:** 2026-11-15 · Base path `/v1` · JSON over HTTPS · Authoritative schemas live in `packages/shared` (Zod); an OpenAPI document is generated from them.

## 1. Conventions
- **Auth:** `Authorization: Bearer <access_token>` (web also uses the refresh cookie on `/auth/refresh`). Public exceptions are marked 🔓.
- **IDs:** Akiba IDs only (`titleId`); never external IDs in paths.
- **Pagination:** cursor-based: `?limit=24&cursor=…` → `{ data: [...], nextCursor: string|null }` (limit 1–100).
- **Errors:** RFC 9457 problem details:
  `{ "type": "…/errors/validation", "title": "Validation failed", "status": 422, "code": "VALIDATION_ERROR", "detail": "…", "errors": [{"path":"progress","message":"…"}], "requestId": "…" }`
- **Status codes:** 200/201/204; 400 malformed; 401 unauthenticated; 403 forbidden; 404 not found (also for other users' resources); 409 conflict; 422 validation; 429 rate limited (`Retry-After`); 502/503 upstream unavailable.
- **Idempotency:** `Idempotency-Key` header accepted on `POST /library` and progress writes.
- **Stale data:** catalog responses include `meta: { stale: boolean, source: "anilist"|"jikan"|"cache" }`.
- **Rate limits (starting values, tunable):** auth endpoints 10/min/IP; writes 120/min/user; reads 600/min/user.

## 2. Auth 🔓
| Method & path | Purpose |
|---|---|
| `POST /auth/register` | `{email,password,displayName}` → 201, verification email sent |
| `POST /auth/login` | `{email,password}` → `{accessToken, user}` + refresh cookie / `refreshToken` for mobile (`X-Client: mobile`) |
| `POST /auth/oauth/google` · `/apple` | `{idToken, nonce}` (mobile) or code+PKCE (web) → tokens |
| `POST /auth/refresh` | Rotates refresh token; returns new access token |
| `POST /auth/logout` | Revokes current refresh token family |
| `POST /auth/logout-all` | Revokes all families for the user |
| `POST /auth/verify-email` | `{token}` → 200 `{status:"verified"}`; any unusable token → 400 `INVALID_TOKEN` |
| `POST /auth/verify-email/resend` | Authenticated; sends a new link to the caller's own address → always 202 `{status:"accepted"}` |
| `POST /auth/password/forgot` · `/reset` | Forgot `{email}`: always 202 `{status:"accepted"}` (no user enumeration). Reset `{token,newPassword}` → 200 `{status:"password_reset"}`, all sessions revoked; any unusable token → 400 `INVALID_TOKEN` |
| `POST /auth/password/change` | Authenticated; `{currentPassword,newPassword}` → 204, other sessions revoked; wrong current password → 403 `REAUTHENTICATION_FAILED` |
| `POST /auth/oauth/link` · `DELETE /auth/oauth/:provider` | Link/unlink provider (authenticated) |

## 3. Discover (authenticated)
| Method & path | Purpose |
|---|---|
| `GET /titles/search?q=&format=&limit=&cursor=` | Text search. Every card (here and everywhere) carries `crunchyrollUrl` (the show's Crunchyroll page or null) and `franchise`: `null`, or `{ id, size, seasons, titleRomaji, titleEnglish, titleNative }` for a title in a franchise of two or more (`size` titles, `seasons` of them on the main line, the names being the earliest title's). A list page from AniList also brings how its titles relate; the links whose far end is already stored are saved and franchises follow, so the seasons of one show are grouped from the first search |
| `GET /titles/browse?genre=&genre=&season=&year=&format=&status=&sort=popularity|score|start_date&limit=&cursor=` | Filtered browse. `genre` may repeat (`genre=Action&genre=Comedy`, at most 5, each trimmed, repeats that differ only in case count once): every genre must match, and a single `genre` works as before. AniList is sent `genre_in` (and `tag_in` for the adult tag-genres), Jikan a comma-separated list of genre ids; the local fallback needs all. `tag` and `order` are not offered: the sources only sort descending and tags are post-MVP |
| `GET /seasons/current` · `GET /seasons/:year/:season` | Seasonal chart (accepts one `genre`, `format`, `sort`, `limit`, `cursor`; the answer adds `season` and `seasonYear`) |
| `GET /titles/:titleId` | Title detail incl. user's `libraryStatus`; `meta` says whether it is stale; 404 for an unknown or adult title; 503 `SOURCES_UNAVAILABLE` if it was never fetched and no source answers |
| `GET /titles/:titleId/relations` | Related titles grouped by relation type |
| `GET /franchises/:franchiseId` | `{data:{id,name,titles[],relations[],totals},meta}`: every visible title, oldest first (unknown dates last), each a card with `startDate` and the caller's `libraryStatus`/`libraryEntryId`; `relations` are the `{fromTitleId,toTitleId,relationType}` edges between those titles; each title also carries `entry` (`{progress,total}` or null) for the caller; `totals` = `{titles,inLibrary,completed}` for the caller. A title detail carries its `franchiseId` (null when it has none) |
| `GET /titles/:titleId/characters` | `{data:[{id,name,nativeName,imageUrl,role,voiceActors:[{id,name,nativeName,imageUrl,language}]}],meta}`, main characters first. Refreshes the title's detail when it is old; a title whose cast is empty is looked at again at most hourly |
| `GET /studios/:studioId` · `GET /studios/:studioId/titles?limit=&cursor=` | `{data:{id,name,isAnimationStudio,titleCount}}`, and the studio's works as an ordinary title list, most popular first (unknown popularity last). Only works Akiba has seen are listed: a studio fills in as titles are opened |
| `GET /characters/:characterId` | `{data:{id,name,nativeName,imageUrl,description,voiceActors[],appearances:[{role,title:card}]}}`, main roles first, at most 50 |
| `GET /genres` | Genre list for the caller. `Hentai` is never in it. The adult genres (`Ecchi`, `Harem`, `Reverse Harem`, `Nudity`, `Gore`, `Erotica`) are in it only for a user with `showAdult` on, and then always. Harem, Reverse Harem, Nudity and Gore are AniList tags: a title keeps them beside its genres once the tag's rank is 50 or more, and `browse?genre=Harem` asks AniList with `tag`. Titles carrying the `Hentai` genre are never listed, in any setting |
| `GET /titles/:titleId/episodes/:episode` | `{ data: { episode, name, synopsis } }` for one episode, both texts nullable. Fetched by MyAnimeList id the first time, from Kitsu and, where Kitsu has nothing or cannot be reached, from Jikan, and kept in `episode_info`; a source with nothing for it, or none reachable, answers empty (not an error), and an empty answer is asked again after a day. The answer comes within 4 seconds: a slower lookup finishes in the background and is there next time. 404 for an unknown or hidden title; 422 for an episode number outside 1–10000 |

Franchise, studio and character pages read Akiba's own copy (`meta: {stale:false, source:"cache"}`), hide adult-rated titles unless the user opted in, and answer 404 for an unknown or malformed ID or when nothing visible is left (an adult-only franchise, studio or character is not discoverable by ID).

All discover endpoints return `meta: { stale, source }` (`anilist` | `jikan` | `cache`). Lists are `{ data, nextCursor, meta }`; the cursor is opaque and keeps its page size. Nothing outside the sources' own URLs carries an external ID: only Akiba IDs.

## 4. Library, tracking, remember
| Method & path | Purpose |
|---|---|
| `GET /library?status=&format=&genre=&minRating=&year=&q=&sort=updated|title|rating|progress|start_date|home&order=&limit=&cursor=` | List entries (`q` matches any part of a title; `start_date` is when the user started; default sort is recently updated; `home` is Home's own order: pinned entries by `homeRank`, then the rest by recent activity, and is not offered on the Library screens). Every entry carries `homeRank` (`null` = not pinned) |
| `POST /library` | `{titleId,status}` → 201 with the entry and run 1; 409 `ALREADY_IN_LIBRARY` (carries `entryId`) if it is on the shelf. A title removed earlier is revived as a new run |
| `GET /library/:entryId` | Entry with runs |
| `PATCH /library/:entryId` | `{status?, rating?, review?, isFavorite?, alertsEnabled?, notes?, homeRank?}`. `homeRank` 0–11 pins the entry at that place on Home (0 = the featured ticket; the pins from there on move down one, a rank past the end lands last, a 13th pin drops the last off), `null` unpins; the other pins are renumbered so ranks stay 0..n-1. 422 for a show that is not Watching (judged by the status after this request) and for a rank outside 0–11. Pinning is not activity: `updatedAt` does not move. An entry that stops Watching or is removed leaves the board and the gap closes |
| `PUT /library/home-order` | `{ entryIds: [...] }` (at most 12, no repeats, all your Watching entries): saves Home's whole arrangement in one request. The listed entries take ranks 0..n-1 in this order, every other entry is unpinned. Answers `{ data: { entryIds } }`. 404 for an entry that is not yours or not on your shelf (indistinguishable), 422 for a repeat, more than 12 or a show that is not Watching. This is what the Home screen sends after a drag or "Make featured" |
| `DELETE /library/:entryId` | Remove (tombstone: the entry and its events are kept) → 204 |
| `POST /library/:entryId/progress` | `{ delta: 1 }` (or `-1`) or `{ set: 12 }` → `{ data: entry, suggestComplete }`. 422 `PROGRESS_EXCEEDS_TOTAL` (with `total`) past a known total; 422 `PROGRESS_EXCEEDS_AIRED` (with `aired`) past what has aired, whether or not the total is known, when the show's airing times are known (entries carry `episodesAired`; a 20-episode season with 8 aired stops at 8); 409 `ENTRY_COMPLETED` on a completed entry; the first episode moves Planned to Watching |
| `PUT /library/:entryId/episodes-total` | `{ total: 24 }` override · `DELETE` clears it. 422 `TOTAL_BELOW_PROGRESS` if it would drop below the episodes watched (refused, never clamped) |
| `POST /library/:entryId/runs` | Start a rewatch (entry must be Completed, else 409 `NOT_COMPLETED`) → 201 with run N+1 open; earlier runs unchanged |
| `GET /history?type=&titleId=&from=&to=&limit=&cursor=` | Event timeline, newest first (`type` may list several, comma separated; `from` inclusive, `to` exclusive; keyset cursor). Events have no write routes: they are append-only |
| `GET /stats` | Aggregates (later) |
| `GET /library/favorites` | Favorite entries |
| `GET /library/schedule?from=&to=` | Episodes of your Watching and Planned titles airing in `[from, to)` (ISO UTC, at most 43 days: a month grid): `{ data: [{ entryId, title, entryStatus, episode, airsAt, progress, watched }], onBreak: [{ entryId, title, entryStatus }] }`. `data` holds only the air times the source announced (the airing sync stores AniList's schedule about twelve weeks ahead); nothing is projected, so a show on a break, or past the end of the announced schedule, has no slots. `onBreak` lists your Watching and Planned titles that are still `releasing` with no upcoming episode on record (and whose last episode is not already on record), whatever the window: the clients say "On a break · next episode date not announced". 422 on a bad window |

## 5. Inbox
| Method & path | Purpose |
|---|---|
| `GET /inbox?unread=&limit=&cursor=` | `{data:[{id,kind:"episode_aired",createdAt,readAt,episode:{number,airsAt},title:card}],nextCursor}`, newest first (keyset cursor that keeps its size; `limit` 1–100, default 30). `unread=true` lists only unread. `title` is a card with the caller's own `libraryStatus` |
| `GET /inbox/unread-count` | `{data:{count}}`, the badge |
| `POST /inbox/:id/read` | 200 with the notification; asking again keeps the first `readAt`. `POST /inbox/read-all` → `{data:{updated}}` |
| `DELETE /inbox/:id` | 204; the notification is not made again (its episode is already handled) |

Another user's notification, an unknown ID and a malformed ID all answer the same 404. Notifications for adult-rated titles are hidden (list, count, actions) unless the user opted in (Q-10). Alerts can be off for the whole account (`alertsEnabled` in `PATCH /me`) or for one entry (`alertsEnabled` in `PATCH /library/:entryId`; the entry's setting wins, `null` follows the account). There is no push and no email (FR-NOTE-005).

## 6. Account, export, sharing
| Method & path | Purpose |
|---|---|
| `GET /me` · `PATCH /me` | Profile and settings: `displayName`, `titleLanguage`, `timeZone`, `libraryView`, `alertsEnabled`, `showAdult` (adult-rated titles, off by default: Q-10) |
| `POST /me/export` | Returns the export file (JSON, `exportVersion` 1: entries with runs, events, favourites, titles with their external IDs) · `?format=csv` for a library spreadsheet (cells that could run as formulas are neutralised) |
| `POST /me/import/preview?source=` | Reads an uploaded list and says what an import would do. `source` is `akiba` (the JSON or CSV export; the content tells them apart), `myanimelist` (XML, also `.xml.gz`) or `anilist` (its partial XML export, read as MyAnimeList's with a warning that scores follow the user's AniList scoring system and are **not** rescaled). The file is the **raw request body** (any content type, up to 5 MB, 5,000 titles; larger is `413 IMPORT_FILE_TOO_LARGE` / `422 IMPORT_TOO_MANY_ROWS`). Local matching only, no network and nothing saved: `{ source, format, counts: { total, willAdd, toLookUp, alreadyHave, notFound }, wouldChange: { keep_mine, newer_wins, overwrite }, warnings[], problems[] }` |
| `POST /me/import?source=&policy=` | Same body. `policy` (default `keep_mine`) settles a title already on the shelf: `keep_mine` leaves it, `newer_wins` changes it only when the file's update is later, `overwrite` takes the file's status, score, progress and dates. Titles Akiba knows are written in one transaction (a revived tombstone gets a new run; a re-import changes nothing) with their real start and finish dates; the rest are queued in `import_item` and looked up by the `import-resolve` job. `202` with the job: `{ id, source, policy, status: running|done, total, added, updated, skipped, notFound, failed, pending, warnings[], createdAt, finishedAt }`. One running import per user (`409 IMPORT_IN_PROGRESS`); 30 uploads per hour per user |
| `GET /me/import` · `GET /me/import/:id` · `GET /me/import/:id/report.csv` | The newest five imports (newest first); one import's progress (polled until `status` is `done`); the titles that were not found or failed, as a CSV (`position,title,anilist_id,mal_id,kitsu_id,result,reason`, formula-safe). Another user's import is a `404` |

Import files are never trusted: a `DOCTYPE`/`ENTITY` is refused, the unpacked size and the number of entries are capped, every field is validated, imported text is only ever stored as text, and every row it creates belongs to the signed-in user. A wrong kind of file is `422 IMPORT_FILE_INVALID` with a sentence that never quotes the file.
| `DELETE /me` | `{ password }` → 202. Ends every session and schedules erasure after 14 days. **Restore** is `POST /auth/restore` `{ email, password }` (public: a deleted account cannot sign in), same throttling and one uniform error as login |
| `GET /me/share` · `PUT /me/share` · `DELETE /me/share` | Status (never the token), create/regenerate with `{ scope: { statuses, showRatings, showReviews } }` (needs a verified email; the response is the only one that carries the token), revoke (idempotent). The old link stops working the moment it is replaced or revoked |
| `GET /shared/:token` 🔓 | Read-only public list per scope: `{ owner: { displayName }, scope, data, nextCursor }`. 60/min per IP; every bad token is the same 404; `noindex`, `no-referrer`, `no-store`; adult titles and removed entries are left out; ratings and reviews are absent unless the scope shows them |

## 6a. AI features (authenticated; proposed addendum, see [PRD §12](03-prd.md))
| Method & path | Purpose |
|---|---|
| `GET /me/ai-consent` · `PUT /me/ai-consent` | The caller's per-feature choices (all off until they opt in), the accepted policy version, the current policy text and version, and whether this server has a model provider at all. `PUT` takes `{ recommendations, assistant?, policyVersion }` for the version the user was shown (the policy text is version 2 since the assistant) (a stale version gets 409); turning a feature off deletes the saved AI text for it |
| `GET /ai/status` | `{ available, recommendations, assistant, quota: { limit, used, resetsAt } }`: whether model-written text can run for this user now and how much of today's allowance is left (resets 00:00 UTC) |
| `GET /ai/recommendations?limit=&format=&status=&genre=` | "For you", optionally narrowed by the Discover filters (`genre` repeated up to 5, all must match; same values as browse): `{ data: [{ title, reason, source: engine|ai }], meta: { state, aiWritten, aiUnavailable, generatedAt } }`. `limit` 1 to 24, default 12. Works with no consent and no provider (`source: engine`). 30/min per user |
| `POST /ai/recommendations/dismiss` · `DELETE /ai/recommendations/dismiss/:titleId` | "Not interested" `{ titleId }` (204, idempotent) and its undo |
| `POST /ai/chat` | One assistant turn: `{ message (1 to 1000 chars), conversationId? }` gives `{ data: { conversationId, userMessage, message, notice } }`. A message carries `cards` (catalog rows), `actions` (proposals) and `aiWritten`. `notice` is `not_configured` or `no_consent` when the answer did not come from a model (then no conversation is created). 429 `AI_QUOTA_EXCEEDED` when today’s allowance is spent. 20/min per user. Plain JSON, no streaming. Never changes the library: changes come back as proposals |
| `POST /ai/report` | "Report this": `{ messageId, note? }` (204). Sends that reply and the question before it to the operator's error tracker (Sentry, when `SENTRY_DSN` is set; otherwise nothing is sent). Another user's message id is a 404 |
| `GET /ai/conversations` | The caller’s 30 most recent chats `{ data: [{ id, title, updatedAt }] }` |
| `GET /ai/conversations/:id` · `DELETE /ai/conversations/:id` | The messages of one chat (with their proposals as they are now); delete it with its undo history (204). Another user’s id is a 404 |
| `POST /ai/actions/:id/confirm` | The only way a proposal is applied: runs each step through the library service and returns the action `{ id, status, steps[{ tool, title, description, outcome, note }], expiresAt, undoableUntil }`. 409 `AI_ACTION_NOT_PENDING` if it was already answered or has expired. Steps that no longer apply (title removed, progress already further) are reported per step, never forced |
| `POST /ai/actions/:id/cancel` | Cancel a proposal; nothing changes. Same 409 rule |
| `POST /ai/actions/:id/undo` | Within 24 hours of confirming: compensate each applied step in reverse. 409 `AI_UNDO_EXPIRED` after that, 409 `AI_UNDO_CONFLICT` if a title was changed after the action (it is left as it is) |

Model features answer **429** (`Daily AI limit reached`) when the daily allowance is spent; "For you" instead falls back to code-built reasons and reports `aiUnavailable: quota`.

## 7. Operations
`GET /health` (liveness) · `GET /ready` (DB + source-adapter status).

## 8. Example
```http
POST /v1/library/01J…/progress
Authorization: Bearer …
Content-Type: application/json

{ "delta": 1 }
```
```json
{
  "id": "01J…", "titleId": "01H…", "status": "watching", "progress": 17,
  "effectiveTotal": 28, "totalOverridden": false, "suggestComplete": false,
  "updatedAt": "2026-11-15T12:00:00Z"
}
```

## 9. Versioning and compatibility
Breaking changes → new prefix (`/v2`). Additive fields are non-breaking; clients must ignore unknown fields. Mobile clients send `X-Client: mobile/<version>`; the API may return `426` with a minimum supported version.
