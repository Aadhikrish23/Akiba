# UX Design — "Ticket Stub Night" direction

**Version:** 2.0 · **Date:** 2026-11-22 · Approved by the product owner. This replaces the 1.0 "Shelf" direction (cream paper, serif, vermilion). Reference mockups: [`mockups/desktop-redesign/`](mockups/desktop-redesign/index.html) (desktop and phone; open `home.html`). The old Shelf mockup stays in [`mockups/shelf.html`](mockups/shelf.html) for history.

## 1. Concept
Akiba is a cinema lobby at night, and every episode you watch is a punched ticket stub. A show you follow is a ticket printed in a colour taken from its cover; **+1** stamps it (観了), and the episode numeral gets heavier the further in you are. The calendar borrows the Japanese TV listing: times run past midnight (25:30 is 1:30 am) and a week is a timetable of your own shows. Cover art stays the hero; the interface around it is dark, ticket-coloured and has one mint accent that always means "press me".

**Never:** generic anime-site look (banner carousels, neon, sparkle), generic SaaS dashboard (metric tiles, card grids of the same size), cold and clinical. No gradient text, no coloured side stripes, no emoji as icons.

## 2. Design tokens (source of truth: `packages/ui-tokens`)
| Token | Light | Dark |
|---|---|---|
| `paper` (background) | `oklch(96.5% .012 85)` | `oklch(16% .035 265)` |
| `raised` | `oklch(99% .006 85)` | `oklch(20.5% .04 265)` |
| `raised-2` (selected, track) | `oklch(93% .012 85)` | `oklch(26% .045 265)` |
| `ink` (text) | `oklch(20% .04 265)` | `oklch(95% .012 90)` |
| `mute` (secondary text) | `oklch(44% .035 265)` | `oklch(74% .035 265)` |
| `rule` (hairlines) | `oklch(86% .015 85)` | `oklch(32% .045 265)` |
| `accent` (mint: "press me", focus) | `oklch(40% .1 165)` | `oklch(90% .15 165)` |
| `on-accent` | `oklch(97% .02 165)` | `oklch(20% .05 200)` |
| `danger` (errors, destructive) | `oklch(46% .18 28)` | `oklch(74% .15 25)` |
| `stub-ink` (ink on ticket stock) | `oklch(19% .04 265)` | `oklch(19% .04 265)` |

Mobile/Electron receive the same values converted to sRGB hex by a build step.
- **Ticket stock:** a ticket is printed on a colour taken from the title's cover (until the catalog supplies it, one of twelve warm stock colours chosen from the title id). `stub-ink` text on every stock colour is at least 4.5:1 (tested in `@akiba/ui-tokens`).
- **Type:** titles, day names and big numerals in **Big Shoulders Display** (condensed, variable weight); UI and Japanese text in **Zen Kaku Gothic New**; the ticket note in **Yomogi** (handwriting, one short note, never UI). Self-hosted, no font CDN. **Tabular numerals** for counts and episode numbers.
- **Scale:** 13 / 14 / 15 / 18 / 24 / 32 px (rem-based) for text; display sizes 40 / 56 / 84 px for ticket numerals and page titles, clamped down on narrow screens.
- **Spacing:** 4-px base; gutters `clamp(16px, 4vw, 40px)`.
- **Radius:** 6 px controls, 10 px tickets and posters, 14 px for the largest surfaces. **Elevation:** only a ticket lifts (a soft, offset drop shadow); everything else is separated by hairline rules.
- **Motion:** transitions ≤150 ms, plus one authored moment: the 観了 stamp that lands on +1 (about a second and a half, with the numeral thickening). All of it is off under `prefers-reduced-motion`.
- **Theme:** follows system via `color-scheme` and `light-dark()`; a manual override lives only in Settings.

## 3. Components
| Component | Rules |
|---|---|
| **Poster card** | 2:3 cover; progress as a 4-px bar on the cover's bottom edge; title and meta below; whole card is one link via the title (stretched link) |
| **Continue card** | Small cover + title, big serif episode count (`16 / 28`), **+1 episode** button, airing indicator |
| **List row** | 44-px cover thumb, title, progress meter, count, score, **+1**; fixed column slots so rows align when +1 is absent |
| **Status tabs** | Text tabs with counts, active = ink + accent underline |
| **Segmented toggle** | Posters / List; native radio under the hood |
| **Section header** | Small-caps eyebrow, serif H2, hairline rule, optional right link |
| **Button** | Outline default (ink border), filled for primary; accent only for state (airing, progress, active) |
| **Inbox item** | Cover thumb, "Episode N of Title aired", relative time, unread dot in accent |

## 4. Screens
**Web / Desktop (left rail ≥ 880 px; slim top bar and bottom tab bar below):** Home · Schedule (tonight as tickets; the week as a timetable in broadcast time, 25:30 = 1:30 am, or the month as a calendar with the chosen day beside it; step through any number of weeks or months or jump to a month and year; the view is remembered; a day agenda or dots-and-day-list on a phone; only announced air times are shown, never guessed, and releasing shows with no next episode date are listed under "Waiting on a date" as "On a break · next episode date not announced", as on the title page; `GET /library/schedule`) · Discover (search, filters, Browse and For you tabs, season chart) · Title detail · Franchise · Studio · Character · Library (grid/list, status tabs; the seasons of one show under one banner) · Inbox · Settings (a pass showing the settings as they are, and tabs You, Look, Your data; the tab is in the address hash) · Auth screens · Shared list (public).
**Mobile (tab bar):** Home · Discover · Library · Inbox · Me. Title detail, franchise, studio, character and settings are pushed screens.

### Key flows
1. **Log an episode:** Home/Library/Title → `+1` → optimistic update → at final episode, inline prompt "Mark completed?".
   **Catch up:** the episode count is a button (a dotted underline and a pencil say so) that opens the **episode picker**: every episode of the season as a button, the ones not yet aired locked and hatched, the one you are on outlined, and a number box (Enter saves, Esc closes) for a show too long for a grid, with "Latest aired". The limit is what has aired, never past the total either, so a 20-episode season with 8 aired stops at 8 and +1 turns into "Caught up"; the count after the slash is the aired count while it is below the total. The reason is said in place and nothing is saved.
   **Arrange Home:** the first pinned show is the big ticket, then the other pins in order, then your unpinned Watching shows by recent activity (what Home did before pins existed, and still does until you pin something). Each ticket has a grip handle to drag (pointer, touch or keyboard: Space/Enter to pick up, arrows to move, Space/Enter to drop, Esc to cancel; screen readers hear "Frieren is now the featured ticket" and "Moved to position 3 of 8"), and every small ticket has a visible **Make featured** button, the always-available path (keyboard, screen reader, phone). Dragging a small ticket over the big one shows a dashed "Drop here to make it the featured ticket" target; dropping on it makes that show the featured one and the old featured one takes the first small spot; dragging among small tickets reorders them. The arrangement is saved to the account (`PUT /library/home-order`, one request per drag, debounced), so every device shows it; if the save fails the tickets spring back with a calm message. The first drag pins the tickets at and above the place it changed, up to 12 pins.
   **The big ticket** (Home) shows, instead of your last note: **Previously · Ep N** (the synopsis of the episode you watched), **Up next · Ep N+1** (its name; its synopsis only after "Show the teaser", and not in the page until then) and **My note**. A missing synopsis is said, not left as a gap; synopses come from Kitsu on first ask, with Jikan as the backup.
2. **Add to library:** Title page → status picker (one tap, defaults to Planned/Watching).
3. **Rewatch:** Completed entry → "Rewatch" → new Run; the title page lists both viewings.
3a. **Discover layout (FR-DISC-011, -012):** title and the "Seasonal chart" pill; search; one row of four themed filter menus (Format, Status, Genre, Sort by; two by two on a phone); the active filters as chips (each removes itself) with one "Clear all"; a Browse / For you tab switch; the count ("24 titles so far"); the results, with no block in front of them. **Genre** is a checklist menu: a "Find a genre" box, a tick box per genre, several at once (at most five; the sixth is refused with a short message), staying open while ticking, a footer "2 selected · all must match" with Clear (and Done below 880 px, where the menu opens the full width of the filter row). Closed it reads "Any genre", "Action", "Action, Comedy" or "Action +2". Keys: Down/Up move, Space or Enter tick, typing filters, Escape closes, Tab closes. **For you** is the second tab: picks with the same filters (and Sort: Best match, Highest rated, Newest); filters that leave nothing say so and offer "Clear filters". The tab is in the address (`view=for-you`) and remembered on the device. A search always shows search results (no tabs). The **assistant** is a round "Ask" button fixed to the bottom-right of every signed-in page when AI is on (hidden on the assistant page; above the tab bar on a phone; a ready question on Home and Discover); the menu has no Assistant entry.
3b. **One tile per show:** in Discover (search and browse) and the Library, every title that belongs to a franchise is its tile, even when it is the only one of them on the page (Discover; the Library grid does the same, its compact list keeps a lone season as a row with its +1): a stack of three covers (the franchise's own, repeated when fewer are known; the word "Franchise" is for screen readers only), the first title's name in the reader's title language, "8 seasons · 16 movies, specials and spin-offs" and, in the Library, how many you have and finished, with a segment per season. It opens the **franchise page**: all seasons (numbered), then the movies, specials and spin-offs. Add the whole show (as Planned or Watching) or single seasons; with seasons in the library, a Continue ticket (+1), overall progress and each season's status. Open a season for its episodes: each can be marked as the one you are up to, and none has a Watch link of its own. The **title page** is a compact header (cover, name, next airing, genres) with the shelf ticket beside it (status, +1, rating, review), then the synopsis (folded after a few lines, "Read the rest") with the facts under it, and two tabs, Characters (8, then "Show all") and Related titles (filter chips by kind of relation; "All" shows one scrolling row per kind). "See the whole franchise" stays beside the tabs. One **Watch** button sits in the header (and on the Continue ticket): with one service listing the title it opens that service, with several it opens a menu (Crunchyroll, Netflix, Hulu, Prime Video, Disney+, Hotstar, HIDIVE; never YouTube or regional sites) with "Remember my choice", kept on this device, after which the button goes straight to that service. The links open the service's page for the show, never an episode: no free source publishes episode links (AniList lists them for part of some Crunchyroll shows only). A title no service lists says so. Each owned season has a status dropdown. Unaired episodes of a running season say "Not aired yet" and cannot be logged and, for tracked seasons, "Up to here" to set where you are. The seasonal chart keeps listing single titles.
4. **Override episode total:** Title/entry → "Episode count looks wrong?" → edit → badge "Edited" with reset.
4b. **Language and adult content:** the title language in Settings names every title on every screen (a title with no English name falls back to its romaji; AniList's English synonym is used when its English field is empty). "Show adult titles" adds Ecchi, Harem, Reverse Harem, Nudity, Gore and Erotica to the genre list; Hentai is never offered or listed.
4c. **Settings:** a ticket-like pass (name, a show from your shelf in your title language, local time; titles in, time zone, episode alerts, shared shelf) beside three tabs (arrow keys, Home and End move between them; one column on a phone, where the pass drops the show). **You:** name (saved on Enter or on leaving the box), time zone, New episode alerts, Show adult titles, Log out. **Look:** theme (Match device, Light, Dark) and title language, each as cards. **Your data:** tiles Import, Export (JSON or CSV) and Share, one drawer open at a time, and Delete my account (password step; data is erased after 14 days). The Import drawer opens by itself when an import is running. Assistant settings are on the Assistant page, not here.
5. **Share:** Settings → Your data → Share → choose what it shows → Create link → Copy link; turn off anytime.
5b. **Import:** Settings → Your data → Import, three steps in one drawer. (1) Choose where the file comes from (AniList, with a note that scores are not converted, MyAnimeList, Akiba file) and drop or choose a file (up to 5 MB, 5,000 titles). (2) **Preview**: Will add / Already have / Not found, the warnings, the rows that cannot be used, and, when some titles are on the shelf already, the choice *Keep what I have / Newer change wins / Overwrite from file* with how many each would change; the button reads "Import N titles" and nothing is saved before it. (3) **Report**: a progress bar and a polite status line ("Adding titles, 72% done. You can leave this page."), the added / skipped / not-found counts and a "Download list" of the titles that were not found. Leaving the page does not stop the import, and coming back to Settings picks it up again. Errors are plain sentences from the server ("That is not a MyAnimeList export."); imported text is never shown as HTML.

## 5. States
Every list/screen defines: loading (skeleton matching layout, no spinners over content), empty (one sentence + one action, no illustrations required), error (what happened + retry), offline/stale (subtle "cached" label per NFR-REL-001).

## 6. Accessibility (WCAG 2.2 AA)
- Text contrast ≥ 4.5:1; UI/graphical ≥ 3:1 (verify accent on paper and on posters; progress bar has a track contrast).
- Full keyboard support; visible focus ring (2 px accent); focus drawn on the card, not the stretched link.
- Touch targets ≥ 44×44 px on mobile (the prototype's compact list is allowed ≥ 32 px on desktop pointer only).
- Status never conveyed by colour alone (text label or position accompanies it).
- Semantic HTML: card = `article`, one link per card; radios for toggles; labelled search.
- Reduced motion, dark/light parity, zoom to 200% without loss.

## 7. Responsive rules
Breakpoints 560 / 880 / 1200 px. Poster grid `auto-fill, minmax(150px, 1fr)`. Cards use container queries so they adapt to their own width. List mode hides meter and score on narrow widths.

## 8. Content and tone
Plain, specific, no exclamation clutter. Title display follows user setting (romaji default). Dates in the user's locale and time zone. Episode counts always tabular.

## 9. Assets
Cover art comes from source URLs (Q-06). Where absent, a typographic placeholder (colour block + title) is used — as in the mockup. Source attribution appears in the footer/About.

## 10. Prototype notes
The mockup demonstrates: tokens, light/dark, poster grid ↔ list toggle with no JS, +1 interaction, container queries, responsive nav. Real art, final webfont and Japanese typography still to be tuned in M2.
