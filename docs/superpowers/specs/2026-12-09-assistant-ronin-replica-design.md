# Assistant: RoninArc-style chat replica (approved 2026-12-09)

Intent: Akiba's assistant page looks and works like RoninArc's chat, with nothing extra, and answers like an anime fan expects. Proven by a no-code tester agent scoring >= 8/10.

Goals: single command-log chat (header with status "Standing by" / "Working on it...", two-click Clear); empty state "What's the move?" with prompt lines (questions send, changes fill the box); left-rule messages with YOU/name label and time; typing indicator; error card with Retry; clarification card for ambiguous titles; single `>` input line, Enter sends. Akiba's own accent colour.
Non-goals / anti-goals: earlier-chats list, delete-chat controls, quota counter, "Written by the AI assistant" label, intro paragraph, side-panel launcher.
Keep: Confirm/Cancel proposal card (safety); round-1 backend fixes.
Approaches: (1) rebuild page in RoninArc layout [chosen]; (2) RoninArc side-panel launcher [rejected: not Akiba navigation]; (3) tweak current page [rejected: not a replica].
Process: reviewer lists gaps vs RoninArc; fixer builds + typecheck/lint/tests; tester (no code, binge-watcher persona, Claude in Chrome) scores /10; loop to 8/10. Sonnet, medium effort, max 3 agents, nothing committed until the user says.
