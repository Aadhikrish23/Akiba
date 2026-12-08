# Product Requirements Document (PRD)

**Product:** Akiba (秋葉) · **Version:** 1.0 · **Date:** 2026-11-15 · **Owner:** Product owner · **Builder:** Claude
Aligned to: [Vision v1.0](01-vision.md), [Decisions](02-decisions.md)

## 1. Problem statement
Anime fans keep their history scattered across spreadsheets, notes, streaming-service lists and big databases that feel impersonal. They lack one place that makes discovery easy, tracks what they are watching accurately, and preserves their personal history over years — while keeping the data theirs.

## 2. Goals and non-goals
**Goals**
1. Make finding the next anime effortless (search, browse, seasonal charts, related titles).
2. Make keeping a library and tracking episodes take seconds, not minutes.
3. Preserve a durable personal record: ratings, reviews, favorites and a true timeline including rewatches.
4. Let users explore franchises, studios and characters.
5. Give users ownership: private by default, complete export.

**Non-goals** (Vision §9): streaming, video hosting, social network, manga reading, production tooling.
**Also out of MVP:** recommendation engine, list import, push/email notifications, deployment (see Decisions §2).

## 3. Users
| Persona | Description | Key needs |
|---|---|---|
| **Primary — the Collector** (the product owner first) | Watches regularly, keeps a long-term list, cares about ratings and history. | Fast +1 tracking, reliable library, export, a timeline. |
| **Seasonal Watcher** | Follows several airing shows each season. | Seasonal chart, "what aired", inbox alerts. |
| **Explorer** | Chases franchises, studios, directors' work. | Relations, watch order, studio and character pages. |

Product begins personal-use, designed for a broader audience (multi-user from day one, with accounts).

## 4. Product pillars → capabilities
| Pillar | MVP capabilities |
|---|---|
| Discover | Search; browse by genre/season/year/format/popularity; related titles |
| Collect | Library with statuses (Watching, Completed, Planned, Dropped, On hold); grid & list views |
| Track | Episode progress (+1, set N), manual episode-total override, airing info, Inbox alerts for new episodes |
| Remember | Ratings, reviews, favorites, viewing history timeline with rewatches |
| Explore | Franchise/relations view, studio pages, character pages, seasons/movies/related works |

## 5. Scope and phasing
**MVP = M1–M6** (web, then mobile). **Desktop (M7)** ships after MVP. Details in [Roadmap](10-roadmap.md).

| Release | Contents |
|---|---|
| v0.1 (web) | Accounts, search/browse, library, progress, ratings/reviews/favorites, history, export, share link |
| v0.2 (web) | Franchise/relations, studios, characters, seasonal chart |
| v0.3 (web) | Airing inbox |
| v0.4 (mobile) | Expo app with the same core loop |
| v0.5 (desktop) | Electron wrapper |
| Post-MVP | Recommendations, MAL/AniList import, push/email, deployment hardening |

## 5.1 Media scope
Anime TV, movies, OVA, ONA, specials, franchise entries. Live-action, general cinema, non-anime documentaries are excluded; non-anime items returned by a source are filtered out (FR-DISC-009).

## 6. User stories and acceptance criteria

### Accounts
- **US-01** As a visitor I can sign up and log in with email or Google/Apple so my library follows me across devices.
  *AC:* Sign-up, login, logout, password reset work; Google and Apple sign-in create or link an account; sessions persist across app restarts.
- **US-02** As a user I can export all my data and delete my account.
  *AC:* Export yields JSON and CSV containing library, ratings, reviews, favorites and events; deletion removes personal data after the grace period.

### Discover
- **US-03** As a user I can search titles and see results quickly with cover, format, year and status.
  *AC:* Typing returns results; selecting opens the title page; no live-action results.
- **US-04** As a user I can browse by genre, season/year, format and popularity.
  *AC:* Filters combine; results paginate; current season is one click away.
- **US-05** As a user I see related titles on a title page.

### Collect & Track
- **US-06** As a user I can add a title to my library with a status.
- **US-07** As a user I can move a title between statuses and remove it.
- **US-08** As a user I can mark +1 episode in one tap from home, library or title page.
  *AC:* Progress updates immediately; reaching the last episode offers "mark completed".
- **US-09** As a user I can correct a title's episode total when the source is wrong.
  *AC:* Override persists, is shown as overridden and can be reset to source value.
- **US-10** As a user I can switch the library between poster grid and compact list.

### Remember
- **US-11** As a user I can rate a title (1–10), write a private review and mark favorites.
- **US-12** As a user I can see a timeline of my activity and rewatch a completed title as a new Run.
  *AC:* Rewatch preserves previous Run and its dates.
- **US-13** As a user I can create/revoke a read-only share link for my list.

### Explore
- **US-14** As a user I can view a franchise graph/list (prequel, sequel, side story, etc.) with my status on each entry.
- **US-15** As a user I can open studio and character pages and see their works.

### Notifications
- **US-16** As a user I get an Inbox item when a new episode of a title I'm watching airs.
  *AC:* One item per episode; mark read; items link to the title.

## 7. UX principles
Poster-forward, calm, fast. "Shelf" direction (see [UX design](08-ux-design.md)): paper/ink palette with a single vermilion accent, serif titles, tabular numerals. No generic AI-style UI (gradient-heavy hero, glass cards, shadow stacks, emoji icons).

## 8. Success metrics (privacy-first, own-DB counts)
| Vision criterion | Metric | Target (first 90 days after v0.3) |
|---|---|---|
| Discovery usefulness | % of searches leading to a title view or add | ≥ 60% |
| Library-management efficiency | Median taps to log an episode | ≤ 2 |
| Tracking accuracy | Reported progress/episode-count corrections per 100 entries | ≤ 3 |
| Collection reliability | Data-loss incidents; export success rate | 0; 100% |
| Long-term engagement | Weekly active users / registered users (owner-led cohort) | ≥ 40% |

Targets are provisional until real usage exists; revisit after v0.3.

## 9. Dependencies and constraints
- AniList API availability and terms (non-commercial use) — see [Risks](12-risks.md).
- ID mapping quality between sources.
- Free/non-commercial status is a precondition of using the sources.
- Hosting deferred: all environments run locally until the deployment phase.

## 10. Release criteria (MVP)
All v0.1–v0.4 acceptance criteria pass; NFR targets in the [SRS](04-srs.md) met; security checklist in [doc 09](09-security-privacy.md) passed; owner signs off each milestone.

## 11. Open items
See [Decisions §4](02-decisions.md). Recommendation engine design is a separate PRD addendum before post-MVP work.

## 12. Addendum: AI features (recommendations and assistant, proposed; owner approval pending)
Source: [plans/ai-modules.md](plans/ai-modules.md). Everything here is optional: with no AI configured, or with no consent, Akiba behaves as before and the "For you" picks still work.
| ID | Requirement |
|---|---|
| FR-AI-001 | The server builds a taste profile from the user's own list by code (statuses, ratings, favourites, genres; tags are not stored, so genres only). |
| FR-AI-002 | "For you" candidates are real catalog titles that are not on the user's shelf, not dismissed, and respect the adult setting. Each card carries a reason built from the user's data. |
| FR-AI-003 | The picks work without consent and without a model call; the UI does not mention AI when the reasons come from code. |
| FR-AI-004 | Sending list data to the model provider needs the user's explicit, per-feature consent, recorded against a versioned policy text. A consent given to an older version no longer counts. |
| FR-AI-005 | Turning consent off stops sending at once and deletes the saved AI-written text for that user. |
| FR-AI-006 | The model may only re-rank and rephrase the candidate IDs the server gave it. Output is validated strictly; an unknown or repeated ID, or an over-long reason, rejects the answer and the code-built reasons are used. Cards are always rendered from catalog rows. |
| FR-AI-007 | Reasons written by the model are marked "AI-written" wherever they appear. |
| FR-AI-008 | Model calls have a daily per-user limit; when it is used up the picks continue with code-built reasons and the status endpoint says when the count resets. |
| FR-AI-009 | A user can dismiss a pick ("not interested"); the dismissal persists and can be undone. |
| FR-AI-010 | Untrusted text (titles, genres) reaches the model only inside escaped `<data>` blocks, within a size budget, by local ids; never email, name, reviews, notes or credentials. |
| FR-AI-011 | The assistant is a chat that answers questions about the user’s own list (search, my library, title details, airing next, recommendations, stats, "what to watch tonight"). It is a separate consent feature (`assistant`), off until the user turns it on in Settings. With no provider, or no consent, it says so plainly and sends nothing. |
| FR-AI-012 | One model call per turn, low temperature, plain request and response (no streaming; streaming is future work). The model answers with a JSON `{ say, calls }` drawn from a closed tool set; the answer is validated strictly, gets one repair attempt, and otherwise the user sees "I did not understand" with examples. Nothing unvalidated is ever executed. |
| FR-AI-013 | The model names titles by short local ids from the prompt or by the user’s own words; the server resolves them (shelf, then local search, then the sources). The model never supplies a database id, and every card in a reply is rendered from catalog rows. |
| FR-AI-014 | Changes (add to library, set status, set progress, set rating, set alerts, remove) are proposals only, stored in a persistent ledger (`ai_action`). A request for several changes becomes one proposal. Progress is capped to the aired or total episodes. |
| FR-AI-015 | Only the Confirm button (`POST /ai/actions/:id/confirm`) applies a proposal, through the same library service as manual edits, so history, inbox and alerts behave the same. Chat text such as "yes" never confirms anything. A proposal lapses after 1 hour; Cancel is always available. |
| FR-AI-016 | A confirmed change can be undone for 24 hours by compensating changes. If a title was changed again since, that title is left as it is and Undo says why. The undo state survives restarts (it is in the database). |
| FR-AI-017 | The daily per-user allowance (FR-AI-008) also covers chat. When it is spent the chat answers 429 `AI_QUOTA_EXCEEDED` and stores nothing; a call that fails at the provider is not charged. |
| FR-AI-018 | Titles and the user’s words reach the model only inside escaped `<data>` blocks. The adult setting is respected (adult titles are not shown or proposed unless the user allows them). Reviews and notes are never read. AI-written text is labelled. |
| FR-AI-019 | Chats are kept 30 days after the last message (daily retention job) and the user can delete any chat. Turning the assistant off deletes all chats and the undo history. |
| FR-AI-020 | Web: an Assistant page with suggested prompts, result cards, proposal cards (Confirm and Cancel, then Undo), and quota, offline and error states. The way in is the floating "Ask" button (FR-AI-023), which appears only when AI is configured and turned on; when it is off nothing is shown and Settings holds the switch. Polite live region, keyboard use, reduced motion. |
| FR-AI-022 | "For you" takes the Discover filters: `GET /ai/recommendations?format=&status=&genre=&genre=` (genre repeated, at most 5, every genre must match). Only matching titles are candidates, still ranked by taste, each with its reason; the format and status the rail never offers (music, announced) match nothing. Adult and explicit titles stay excluded exactly as before; dismissals, consent and the daily allowance are unchanged. The model is shown the filtered candidates, so each filter set has its own cached answer and an unfiltered answer is never served as a filtered one. With no filter the response is as before. On Discover the tab keeps Sort (Best match is the order of the picks; Highest rated and Newest reorder them on the page) and says when nothing matches, offering "Clear filters". |
| FR-AI-023 | Web: a round "Ask" button, fixed to the bottom-right of every signed-in page, opens the assistant when it is on. It is hidden on the assistant page, sits above the tab bar below 880 px so it never covers it, and opens with the suggested question on Home and Discover (with none elsewhere). It replaces the nav entry and the header buttons. |
| FR-AI-021 | On start-up the server probes each configured model once and logs a warning for any that answers 404 or 410 (retired), so a dead model chain is noticed. |
