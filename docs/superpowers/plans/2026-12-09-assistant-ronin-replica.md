# Assistant RoninArc Replica Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Akiba's assistant page looks and behaves like RoninArc's chat with nothing extra, and a no-code fan tester scores the assistant >= 8/10.

**Architecture:** Rewrite the web page `apps/web/src/pages/Assistant.tsx` into RoninArc's "command log" layout, split into small components under `apps/web/src/components/assistant/`. Keep the existing API client calls and `ProposalCard`. Backend gets one small addition (ambiguity flag) plus whatever the tester loop finds.

**Tech Stack:** React + Tailwind (web), Fastify/Prisma (api), vitest, Playwright, Claude in Chrome for the tester.

**Spec:** `docs/superpowers/specs/2026-12-09-assistant-ronin-replica-design.md`. RoninArc reference: `E:\RoninArc\frontend\src\features\ai\components\*` (read only).

## Global Constraints
- Remove: earlier-chats list, per-chat delete, quota counter, "Written by the AI assistant" label, intro paragraph.
- Keep: Confirm/Cancel `ProposalCard`; typing "yes" never applies a change; offline/quota messages; draft survives reload; Enter sends, Shift+Enter newline, no send while composing.
- Akiba's own accent colour (`accent` token), not Ronin red. Motion 150-300ms, honour reduced motion.
- Agents: Sonnet only, medium effort, max 3 at once, none commit. Run `npx tsc --noEmit -p .`, eslint and `npx vitest run` in `apps/web`; api tests need `TEST_DATABASE_URL=postgresql://akiba:akiba_ci_only@localhost:5455/postgres`.
- Demo account data is shared: do not change or delete it; the tester never presses Confirm.

## Review Focus
- Empty message, 1000+ char message, double Enter while pending: one send only.
- Offline send keeps the typed text.
- Clear while a proposal is pending: card disappears, nothing applied.
- Narrow 400px width: no text spills outside its box, input stays visible above the tab bar.
- Reduced-motion users get no animation.

---

### Task 1: Chat layout (header, empty state, log entries, input)

**Files:**
- Create: `apps/web/src/components/assistant/ChatHeader.tsx`, `EmptyState.tsx`, `LogEntry.tsx`, `PromptInput.tsx`
- Modify: `apps/web/src/pages/Assistant.tsx`, `apps/web/src/assistant.test.tsx`

**Interfaces:**
- Produces: `ChatHeader({ busy: boolean; canClear: boolean; onClear(): void })` shows "Standing by" / "Working on it…" and a Clear button that needs a second click ("Clear chat?", resets after 4 s). `EmptyState({ onSend(text): void; onDraft(text): void })` heading "What's the move?" with question prompts (send) and change prompts (fill box). `LogEntry({ message: AssistantMessage; time: string; onAction })` left rule, YOU / ASSISTANT label, time, cards, proposal cards. `PromptInput({ value; onChange; onSend; busy })` single `›` line.

- [ ] **Step 1:** In `assistant.test.tsx` replace the "earlier chats" describe and the quota test with tests: `shows What's the move? with prompt lines and sends a question prompt on click`, `a change prompt only fills the box`, `Clear needs a second click and then starts a fresh chat`, `has no quota counter, earlier chats or AI label`.
- [ ] **Step 2:** Run `npx vitest run src/assistant.test.tsx` in `apps/web`; expect the new tests to FAIL.
- [ ] **Step 3:** Build the four components and rewire `AssistantPage` to them (Clear = `client.ai.deleteConversation(id)` if one exists, then reset state; no list, no `open`, no `loadPast`, no `loadQuota`). Scroll-to-newest uses the effect already in the page.
- [ ] **Step 4:** Run the web tests, tsc and eslint; expect PASS.

### Task 2: Error card with Retry and offline state

**Files:** Create `apps/web/src/components/assistant/ErrorCard.tsx`; modify `Assistant.tsx`, `assistant.test.tsx`.

**Interfaces:** Produces `ErrorCard({ text: string; onRetry?: () => void })`; Retry only for network failures and 5xx, not for the quota message.

- [ ] **Step 1:** Tests: `shows an error card with Retry when the request fails and Retry resends the same words`, `quota error has no Retry`, `offline keeps the typed text`.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement `ErrorCard`; `send` remembers the last message text for Retry.
- [ ] **Step 4:** Run; expect PASS.

### Task 3: Clarification card for ambiguous titles

**Files:** Modify `packages/shared/src/ai.ts` (message gets `clarify: boolean`, default false), `apps/api/src/modules/ai/assistant/service.ts` and `tools.ts` (set it when a title is ambiguous), `apps/api/src/modules/ai/assistant/assistant.test.ts`; create `apps/web/src/components/assistant/ClarifyCard.tsx`.

**Interfaces:** Consumes `message.cards`. Produces `ClarifyCard({ cards: TitleCard[]; onPick(name: string): void })`; picking sends the chosen card's name as the next message.

- [ ] **Step 1:** API test `marks a reply clarify when two titles tie`; web test `shows options and a click sends the chosen name`.
- [ ] **Step 2:** Run both; expect FAIL.
- [ ] **Step 3:** Add `clarify` to the shared schema and `meta`, set it in `runCalls` output, render `ClarifyCard` in `LogEntry` instead of the poster grid when true.
- [ ] **Step 4:** Run api + web tests; expect PASS.

### Task 4: Reviewer gap list

- [ ] **Step 1:** Dispatch the reviewer agent (Sonnet, medium) with the brief in `Agent briefs` below. It reads the Akiba diff and RoninArc's components and returns a numbered gap list (UI parity, behaviour, accessibility, copy). No edits.
- [ ] **Step 2:** Triage the list myself; pass accepted items to the fixer.

### Task 5: Tester round

- [ ] **Step 1:** Dispatch the tester agent (Sonnet, medium) with the tester brief below, after the API is rebuilt (`npm run build` in `apps/api`) and restarted, and the web dev server is on :5174.
- [ ] **Step 2:** Record the score table in `docs/superpowers/plans/rounds.md`.

### Task 6: Fixer and loop

- [ ] **Step 1:** Dispatch the fixer agent (Sonnet, medium) with the accepted reviewer items and the tester's problems; it uses TDD (failing test first), changes only files named in its brief, runs tsc, eslint and vitest (web and api), no commit.
- [ ] **Step 2:** I review the diff, rebuild and restart the API, then repeat Tasks 4-6 until the tester's overall score is >= 8/10 (stop after 5 rounds and report if it is not).
- [ ] **Step 3:** Run `superpowers:verification-before-completion`: full web and api tests, tsc, eslint all green, shown in the output. Then ask the user before any commit or push to PR #7.

## Agent briefs
**Tester (no code access):** a big anime fan and binge-watcher using the Akiba assistant in Chrome (`mcp__claude-in-chrome__*` only; no files, no shell). Log in once with the demo account, talk the way a fan does (slang, typos, "that one", short fragments), test one-title questions, whole-list stats, tonight/mood, recommendations, airing, changes (confirm card shown, never press Confirm, Cancel it), off-topic and odd input, phone width, speed. Report every message with verdict, then scores (accuracy, phrasing, wording, safety, UI, speed, overall /10) and a prioritised problem list. At most 30 messages.
**Reviewer:** read-only; compare `Assistant.tsx` and the new components with RoninArc's AI components and `docs/plans/ai-modules.md`; list concrete gaps with file and line.
**Fixer:** implement only the listed items test-first; report files changed and test output.
