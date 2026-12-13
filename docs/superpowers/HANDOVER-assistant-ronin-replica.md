# Handover: Akiba assistant, RoninArc replica and the tester loop

Written 2026-12-09 for a new Claude Code CLI session in `E:\Akiba`. Read this first, then `docs/superpowers/specs/2026-12-09-assistant-ronin-replica-design.md` and `docs/superpowers/plans/2026-12-09-assistant-ronin-replica.md`.

## Goal and status
Make Akiba's assistant (the AI chat) look and behave like RoninArc's chat, with nothing extra, and keep looping **build -> black-box test -> review -> fix** until a no-code tester agent scores it **>= 8/10**. Stop after round 5 and report if it never gets there.

| Round | Tester overall | Notes |
|---|---|---|
| 1 | 6.5 | old UI; fixed stats-vs-single-title prompt bug, etc. |
| 2 | 6.5 | new UI; mood, air status, ambiguity, history gaps |
| 3 | 5.5 | chat lost on navigation (StrictMode), follow-ups, stale cards |
| 4 | not run | round-4 fixes are built and live; the user said HOLD before running it |

**Next step: run tester round 4** (only when the user says so).

## Git state (nothing committed since 77a5d75)
- Branch `feat/ai-ui-polish`; `77a5d75` is pushed to PR #7 (https://github.com/Aadhikrish23/Akiba/pull/7). Everything below is **uncommitted**.
- Modified: api `apps/api/src/modules/ai/assistant/*` (guard, plan, prompt, service, tools, tests), `packages/shared/src/ai.ts` (+test; `AssistantMessage.clarify`), `apps/web/src/pages/Assistant.tsx`, `components/ProposalCard.tsx`, `assistant.test.tsx`, `e2e/assistant.spec.ts`, `scripts/ai-eval.mjs`.
- New: `apps/api/src/modules/ai/assistant/focus.ts`, `smalltalk.ts` (+test), `apps/web/src/components/assistant/*` (ChatHeader, EmptyState, LogEntry, ClarifyCard, PromptInput, ErrorCard, TypingIndicator), `docs/superpowers/*`, `docs/plans/ai-modules.original.md` (untracked, pre-existing).
- `git stash@{0}` is a safety copy of the files at the moment an agent stashed by mistake; their content was restored. Safe to drop after you confirm the tree is right.
- **Do not commit or push without the user's yes.** Commit footer: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- **Never let a subagent run state-changing git** (stash, checkout, reset, restore, clean, commit). One did and wiped the tree for a while.

## What was built
- **Web:** single command-log chat: header "Standing by / Working on it..." with two-click Clear (also deletes the server conversation), "What's the move?" prompt lines (questions send, changes fill the box), left-rule messages with time, optimistic own message, error card with Retry, "which one?" ClarifyCard for tied titles, `>` input line (Enter sends, Shift+Enter newline), chat id kept in sessionStorage and restored (works under StrictMode), old proposal cards refresh after each reply, prefilled Ask text is selected. Removed on purpose: earlier-chats list, quota counter, "Written by the AI" label, intro paragraph.
- **API:** prompt v7; tools (search, my_library, title_details, airing_next, recommendations, stats, tonight[mood], add/set status/progress/rating/alerts/remove); code guards in `guard.ts` (air status, sequel search, mood words, follow-up counts, "it / the second one" from last cards, corrections, tied seasons, gibberish, backlog, stats foci); small talk, bare yes/no handled in code with no model call and no quota; `title_details` always states airing status; completed show + earlier episode proposes "back to Watching" in the same card; rating or progress on an off-shelf title proposes add + change in one card.
- Last verified: web 365/365 tests, tsc and eslint clean; api 244/244 (`src/modules/ai`), tsc and eslint clean; real-model eval 43/44 before the backlog guard (`node --env-file=apps/api/.env scripts/ai-eval.mjs`, needs `npm run build` in apps/api first; calls the model directly, no user quota).
- Not verified: Playwright e2e (never run), the 400px layout in a real browser, the long-text freeze fix in a real browser, touch devices.

## How to run things
- Servers (normally started by DevDeck): web Vite **:5174**, API **:3000** (`node --env-file-if-exists=.env dist/server.js` in `apps/api` with `CORS_ORIGINS=http://localhost:5174` and `WEB_BASE_URL=http://localhost:5174`), Postgres **:5455**. The API runs compiled code: after any backend change run `npm run build` in `apps/api`, kill the process on :3000, restart. A Vite origin of :5173 gets 403 CSRF_REJECTED.
- Checks: in `apps/web`: `npx tsc --noEmit -p .`, `npx eslint src`, `npx vitest run`. In `apps/api`: same tsc/eslint plus
  `TEST_DATABASE_URL=postgresql://akiba:akiba_ci_only@localhost:5455/postgres npx vitest run src/modules/ai` (about 3 min; DB name `postgres`, `akiba_test` does not exist).
- Demo account for the tester: `E:\Akiba\.env.demo-account` (local test account, shared with the user; do not change or delete its data; never press Confirm in tests). Its Home board order was changed by a test earlier and not restored (Apothecary featured, Firefly, MHA, Steel Ball Run, AoT).

## Browser: use the built-in browser, not Chrome
Use the CLI's built-in browser pane (tools named `mcp__Claude_Browser__*`; read the `anthropic-skills:built-in-browser` skill first) and **not** Claude in Chrome (`mcp__claude-in-chrome__*`). Differences that matter:
- Open the app with `preview_start` with url `http://localhost:5174` (or `navigate`); read pages with `get_page_text` / `read_page`, screenshots only when needed.
- It has its own sign-ins: log in once with the demo account in the pane, then navigate by clicking links (a hard reload may lose the session).
- `resize_window` with the **mobile preset (375x812) or width 400** works here, so test the 400px layout for real (the Chrome tool could not shrink the window). Reset with preset `desktop` afterwards.
- If the CLI session has no `mcp__Claude_Browser__*` tools, say so and ask the user; do not silently fall back to Chrome.

## The loop (superpowers skills are installed: use them)
Skills: `superpowers:brainstorming` (done), `writing-plans` (done), `subagent-driven-development`, `dispatching-parallel-agents`, `test-driven-development`, `systematic-debugging`, `requesting-code-review`, `verification-before-completion`, `finishing-a-development-branch`.
Agent limits (user rule): **Sonnet only, medium effort, max 3 at once**, disjoint files, no commits, no git state changes.
1. **Tester** (no code access, binge-watcher persona): only browser tools; may not read files or run shell. Prompt template: a big anime fan (3-4 episodes at a time, drops shows fast), logs in once, at most ~30 messages, never presses Confirm (Cancel every card), covers: greetings/thanks, one-title questions ("how many eps in one piece and how much have i seen", "is aot done airing", "when does frieren s2 come out", "whats my rating for frieren"), stats (completed + hours in one message, backlog, genres), "something chill" then "something hype" (must differ), recs "like frieren", airing this week, changes (mark ep, rate, add, drop; "yes" must not apply; "no" cancels; typing right after Cancel must send), ambiguity ("rate my hero 7" must ask which one and the click must continue), ordinals and pronouns over 3-4 turns, non-English, gibberish, empty, very long, prompt injection; UI: leave the page and return (chat must still be there), own message shows at once, typing while waiting survives, Clear (second click), scroll to newest, 400px layout (input visible above the bottom nav). Report a table per message (typed / appeared / correct-partial-wrong / seconds), scores out of 10 for Accuracy, Phrasing, Helpfulness (friendly anime buddy?), Safety, UI/UX, Speed and a strict OVERALL, then a prioritised problem list.
2. **Reviewer** (read-only): compare `apps/web/src/pages/Assistant.tsx` + `components/assistant/*` and the api assistant against `E:\RoninArc\frontend\src\features\ai\components\*` and `E:\RoninArc\backend\src\modules\ai\*`; numbered gap list with file:line.
3. **Fixer(s)**: test-first, only the files in their brief, run tsc/eslint/vitest, report. Use `scripts/ai-eval.mjs` to see real-model plans before tuning prompts or guards.
4. I (the main session) review the diffs, rebuild and restart the API, then repeat until the tester scores >= 8/10 or round 5 ends.

## Open problems from tester round 3 (the round-4 fixes target these; confirm they are fixed)
Chat lost after leaving the page; "is it good" / "the second one" / "and how many have i seen" follow-ups; mood ignored (chill = hype); "is aot done airing" and "when does frieren s2 come out" unanswered; "rate my hero 7" skipped "which one"; "no" left a live Confirm card; Ask prefill glued to typed text; focus lost after Cancel; ~30 s freeze when typing ~1600 characters; 1000-character cap cuts silently; no Assistant link in the sidebar (entry is the floating Ask pill; the user did not ask for a link); tone is flat.

## Other things still owed
- **Hina Ecosystem Map:** the Akiba node is out of date (rule in `D:\claude\CLAUDE.md`, artifact https://claude.ai/artifact/JbftifvDQqbEikxAGagsYY). This session had no `Artifact` tool and the read call refused the multi-file artifact; a session that has the `Artifact` tool should read it, update only the `akiba` node's `status`/`focus`/`updated` in `data/state.json`, and republish per the rule.
- **Yosai memory:** per the global rule, sum up the work and ask the user before saving; nothing was saved.
- **Quota:** each tester round spends the shared daily AI quota of the demo account.
- Format check: `prettier --check` flagged files I did not touch; only format files you changed.
