# Data Model

**Version:** 1.0 · **Date:** 2026-11-15 · PostgreSQL ≥ 15, managed by Prisma migrations. IDs are ULIDs/UUIDs. All timestamps are `timestamptz` UTC.

## 1. ER overview
```mermaid
erDiagram
  USER ||--o{ OAUTH_ACCOUNT : links
  USER ||--o{ REFRESH_TOKEN : has
  USER ||--o{ LIBRARY_ENTRY : owns
  USER ||--o{ EVENT : produces
  USER ||--o{ NOTIFICATION : receives
  USER ||--o| SHARE_LINK : may_have
  TITLE ||--o{ TITLE_EXTERNAL_ID : maps
  TITLE ||--o{ LIBRARY_ENTRY : referenced_by
  TITLE ||--o{ TITLE_RELATION : from
  TITLE ||--o{ AIRING_EPISODE : airs
  TITLE }o--o{ STUDIO : produced_by
  TITLE }o--o{ GENRE : tagged
  TITLE }o--o{ CHARACTER : features
  LIBRARY_ENTRY ||--o{ VIEWING_RUN : has
  LIBRARY_ENTRY ||--o{ EVENT : generates
  AIRING_EPISODE ||--o{ NOTIFICATION : triggers
```

## 2. Tables

### Identity and auth
**user**: `id`, `email` (citext, unique), `email_verified_at`, `password_hash` (nullable for OAuth-only), `display_name`, `title_language` (`romaji|english|native`), `time_zone`, `library_view` (`grid|list`), `alerts_enabled`, `show_adult` (default false: adult-rated titles hidden, Q-10), `created_at`, `deleted_at` (soft-delete during grace), `purge_after`.
**oauth_account**: `id`, `user_id`, `provider` (`google|apple`), `provider_user_id`, `created_at`; unique (`provider`, `provider_user_id`).
**refresh_token**: `id`, `user_id`, `family_id`, `token_hash` (unique), `expires_at`, `revoked_at`, `replaced_by_id`, `user_agent`, `created_at`.
**one_time_token**: `id`, `user_id`, `purpose` (`verify_email|reset_password`), `token_hash`, `sent_to` (the address the link was emailed to), `expires_at`, `used_at`.

### Catalog (shared, user-independent)
**episode_info**: `title_id`, `episode_number` (the key), `name`, `synopsis`, `fetched_at`. The name and synopsis of one episode, from Jikan, filled the first time an episode is asked for (see `GET /titles/:titleId/episodes/:episode`).

**title** (the Akiba ID): `id`, `kind` (`tv|movie|ova|ona|special|tv_short|music`), `title_romaji`, `title_english`, `title_native`, `synonyms[]`, `synopsis`, `cover_url`, `banner_url`, `format`, `status` (`finished|releasing|not_yet_released|cancelled|hiatus`), `episodes_total` (source), `duration_min`, `season`, `season_year`, `start_date`, `end_date`, `average_score`, `popularity`, `is_adult`, `franchise_id`, `crunchyroll_url` (the show's Crunchyroll page), `crunchyroll_episodes` (jsonb: episode number to watch URL, as far as AniList lists them), `source_updated_at`, `fetched_at`, `stale`.
**title_external_id**: `id`, `title_id`, `source` (`anilist|mal|kitsu`), `external_id`; unique (`source`,`external_id`).
**title_relation**: `from_title_id`, `to_title_id`, `relation_type` (`prequel|sequel|side_story|spin_off|parent_story|alternative|adaptation|summary|other`); PK of the three.
**franchise**: `id`, `name` (derived via connected components of `title_relation`; recomputed on relation changes), `season_count` (TV titles on the main line through the root: the prequel/sequel chain, either direction; null until counted). Titles are joined by `prequel`, `sequel`, `side_story`, `spin_off`, `parent_story`, `alternative` and `summary` (either direction); `other` and `adaptation` never join. A group of 2…120 titles is a franchise, named after its earliest-starting title; a larger group is re-split on the main line (prequel/sequel/parent story) only, and a piece still above 120 gets no franchise (`title.franchise_id` null). A title with no related titles has none either. Franchise IDs are kept as groups grow, merge (the larger keeps its ID) or split (the larger half keeps it); a franchise with no titles is deleted.
**studio**: `id`, `name`, `external_ids` (jsonb), `is_animation_studio`.
**title_studio**: (`title_id`, `studio_id`, `is_main`).
**genre**: `id`, `name`; **title_genre**: (`title_id`, `genre_id`). **tag** optional later.
**character**: `id`, `name`, `native_name`, `image_url`, `description` (plain text, spoilers removed, ≤ 2000 characters), `external_ids`; **title_character**: (`title_id`, `character_id`, `role`); **voice_actor**: `id`, `name`, `native_name`, `image_url`, `external_ids`; **character_voice_actor**: (`character_id`, `voice_actor_id`, `language`). A character and a voice actor are each one row per AniList ID (unique expression index on `external_ids ->> 'anilist'`, in migration SQL), however many titles they appear in. Only AniList supplies casts (Jikan's detail has none); a refresh through Jikan leaves the stored cast alone.
**airing_episode**: `id`, `title_id`, `episode_number`, `airs_at`, `source`, `aired_processed_at`; unique (`title_id`,`episode_number`).
**mapping_conflict**: `id`, `source_a`, `id_a`, `source_b`, `id_b`, `reason`, `resolved_at`.
**mapping_override**: manual wins; (`source`, `external_id`, `title_id`).
**mapping_dataset_entry**: `id`, `anilist_id`, `mal_id`, `kitsu_id` (each unique, nullable; at least two non-null), `imported_at`. One row of the community ID-mapping dataset, imported weekly (T9); read when a title is first resolved.

### User data
**library_entry**: `id`, `user_id`, `title_id`, `status` (`watching|completed|planned|on_hold|dropped`), `progress` (int ≥ 0), `episodes_total_override` (nullable int ≥ 1), `rating` (nullable smallint 1–10), `review` (text, nullable), `is_favorite`, `alerts_enabled` (nullable override of user setting), `home_rank` (nullable smallint 0–11: the show's place on Home's arrangeable tickets, 0 = the featured ticket, null = not pinned; a user's pins are kept 0..n-1 by the service, only Watching entries hold one, at most 12 per user; pinning does not touch `updated_at`), `notes`, `started_at`, `completed_at`, `added_at`, `updated_at`; **unique (`user_id`,`title_id`)**.
**viewing_run**: `id`, `entry_id`, `run_number` (1,2,…), `started_at`, `finished_at`, `rating` (nullable), `progress_at_end`; unique (`entry_id`,`run_number`). The *current* run is the one with `finished_at IS NULL`. `library_entry.progress` mirrors the current run's progress.
**event** (append-only): `id`, `seq` (database sequence: write order, the tie-break for events with equal `occurred_at`), `user_id`, `entry_id`, `title_id`, `run_id` (nullable), `type`, `payload` (jsonb), `occurred_at`, `created_at`.
**notification**: `id`, `user_id`, `kind` (`episode_aired`), `title_id`, `episode_id`, `created_at`, `read_at`; **unique (`user_id`,`episode_id`)**.
**share_link**: `id`, `user_id` (unique), `token_hash` (unique), `scope` (jsonb: statuses[], show_ratings, show_reviews), `created_at`, `revoked_at`.
**import_job**: `id`, `user_id` (cascade on delete), `source` (`akiba_json|akiba_csv|myanimelist_xml|anilist_xml`), `policy` (`keep_mine|newer_wins|overwrite`), `status` (`running|done`), `total`, `added`, `updated`, `skipped`, `not_found`, `failed` (counters; CHECK `>= 0`), `warnings` (text[]), `created_at`, `finished_at`.
**import_item**: one row for every title of an import that could not be matched locally. `id`, `job_id` (cascade), `user_id`, `position` (row in the file, `>= 1`), `name`, `anilist_id` / `mal_id` / `kitsu_id` (nullable), `state` (`pending|added|updated|skipped|not_found|failed`), `reason`, `row` (jsonb: the validated row, so it can be applied once the title is known), `attempts` (CHECK `>= 0`), `last_attempt_at`. Looked up in batches by the `import-resolve` job; the job is `done` when no item is `pending`. Rows with no usable ID are counted `not_found` straight away; a title a file lists twice is imported once and the repeat is `skipped`.

### AI (optional features; proposed addendum)
**ai_consent**: `user_id` (PK), `recommendations` (bool, default false), `assistant` (bool, default false), `policy_version`, `consented_at`, `updated_at`. Deleted with the user.
**ai_usage**: (`user_id`, `day` UTC date) PK, `requests`, `input_tokens`, `output_tokens`; check: all counts ≥ 0. Incremented atomically (`INSERT … ON CONFLICT … WHERE used < limit`) so parallel calls cannot pass the daily cap.
**ai_recommendation_cache**: (`user_id`, `kind`, `input_hash`) PK, `payload` (jsonb: validated ranking and reasons), `model`, `generated_at`, `expires_at` (index). The hash covers the exact prompt, so a meaningful library change misses the cache. Rows are deleted when consent is revoked.
**ai_dismissal**: (`user_id`, `title_id`) PK, `created_at`; "not interested" in a pick.
**ai_conversation**: `id`, `user_id`, `title` (the first message, clipped), `created_at`, `updated_at` (index with `user_id`). Deleted with the user, and 30 days after `updated_at` by the `ai-retention` job. Turning the assistant off deletes the user’s rows.
**ai_message**: `id`, `conversation_id`, `role` (`user` | `assistant`, check), `content`, `meta` (jsonb: card title ids, tools used, model, whether the model wrote text), `created_at`. Cascades with the conversation. Never holds reviews or notes.
**ai_action**: the ledger of assistant proposals. `id`, `user_id`, `conversation_id`, `message_id`, `status` (`proposed` | `confirmed` | `cancelled` | `expired` | `undone` | `failed`, check), `steps` (jsonb, validated arguments and the sentence shown to the user), `outcome` (jsonb: per step, the entry’s state before and after and what happened), `created_at`, `expires_at` (1 hour after creation, index), `confirmed_at`, `resolved_at`, `undone_at`. Confirm claims a row atomically (`UPDATE … WHERE status = 'proposed' AND expires_at > now()`); undo is allowed for 24 hours after `confirmed_at`.

## 3. Event types and payloads
| `type` | Payload |
|---|---|
| `entry_added` | `{status}` |
| `status_changed` | `{from, to}` |
| `progress_changed` | `{from, to, run}` (one event per change; bulk set records the range) |
| `run_started` | `{run_number}` |
| `run_completed` | `{run_number}` |
| `rated` | `{from, to}` |
| `reviewed` | `{length}` (text lives on the entry; edits tracked by timestamp only) |
| `favorited` / `unfavorited` | `{}` |
| `total_overridden` / `total_override_cleared` | `{from, to}` |
| `entry_removed` | `{}` |
Rules: events are never updated or deleted (except by account purge). A correction is a new event. `entry_id` may point to a removed entry (kept as a tombstone with `status = removed` via soft-delete flag `removed_at`) so history stays intact.

## 4. Invariants and constraints
1. `UNIQUE(user_id, title_id)` on `library_entry` (FR-LIB-006).
2. `progress >= 0`; effective total = `COALESCE(episodes_total_override, title.episodes_total)`; when total is known, `progress <= total` (FR-TRK-007) — enforced in service plus a DB check where total is stored on the entry.
3. At most one open run per entry (partial unique index on `viewing_run(entry_id) WHERE finished_at IS NULL`).
4. `notification` unique per (`user_id`,`episode_id`) → idempotent fan-out.
5. One active share link per user (`share_link.user_id` unique; revoke = set `revoked_at`, regenerate = replace token).
6. Every state change on `library_entry` and its `event` insert happen in **one transaction**.
7. Every `library_entry.title_id` and `event.title_id` reference an Akiba ID — never an external ID.

## 5. Indexes (initial)
`library_entry(user_id, status, updated_at desc)` · `library_entry(user_id, title_id)` unique · `event(user_id, occurred_at desc)` · `event(entry_id, occurred_at)` · `notification(user_id, read_at, created_at desc)` · `title(season_year, season)` · `title using gin(search tsvector)` (local search over cached titles; remote search via source) · `airing_episode(airs_at)` · `title_external_id(source, external_id)` unique.

## 6. Data lifecycle
- **Catalog data** is cached from sources; `fetched_at` drives refresh; never user-owned.
- **Import** (Settings → Import a list): reads Akiba's own JSON/CSV, MyAnimeList's XML and AniList's partial XML (doc 07 §6). Imported entries are ordinary `library_entry` / `viewing_run` / `event` rows (the event log is append-only, so an import adds events; it never rewrites them). `import_job` and `import_item` are removed with the account.
- **Export** (JSON): `{ user, settings, entries[], runs[], events[], favorites[] }` plus CSV of entries. Titles are exported with external IDs so data survives a source/ID change.
- **Deletion:** `deleted_at` set → 14-day grace (Q-09) → hard delete of user, entries, runs, events, notifications, share link, tokens.
- **Retention:** expired tokens purged daily; stale catalog rows kept.

## 7. Migrations
Prisma migrations committed to the repo; destructive migrations require an explicit note in the PR; seed script loads genres and a small development catalog.
